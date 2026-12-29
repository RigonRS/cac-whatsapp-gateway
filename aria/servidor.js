// ============================================================
// ARIA — servidor próprio (contêiner "aria", porta 3100), separado do WhatsApp:
// se ela travar ou for atualizada, as mensagens continuam chegando.
// Tudo fica em /aria/... e só o Matheus e a Simone entram.
// ============================================================
require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { abrirBanco } = require('./banco');
const { criarGastos } = require('./gastos');
const { criarMemoria } = require('./memoria');
const { criarDados } = require('./dados');
const { criarConsultas } = require('./consultas');
const { criarNomes } = require('./nomes');
const { criarVoz, criarFrases } = require('./voz');
const { criarFerramentas } = require('./ferramentas');
const { criarCerebro, ligarClaude } = require('./cerebro');
const { criarLeitor } = require('./documentos/leitor');
const { criarOlhar } = require('./documentos/olhar');
const { criarGravador } = require('./documentos/gravar');
const { criarDocumentos } = require('./documentos/documentos');
const { criarArrumador } = require('./documentos/arrumar');
const { criarEmissao } = require('./emissao/emissao');
const { criarProcurador } = require('./emissao/procurador');
const gru = require('./gru');
const { criarPagamentos } = require('./pagamentos');
const { criarAvisos } = require('./avisos');
const { atalho, abrirPerfil } = require('./acoes-tela');

const LIMITE_PEDIDO_MS = 3 * 60 * 1000;
const TERMOS = ['CRAF', 'GRU', 'SIGMA', 'SINARM', 'SIMAF', 'CTF', 'IBAMA', 'CR', 'CAC', 'Anexo C', 'DSA', 'guia de tráfego', 'acervo',
  'apostilamento', 'checklist', 'orçamento', 'demanda', 'protocolo', 'habitualidade', 'filiação', 'teste de tiro', 'avaliação psicológica',
  'caçador', 'atirador', 'colecionador', 'defesa pessoal', 'Exército', 'Polícia Federal', 'gov.br',
  'Andrieli', 'Priscila', 'Geison', 'Janaína', 'Julia', 'Matheus', 'Simone', 'Aria'];

// Quem tem processo aberto, orçamento pendente ou conversa recente vem na frente no desempate.
function criarContexto({ dados, bancoWhats, agora = Date.now }) {
  let mapa = new Map(), marca = null, ate = 0;
  const chave = (v) => String(v || '').replace(/\D/g, '').slice(-8);
  function recentes() {
    try {
      if (!bancoWhats || !fs.existsSync(bancoWhats)) return new Set();
      const w = new (require('better-sqlite3'))(bancoWhats, { readonly: true, fileMustExist: true });
      try { return new Set(w.prepare('SELECT phone FROM chats WHERE last_ts > ? AND phone IS NOT NULL').all(Math.floor(agora() / 1000) - 7 * 86400).map((c) => chave(c.phone))); }
      finally { w.close(); }
    } catch (e) { return new Set(); }
  }
  return (id) => {
    const m = `${dados.versao('processos')}|${dados.versao('orcamentos')}|${dados.versao('clientes')}`;
    if (m !== marca || agora() > ate) {
      marca = m; ate = agora() + 60000; mapa = new Map();
      const mais = (k, n) => mapa.set(String(k), (mapa.get(String(k)) || 0) + n);
      const comProc = new Set(dados.lista('processos').filter((p) => !['Deferido', 'Indeferido', 'Desistência Cliente'].includes(p.Status)).map((p) => String(p.ClienteId)));
      const comOrc = new Set(dados.lista('orcamentos').filter((o) => !o.status || o.status === 'Pendente').map((o) => String(o.clienteId)));
      comProc.forEach((k) => mais(k, 2)); comOrc.forEach((k) => mais(k, 1));
      const r = recentes();
      if (r.size) for (const c of dados.lista('clientes')) if (r.has(chave(c.Celular))) mais(c.id, 2);
    }
    return mapa.get(String(id)) || 0;
  };
}

function criarApp(op = {}) {
  const db = op.db || abrirBanco();
  const graph = op.graph || require('../graph');
  const dados = op.dados || criarDados({ graph });
  const consultas = op.consultas || criarConsultas({ pastaDados: dados.PASTA });
  const contexto = criarContexto({ dados, bancoWhats: op.bancoWhats || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'cac-wa.db') });
  const nomes = criarNomes({ db, clientes: () => dados.lista('clientes'), contexto });
  const memoria = criarMemoria({ db });
  const gastos = criarGastos({ db, ...(op.gastos || {}) });
  const voz = op.voz || criarVoz({ db });
  const claude = op.cliente || ligarClaude();
  const leitor = op.leitor || criarLeitor({ db });
  const gravador = criarGravador({ db, graph });
  const pagamentos = criarPagamentos({ db, dados, gravador });
  const arrumador = criarArrumador({ db, graph, dados, leitor, aoLer: pagamentos.anotar });
  const documentos = criarDocumentos({ db, graph, dados, leitor, gravador, arrumador, olhar: criarOlhar({ api: claude, gastos }) });
  const avisos = op.avisos || criarAvisos();
  const emissao = criarEmissao({ dados, nomes, graph, avisos, procurador: op.procurador || criarProcurador({ graph }), bancoWhats: op.bancoWhats || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'cac-wa.db'), ...(op.pdf ? { pdf: op.pdf } : {}) });
  const ferramentas = criarFerramentas({ consultas, nomes, memoria, documentos, pagamentos, emissao });
  const cerebro = criarCerebro({ db, gastos, ferramentas, memoria, cliente: claude });
  const requireAuth = op.requireAuth || require('../auth').requireAuth;

  // Pedido que estava rodando quando o servidor caiu: marca como erro.
  db.prepare(`UPDATE pedidos SET situacao = 'erro', fim = ? WHERE situacao = 'rodando'`).run(Date.now());
  const rodando = new Map(); // usuario -> { id, controle }

  const app = express();
  app.disable('x-powered-by');
  const origens = String(process.env.FRONT_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  const r = express.Router();
  app.use('/aria', cors({ origin: origens.length ? origens : false, maxAge: 86400 }), express.json({ limit: '20kb' }), r);

  r.get('/saude', (q, s) => s.json({ ok: true, pronta: cerebro.ligado }));
  // O áudio não leva o login: o id sorteado (e que vence em 5 minutos) é a proteção.
  r.get('/voz/:id.mp3', (q, s) => voz.entregar(q.params.id, s));

  // Andamento dos nomes dos arquivos (página Documentos de Clientes). Só números, por isso vale para toda a equipe.
  r.get('/recebidos/progresso', requireAuth, (q, s) => s.set('Cache-Control', 'no-store').json(arrumador.progresso()));

  r.use(requireAuth, (q, s, next) => (q.isAdmin ? next() : s.status(403).json({ error: 'A Aria está liberada só para o Matheus e a Simone.' })));

  const stFim = db.prepare('UPDATE pedidos SET situacao = ?, resposta = ?, fim = ? WHERE id = ?');

  // ---- Um pedido (voz ou texto). A resposta vem aos poucos, por eventos. ----
  r.post('/pedido', async (q, s) => {
    const usuario = q.atendente, b = q.body || {};
    let texto = String(b.texto || '').trim().slice(0, 2000);
    const escolha = b.escolha && b.escolha.clienteId ? b.escolha : null;
    if (!texto && !escolha) return s.status(400).json({ error: 'Pedido vazio.' });
    if (rodando.has(usuario)) return s.status(409).json({ error: 'Ainda estou terminando o pedido anterior.' });
    const id = crypto.randomUUID(), controle = new AbortController();
    rodando.set(usuario, { id, controle });
    let prazo = setTimeout(() => controle.abort(new Error('prazo')), LIMITE_PEDIDO_MS), demorado = false;
    db.prepare(`INSERT INTO pedidos (id, usuario, texto, situacao, ts) VALUES (?, ?, ?, 'rodando', ?)`).run(id, usuario, texto, Date.now());

    s.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    s.flushHeaders();
    let aberto = true;
    s.on('close', () => { aberto = false; }); // celular fechou: o pedido segue e a resposta fica no histórico
    s.on('error', () => { aberto = false; });
    const avisar = (ev, d) => { if (aberto) s.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`); };
    const pulso = setInterval(() => { if (aberto) s.write(': vivo\n\n'); }, 15000);

    const frases = b.mudo ? null : criarFrases((t) => { if (aberto) { const v = voz.criar(t); if (v) avisar('fala', { id: v, texto: t }); } });
    let falado = '';
    const dizer = (t) => { falado += t; avisar('texto', { d: t }); if (frases) frases.texto(t); };
    const ctx = { usuario, pedidoId: id, sinal: controle.signal, demorado: (ms) => { demorado = true; clearTimeout(prazo); prazo = setTimeout(() => controle.abort(new Error('prazo')), ms); },
      avisar: (ev, d) => (ev === 'texto' ? dizer(d.d) : avisar(ev, d)) };

    let situacao = 'pronto';
    try {
      avisar('inicio', { id });
      await dados.atualizar();
      if (escolha) {
        const c = nomes.porId(escolha.clienteId);
        if (!c) throw new Error('Cliente não encontrado.');
        if (escolha.ouvido) nomes.aprender(escolha.ouvido, c.id, usuario);
        texto = `É ${c.Title} (id:${c.id}). Pode continuar.`;
        db.prepare('UPDATE pedidos SET texto = ? WHERE id = ?').run(texto, id);
      }
      let resolvido = false;
      // Emissão de documentos, por script: não usa o Claude.
      const emitido = await emissao.ouvir({ usuario, texto, escolha, avisar: ctx.avisar });
      if (emitido) { dizer(emitido); cerebro.anotar(usuario, texto, emitido); resolvido = true; }
      // "Quais GRUs vencem antes?": também por script.
      const pGru = escolha || resolvido ? null : gru.entender(texto);
      if (pGru) {
        const d = await consultas.consultar('vencimentos_gru', {}).catch((e) => { console.warn('[aria] vencimentos de GRU:', e.message); return null; });
        if (d && d.gru) { const t = gru.responder(d, pGru); dizer(t); cerebro.anotar(usuario, texto, t); resolvido = true; }
      }
      const a = escolha || resolvido ? null : atalho(texto);
      if (a && a.tipo === 'pagina') { avisar('acao', a.acao); dizer(a.acao.msg); cerebro.anotar(usuario, texto, a.acao.msg); resolvido = true; }
      if (a && a.tipo === 'perfil') {
        const x = nomes.resolver(a.nome);
        if (x.situacao === 'certeza') {
          const ac = abrirPerfil(x.cliente);
          avisar('acao', ac); dizer(ac.msg); cerebro.anotar(usuario, texto, `${ac.msg} (id:${x.id})`); resolvido = true;
        }
      }
      if (!resolvido) await cerebro.responder(id, texto, ctx);
    } catch (e) {
      if (controle.signal.aborted) {
        situacao = 'cancelado';
        if (controle.signal.reason && controle.signal.reason.message === 'prazo') { situacao = 'erro'; dizer('Demorou demais e eu parei. Tente dividir o pedido.'); }
      } else {
        situacao = 'erro';
        if (!e.semChave) console.warn('[aria] pedido com erro:', e.status || '', e.name, String(e.message || '').slice(0, 200));
        dizer((falado ? '\n' : '') + cerebro.explicar(e));
      }
    } finally {
      clearTimeout(prazo); clearInterval(pulso);
      if (frases && situacao !== 'cancelado') frases.fim();
      stFim.run(situacao, falado.trim(), Date.now(), id);
      if (rodando.get(usuario) && rodando.get(usuario).id === id) rodando.delete(usuario);
      avisar('custo', gastos.resumo(id)); avisar('pagamentos', { n: pagamentos.quantos() });
      avisar('fim', { situacao });
      // Organização longa com a página fechada: o resumo vai para o grupo de informativos.
      if (demorado && !aberto && situacao !== 'cancelado') avisos.mandar(usuario, falado.split(/\n\s*-{2,}\s*\n/)[0].trim()).catch((e) => console.warn('[aria] aviso no WhatsApp:', e.message));
      if (aberto) s.end();
    }
  });

  r.post('/cancelar', (q, s) => {
    const p = rodando.get(q.atendente);
    if (p) p.controle.abort(new Error('cancelado'));
    s.json({ ok: true, cancelado: !!p });
  });
  // Botão "Desfazer" embaixo do resultado (não usa o Claude).
  r.post('/desfazer', async (q, s) => {
    const acao = Number((q.body || {}).acao);
    if (!Number.isInteger(acao) || acao < 1) return s.status(400).json({ error: 'Diga o que desfazer.' });
    try {
      const x = await documentos.desfazer(acao, q.atendente);
      if (x.erro) return s.status(409).json({ error: x.erro });
      cerebro.anotar(q.atendente, 'Desfaça a organização dos documentos.', `Desfiz a organização de ${x.cliente}: ${x.retirados} arquivo(s) retirado(s) e o checklist desmarcado.`);
      s.json(x);
    } catch (e) { console.warn('[aria] desfazer:', e.message); s.status(500).json({ error: 'Não consegui desfazer agora. Tente de novo em instantes.' }); }
  });
  // Botões do cartão de emissão (não usam o Claude). Só quem pediu mexe no próprio cartão.
  const daEmissao = (fn) => async (q, s) => { try { await fn(q, s); } catch (e) { if (!e.status) console.warn('[aria] emissão:', e.message); s.status(e.status || 500).json({ error: e.message }); } };
  r.post('/emissao/:id', daEmissao(async (q, s) => {
    const b = q.body || {}, x = await emissao.agir(q.params.id, q.atendente, b);
    if (['enviado', 'incerto', 'cancelado'].includes(x.cartao.situacao)) cerebro.anotar(q.atendente, b.acao === 'cancelar' ? 'Cancele o envio.' : 'Confirmei o número e toquei em Enviar.', x.frase);
    s.json(x);
  }));
  r.get('/emissao/:id/:n.pdf', daEmissao(async (q, s) => { const d = emissao.documento(q.params.id, q.atendente, q.params.n); s.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(d.nome)}` }).send(d.pdf); }));
  r.post('/nova-conversa', (q, s) => { cerebro.novaConversa(q.atendente); emissao.esquecer(q.atendente); s.json({ ok: true }); });

  // Ao abrir a janela: gasto do mês e últimas conversas. Aproveita para adiantar os dados.
  r.get('/estado', (q, s) => {
    dados.atualizar().catch((e) => console.warn('[aria] dados:', e.message));
    voz.ligar(); consultas.ligar();
    const c = db.prepare('SELECT id FROM conversas WHERE usuario = ? AND encerrada = 0 ORDER BY id DESC LIMIT 1').get(q.atendente);
    const hist = c ? db.prepare(`SELECT p.id, p.texto, p.resposta, p.situacao, p.ts, COALESCE((SELECT SUM(brl) FROM gastos g WHERE g.pedido_id = p.id), 0) AS custo
      FROM pedidos p WHERE p.usuario = ? AND p.ts >= (SELECT criada FROM conversas WHERE id = ?) - 5000 ORDER BY p.ts DESC LIMIT 12`).all(q.atendente, c.id).reverse() : [];
    s.json({ usuario: q.atendente, gasto: gastos.resumo(), claude: cerebro.ligado, pagamentos: pagamentos.quantos(), emissao: emissao.aberta(q.atendente), ...(app.locals.disco >= 80 ? { disco: app.locals.disco } : {}), historico: hist, ocupado: rodando.has(q.atendente) });
  });

  // ---- Ouvir (Azure Speech) ----
  r.get('/ouvir/credencial', async (q, s) => {
    try {
      const c = await voz.credencialOuvir();
      if (c.azure) {
        await dados.atualizar();
        const nomesCli = dados.lista('clientes').filter((x) => x.Inativo !== 'sim').flatMap((x) => [x.Title, x.Apelido, x.ClubeNome]);
        c.frases = [...new Set([...TERMOS, ...nomesCli].map((x) => String(x || '').trim()).filter(Boolean))];
      }
      s.set('Cache-Control', 'no-store').json(c);
    } catch (e) { s.json({ azure: false, motivo: 'erro' }); }
  });
  r.post('/ouvir/uso', (q, s) => { voz.registrarOuvido((q.body || {}).segundos); s.json({ ok: true }); });

  // ---- Memória ----
  const cuidar = (fn) => (q, s) => { try { s.json(fn(q)); } catch (e) { s.status(400).json({ error: e.message }); } };
  r.get('/memoria', cuidar(() => ({ regras: memoria.listar() })));
  r.post('/memoria', cuidar((q) => {
    const c = q.body.clienteId ? nomes.porId(q.body.clienteId) : null;
    if (q.body.clienteId && !c) throw new Error('Cliente não encontrado.');
    return memoria.gravar({ texto: q.body.texto, clienteId: c && c.id, clienteNome: c && c.Title, autor: q.atendente });
  }));
  r.put('/memoria/:id', cuidar((q) => ({ ok: memoria.editar(q.params.id, q.body.texto) })));
  r.delete('/memoria/:id', cuidar((q) => ({ ok: memoria.apagar(q.params.id) })));

  r.use((q, s) => s.status(404).json({ error: 'Não existe.' }));
  app.use((e, q, s, next) => { if (s.headersSent) return next(e); s.status(e.status || 500).json({ error: e.status === 400 ? 'Pedido inválido.' : 'Erro no servidor da Aria.' }); });

  return { app, db, dados, nomes, gastos, memoria, voz, consultas, cerebro, leitor, gravador, documentos, pagamentos, arrumador, emissao };
}

if (require.main === module) {
  const a = criarApp();
  const porta = Number(process.env.ARIA_PORT) || 3100;
  a.app.listen(porta, () => console.log(`[aria] no ar na porta ${porta} · Claude ${a.cerebro.ligado ? 'ligado' : 'SEM CHAVE'} · voz ${a.voz.temAzure ? 'Azure' : 'edge-tts'} · limite R$ ${a.gastos.LIMITE}/mês`));
  a.dados.atualizar().then(() => a.consultas.consultar('tabela_de_valores', {})).then(() => console.log('[aria] dados carregados'))
    .catch((e) => console.warn('[aria] dados ainda não carregados:', e.message))
    .then(() => a.gravador.descobrirModo()).then((m) => console.log(`[aria] gravação com conferência: ${m}`)).catch((e) => console.warn('[aria] teste de gravação:', e.message));
  // Tarefas de fundo: só script, nunca o Claude.
  const DADOS = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  a.arrumador.iniciar(process.env.DB_PATH || path.join(DADOS, 'cac-wa.db'));
  setInterval(() => a.documentos.acompanhar().then((n) => { if (n) console.log(`[aria] ${n} documento(s) marcados em processos abertos depois`); }).catch((e) => console.warn('[aria] acompanhar:', e.message)), 5 * 60000);
  setInterval(() => a.pagamentos.avisar().then((n) => { if (n) console.log(`[aria] ${n} pagamento(s) avisado(s) no sino`); }).catch((e) => console.warn('[aria] avisar pagamento:', e.message)), 60000);
  const disco = () => fs.promises.statfs(DADOS).then((d) => { const p = Math.round(100 - d.bavail / d.blocks * 100); if (p >= 80) console.warn(`[aria] ATENÇÃO: disco do servidor ${p}% cheio`); a.app.locals.disco = p; }).catch(() => {});
  disco(); setInterval(disco, 6 * 3600000);
}

module.exports = { criarApp };
