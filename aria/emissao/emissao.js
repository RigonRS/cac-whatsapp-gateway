// ============================================================
// ARIA / EMISSÃO — gera os documentos da aba "Emissão Docs" e envia pelo WhatsApp, SÓ COM SCRIPT.
//   cliente → perguntas → falta → pronto → enviado   (situações do cartão que aparece na conversa)
// NADA sai sem a confirmação do número: quem envia é o botão do cartão, ou um "sim" dito logo depois
// da pergunta. O Claude pode abrir o cartão, mas não tem como enviar.
// Tudo fica na memória e some em 30 minutos: nenhum PDF com dados de cliente é guardado aqui.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const T = require('./textos');
const { entender, resposta, telefone, plano } = require('./pedido');
const { som } = require('../nomes');
const { hojeISO } = require('../documentos/regras');

const VALE_MS = 30 * 60000, VOZ_MS = 5 * 60000;
const c8 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-8) : ''; };
const bonito = (f) => { const d = f.slice(2), r = d.slice(2); return `(${d.slice(0, 2)}) ${r.slice(0, r.length - 4)}-${r.slice(-4)}`; };
const junta = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l.at(-1)}` : l[0]);
const erro400 = (m) => Object.assign(new Error(m), { status: 400 });

// Um PDF por vez e com prioridade baixa: o servidor tem 1 núcleo e o WhatsApp vem primeiro.
let fila = Promise.resolve();
function gerarPdf(entrada, python = process.env.ARIA_PYTHON || 'python3') {
  const p = fila.then(() => new Promise((ok, falha) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-pdf-')), saida = path.join(dir, 'doc.pdf'), cmd = [path.join(__dirname, 'pdf.py'), saida];
    const [exe, a] = process.platform === 'win32' ? [python, cmd] : ['nice', ['-n', '10', python, ...cmd]];
    const q = spawn(exe, a, { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ANTHROPIC_API_KEY: '', AZURE_CLIENT_SECRET: '' } });
    let err = ''; const t = setTimeout(() => q.kill('SIGKILL'), 40000);
    const fim = (e, v) => { clearTimeout(t); fs.rmSync(dir, { recursive: true, force: true }); if (e) falha(e); else ok(v); };
    q.stderr.on('data', (d) => { err = (err + d).slice(-400); }); q.on('error', (e) => fim(e)); q.stdin.on('error', () => {});
    q.on('close', (c) => { if (c !== 0) { console.warn('[aria] gerar PDF:', err.trim().split('\n').pop()); return fim(new Error('Não consegui gerar o PDF agora.')); } try { fim(null, fs.readFileSync(saida)); } catch (e) { fim(e); } });
    q.stdin.end(JSON.stringify(entrada));
  }));
  fila = p.catch(() => {}); return p;
}

function criarEmissao({ dados, nomes, graph, avisos, procurador, bancoWhats, pdf = gerarPdf, agora = Date.now }) {
  const todas = new Map(), perguntou = new Map(); // id -> cartão · usuario -> { id, ate } (vale "sim" por voz)
  const faxina = () => { for (const [k, e] of todas) if (agora() - e.ts > VALE_MS && !e.ocupado) todas.delete(k); };
  const cli = (e) => nomes.porId(e.clienteId);

  // ---- Números ----
  function whats(fn) { // banco do WhatsApp, só leitura
    if (!bancoWhats || !fs.existsSync(bancoWhats)) return [];
    try { const w = new (require('better-sqlite3'))(bancoWhats, { readonly: true, fileMustExist: true }); try { return fn(w); } finally { w.close(); } } catch (e) { console.warn('[aria] contatos do WhatsApp:', e.message); return []; }
  }
  const agenda = () => whats((w) => w.prepare(`SELECT phone, jid, nome FROM contatos WHERE nome IS NOT NULL AND nome <> '' UNION ALL SELECT phone, jid, name FROM chats WHERE name IS NOT NULL AND jid NOT LIKE '%@g.us'`).all())
    .map((x) => ({ nome: x.nome, fone: telefone(x.phone || (/@s\.whatsapp\.net$/.test(x.jid) ? x.jid.split('@')[0] : '')) })).filter((x) => x.fone);
  async function vinculos() { try { const v = await graph.getVinculosWhatsApp(); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }

  // Números de um cliente: celular do cadastro, vínculos feitos na página do WhatsApp e intermediador.
  async function numerosDe(c) {
    const out = [], v = await vinculos(), por = (f, quem, x) => { if (f && !out.some((o) => c8(o.fone) === c8(f))) out.push({ fone: f, quem, ...x }); };
    const vin = (k) => (typeof v[k] === 'string' ? { tipo: 'cliente', id: v[k] } : v[k]), meu = vin(c8(c.Celular));
    const deOutro = meu && (meu.tipo !== 'cliente' || String(meu.id) !== String(c.id));
    por(telefone(c.Celular), `${c.Title} · celular do cadastro${deOutro ? ' (atenção: desvinculado deste cliente no WhatsApp)' : ''}`, deOutro ? { alerta: true } : {});
    const ks = Object.keys(v).filter((k) => { const x = vin(k); return x && x.tipo === 'cliente' && String(x.id) === String(c.id); });
    if (ks.length) for (const x of agenda()) if (ks.includes(c8(x.fone))) por(x.fone, `${c.Title} · vinculado no WhatsApp`);
    if (c.PossuiIntermediador === 'sim') por(telefone(c.IntermediadorCelular), `${String(c.IntermediadorNome || '').trim() || 'Intermediador'} · intermediador de ${c.Title}`, { inter: true });
    return out;
  }
  const escolhido = (l) => (l.length && !l[0].alerta && !l.some((x) => x.inter) ? l[0].fone : null); // com intermediador ela pergunta para qual dos dois
  function donoDoNumero(f) {
    const c = dados.lista('clientes').find((x) => c8(x.Celular) === c8(f)); if (c) return `${c.Title} · celular do cadastro`;
    const i = dados.lista('clientes').find((x) => x.PossuiIntermediador === 'sim' && c8(x.IntermediadorCelular) === c8(f)); if (i) return `${i.IntermediadorNome || 'Intermediador'} · intermediador de ${i.Title}`;
    const a = agenda().find((x) => c8(x.fone) === c8(f)); return a ? `${a.nome} · contato do WhatsApp` : 'Número informado por você (não está no cadastro)';
  }
  async function acharDestino(e) {
    const c = cli(e), p = e.para;
    if (p && p.tipo === 'numero') { e.numeros = [{ fone: p.fone, quem: donoDoNumero(p.fone) }]; e.numero = p.fone; return; }
    if (p && p.tipo === 'outro') { e.numeros = []; e.numero = null; e.dica = `Não sei qual é o WhatsApp de ${p.texto}. Digite o número com DDD.`; return; }
    if (!p || p.tipo === 'cliente') { e.numeros = await numerosDe(c); e.numero = escolhido(e.numeros); }
    else {
      const r = nomes.resolver(p.texto), l = [];
      const quer = plano(p.texto).split(/[^a-z]+/).filter((x) => x.length > 1).map(som);
      const tem = (n) => { const ws = plano(String(n || '')).split(/[^a-z]+/).map(som); return quer.length && quer.every((q) => ws.includes(q)); };
      const mais = (x) => { if (x.fone && !l.some((y) => c8(y.fone) === c8(x.fone))) l.push(x); };
      if (r.situacao === 'certeza') (await numerosDe(r.cliente)).forEach(mais);
      const certos = l.length;
      if (r.situacao === 'duvida') for (const o of r.opcoes) { const x = nomes.porId(o.id); if (x) (await numerosDe(x)).slice(0, 2).forEach(mais); }
      for (const cl of dados.lista('clubes')) if (tem(cl.Title)) mais({ fone: telefone(cl.Whatsapp || cl.Telefone || cl.Celular), quem: `${cl.Title} · clube de tiro` });
      for (const a of agenda()) if (l.length < 8 && tem(a.nome)) mais({ fone: a.fone, quem: `${a.nome} · contato do WhatsApp` });
      e.numeros = l.slice(0, 8); e.numero = certos && l.length === certos ? escolhido(l) : null;
      if (!l.length) e.dica = `Não achei o WhatsApp de "${p.texto}". Digite o número com DDD.`;
    }
    if (!e.numeros.length && !e.dica) e.dica = `${c.Title} está sem celular válido no cadastro. Digite o número com DDD.`;
  }

  // ---- O que precisa ser perguntado antes de gerar ----
  const ano = (v) => /^(19|20)\d\d$/.test(String(v || ''));
  const dataOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;
  function perguntas(e) {
    const c = cli(e), l = [], r = e.campos, dois = T.temEnd2(c), Y = Number(hojeISO(agora()).slice(0, 4));
    if (dois && e.docs.some((d) => T.DOCS[d].endereco) && ![1, 2].includes(r.endereco))
      l.push({ campo: 'endereco', rotulo: 'Qual endereço usar?', tipo: 'escolha', opcoes: [1, 2].map((n) => ({ valor: n, texto: `${n}° endereço`, detalhe: T.resumoEnd(c, n) })) });
    if (e.docs.includes('residencia5')) for (const n of dois ? [1, 2] : [1]) {
      if (ano(r[`ini${n}`]) && ano(r[`fim${n}`]) && !r.reverAnos) continue;
      l.push({ campo: `ini${n}`, rotulo: `Morou no ${n}° endereço desde (ano)`, detalhe: T.resumoEnd(c, n), tipo: 'ano', valor: r[`ini${n}`] || '' }, { campo: `fim${n}`, rotulo: 'até (ano)', tipo: 'ano', valor: r.reverAnos ? r[`fim${n}`] || '' : r[`fim${n}`] || String(Y) });
    }
    if (e.docs.includes('correcaoCR')) for (const [k, t] of [['emissao', 'Data de emissão do CR'], ['atual', 'Validade que aparece hoje no sistema da PF'], ['correta', 'Validade correta do CR']])
      if (!dataOk(r[k]) || !r.datasOk) l.push({ campo: k, rotulo: t, tipo: 'data', valor: r[k] || '' });
    return l;
  }
  // Guarda só o que foi perguntado e está no formato certo.
  function responder(e, resp) {
    const pend = perguntas(e), r = { ...e.campos };
    for (const p of pend) {
      const v = resp[p.campo];
      if (p.tipo === 'escolha') { const n = Number(v); if (![1, 2].includes(n)) throw erro400('Escolha qual endereço usar.'); r[p.campo] = n; }
      else if (p.tipo === 'ano') { if (!ano(v)) throw erro400('Preencha os anos com 4 números, por exemplo 2021.'); r[p.campo] = String(v); }
      else { if (!dataOk(v)) throw erro400('Preencha as três datas.'); r[p.campo] = v; }
    }
    for (const n of [1, 2]) if (r[`ini${n}`] && r[`fim${n}`] && r[`ini${n}`] > r[`fim${n}`]) throw erro400('O ano inicial não pode ser depois do ano final.');
    if (e.docs.includes('correcaoCR')) r.datasOk = true;
    r.reverAnos = false; e.campos = r; e.pdfs = {};
  }
  async function lembrarDados(e) { // o que já foi informado antes no Gestão
    const c = cli(e);
    if (e.docs.includes('correcaoCR')) { const v = String(c.DataValidadeCR || '').split('T')[0]; if (dataOk(v)) e.campos.correta = v; }
    if (!e.docs.includes('residencia5')) return;
    let s = null; try { const t = await graph.lerDadosInterno('declaracoes_residencia'); s = t && t[String(c.id)] && t[String(c.id)].cinco; } catch (x) { /* sem cópia: pergunta */ }
    if (!s) return;
    for (const k of ['ini1', 'fim1', 'ini2', 'fim2']) if (ano(s[k])) e.campos[k] = String(s[k]);
    e.campos.adicionais = Array.isArray(s.adicionais) ? s.adicionais.slice(0, 5) : [];
    // Declaração feita em outro ano: os anos aparecem preenchidos, mas ela pede para conferir
    if (String(s.em || '').slice(0, 4) !== hojeISO(agora()).slice(0, 4)) e.campos.reverAnos = true;
  }

  // ---- Anda até onde der ----
  async function avancar(e) {
    e.erro = null; e.dica = null;
    const c = cli(e); if (!c) throw new Error('Cliente não encontrado.');
    if (perguntas(e).length) { e.situacao = 'perguntas'; return; }
    const n = e.campos.endereco || 1;
    e.falta = e.docs.map((d) => ({ doc: d, itens: T.faltando(d, c, n) })).filter((x) => x.itens.length);
    e.trava = e.falta.some((x) => x.itens.includes('estado civil') || x.itens.includes('nome') || x.itens.includes('CPF')); // sem isso o documento não serve
    if (e.falta.length && (e.trava || !e.mesmoAssim)) { e.situacao = 'falta'; return; }
    for (const d of e.docs) if (!e.pdfs[d]) {
      const x = { n, hoje: hojeISO(agora()), anos: e.campos, datas: e.campos }; let anexar = null;
      if (d === 'procuracao') { const pr = await procurador.dados(); x.outorgado = pr.outorgado; anexar = pr.pdf; }
      e.pdfs[d] = await pdf({ titulo: `${T.DOCS[d].nome} — ${c.Title}`, blocos: T.montar(d, c, x), anexar });
    }
    if (!e.numeros) await acharDestino(e);
    else if (!e.numero && !e.numeros.length) e.dica = 'Digite o número com DDD.';
    e.situacao = 'pronto';
  }
  const arquivo = (e, d) => `${T.DOCS[d].arquivo} - ${cli(e).Title}`.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').slice(0, 110).trim() + '.pdf';
  const quem = (e) => (e.numeros || []).find((x) => x.fone === e.numero);

  function frase(e) {
    const c = cli(e), l = e.docs.map((d) => T.DOCS[d]), oque = junta(l.map((d) => d.curto)), um = l.length === 1;
    const Oque = oque[0].toUpperCase() + oque.slice(1), pronto = um ? (l[0].artigo === 'a' ? 'está pronta' : 'está pronto') : 'estão prontos';
    if (e.situacao === 'perguntas') { const p = perguntas(e); return p.length === 1 && p[0].campo === 'endereco' ? `${c.Title} tem dois endereços. Uso o primeiro ou o segundo?` : `Para fazer ${oque} de ${c.Title}, preencha os dados no cartão.`; }
    if (e.situacao === 'falta') { const f = [...new Set(e.falta.flatMap((x) => x.itens))]; return `No cadastro de ${c.Title} ${f.length === 1 ? 'falta' : 'faltam'} ${junta(f)}. ${e.trava ? 'Complete o cadastro e peça de novo.' : 'Quer completar o cadastro, ou gero com o espaço em branco?'}`; }
    if (e.situacao === 'pronto') {
      const q = quem(e); if (e.erro) return e.erro;
      return `${Oque} de ${c.Title} ${pronto}. ` + (q ? `Envio para ${q.quem.split(' · ')[0]}, no número ${bonito(q.fone)}?` : (e.dica || 'Para qual destes números eu envio?'));
    }
    if (e.situacao === 'enviado') { const q = quem(e); return `${um ? (l[0].artigo === 'a' ? 'Enviada' : 'Enviado') : 'Enviados'} para ${q.quem.split(' · ')[0]}, no número ${bonito(q.fone)}.`; }
    if (e.situacao === 'incerto') return 'O WhatsApp não confirmou o envio. Confira na conversa antes de mandar de novo.';
    return 'Tudo bem, não enviei nada.';
  }
  // O que a tela recebe. Nenhum dado do cadastro além do necessário para conferir.
  function ver(e) {
    const c = e.clienteId && cli(e);
    return { id: e.id, situacao: e.situacao, cliente: c ? { id: String(c.id), nome: c.Title } : null, docs: e.docs.map((d, n) => ({ n, nome: T.DOCS[d].nome, pronto: !!e.pdfs[d], enviado: e.enviados.includes(d) })),
      perguntas: e.situacao === 'perguntas' ? perguntas(e) : undefined, falta: e.situacao === 'falta' ? e.falta.map((x) => ({ doc: T.DOCS[x.doc].nome, itens: x.itens })) : undefined, trava: e.trava || undefined,
      detalhes: e.situacao === 'pronto' ? detalhes(e) : undefined, numeros: (e.numeros || []).map((x) => ({ fone: x.fone, texto: bonito(x.fone), quem: x.quem })), numero: e.numero || null, dica: e.dica || undefined, erro: e.erro || undefined };
  }
  function detalhes(e) {
    const l = [], r = e.campos, c = cli(e);
    if (r.endereco) l.push(`Endereço usado: ${T.resumoEnd(c, r.endereco)}`);
    if (e.docs.includes('residencia5')) { l.push(`Períodos: 1° endereço de ${r.ini1} até ${r.fim1}${r.ini2 && T.temEnd2(c) ? `; 2° de ${r.ini2} até ${r.fim2}` : ''}${(r.adicionais || []).length ? `; mais ${r.adicionais.length} da última declaração` : ''}`); }
    if (e.falta.length) l.push('Vai com espaço em branco: ' + [...new Set(e.falta.flatMap((x) => x.itens))].join(', '));
    return l;
  }
  function marcar(e) { if (['pronto', 'perguntas'].includes(e.situacao)) perguntou.set(e.usuario, { id: e.id, ate: agora() + VOZ_MS }); else perguntou.delete(e.usuario); }
  const passo = (e, avisar) => { marcar(e); if (avisar) avisar('emissao', ver(e)); return frase(e); };

  // ---- Começar. op: { docs, cliente (texto) , para } ----
  async function comecar(op, { usuario, avisar }) {
    faxina();
    const e = { id: crypto.randomUUID(), usuario, ts: agora(), docs: [...new Set(op.docs)].filter((d) => T.DOCS[d]), para: op.para || null, campos: {}, pdfs: {}, enviados: [], numeros: null, numero: null, falta: [], situacao: 'cliente' };
    if (!e.docs.length) return 'Não entendi qual documento é para emitir.';
    const r = nomes.resolver(op.cliente);
    if (r.situacao === 'nada') return `Não achei o cliente "${r.ouvido}". Diga o nome completo ou o CPF.`;
    todas.set(e.id, e);
    if (r.situacao === 'duvida') { perguntou.set(usuario, { id: e.id, ate: agora() + VALE_MS }); avisar('opcoes', { ouvido: r.ouvido, lista: r.opcoes }); return `Qual deles é? ${junta(r.opcoes.map((o) => o.nome)).replace(/ e ([^,]*)$/, ' ou $1')}.`; }
    e.clienteId = r.id; return seguir(e, avisar);
  }
  async function seguir(e, avisar) { await lembrarDados(e); await avancar(e); return passo(e, avisar); }

  // Um pedido de voz ou texto. Devolve a frase, ou null se não é assunto daqui.
  async function ouvir({ usuario, texto, escolha, avisar }) {
    const q = perguntou.get(usuario), e = q && q.ate > agora() && todas.get(q.id); perguntou.delete(usuario);
    if (escolha) { if (!e || e.situacao !== 'cliente') return null; e.clienteId = String(escolha.clienteId); return seguir(e, avisar); }
    if (e && !e.ocupado && e.situacao !== 'cliente') {
      const r = resposta(texto);
      if (r) {
        if (r.nao) { cancelar(e); return passo(e, avisar); }
        if (r.sim && e.situacao === 'pronto' && e.numero) { await enviar(e, e.numero); return passo(e, avisar); }
        if (r.sim && e.situacao === 'pronto') return passo(e, avisar);
        if (r.fone && e.situacao === 'pronto') { trocarNumero(e, r.fone); return passo(e, avisar); }
        if (r.endereco && e.situacao === 'perguntas') { const p = perguntas(e); if (p.length === 1 && p[0].campo === 'endereco') { responder(e, { endereco: r.endereco }); await avancar(e); return passo(e, avisar); } }
        if (e.situacao === 'perguntas') return passo(e, avisar);
      }
    }
    const p = entender(texto); if (!p) return null;
    return comecar({ docs: p.docs, cliente: p.dono, para: p.para }, { usuario, avisar });
  }
  // Pelo Claude (quando o pedido veio de um jeito que o script não entendeu): só abre o cartão.
  function pedidoDoClaude(a, ctx) {
    const t = String(a.para || '').trim(), f = telefone(t);
    return comecar({ docs: a.documentos, cliente: a.cliente, para: !t ? null : f && !/[a-z]{3}/i.test(t) ? { tipo: 'numero', fone: f } : { tipo: /^id:/i.test(t) && t === a.cliente ? 'cliente' : 'nome', texto: t } }, ctx);
  }

  function trocarNumero(e, f) {
    const x = telefone(f); if (!x) throw erro400('Número inválido. Digite com DDD, por exemplo 54 99999-1234.');
    if (!e.numeros.some((y) => y.fone === x)) e.numeros.push({ fone: x, quem: donoDoNumero(x) });
    e.numero = x; e.erro = null; e.dica = null;
  }
  function cancelar(e) { e.situacao = 'cancelado'; e.pdfs = {}; }
  async function enviar(e, fone) {
    if (e.ocupado) throw erro400('Já estou enviando.');
    if (e.situacao !== 'pronto') throw erro400(e.situacao === 'enviado' ? 'Esse documento já foi enviado.' : 'O documento ainda não está pronto.');
    // O número confirmado tem de ser exatamente o que estava na tela
    if (!fone || fone !== e.numero || !quem(e)) throw erro400('Confira o número antes de enviar.');
    e.ocupado = true; e.erro = null;
    try {
      for (const d of e.docs.filter((x) => !e.enviados.includes(x))) {
        try { await avisos.mandarDocumento({ fone, nome: arquivo(e, d), pdf: e.pdfs[d], autor: e.usuario }); e.enviados.push(d); } catch (x) {
          if (x.naoSaiu) e.erro = `Não consegui enviar ${T.DOCS[d].curto}: ${x.message}`; else { console.warn('[aria] envio sem confirmação:', x.message); e.situacao = 'incerto'; }
          return;
        }
      }
      e.situacao = 'enviado'; console.log(`[aria] ${e.docs.length} documento(s) emitido(s) e enviado(s) a pedido de ${e.usuario}`);
    } finally { e.ocupado = false; }
  }

  // ---- Botões do cartão ----
  function meu(id, usuario) { faxina(); const e = todas.get(String(id)); if (!e || e.usuario !== usuario) throw Object.assign(new Error('Este documento venceu. Peça de novo.'), { status: 404 }); return e; }
  async function agir(id, usuario, b) {
    const e = meu(id, usuario);
    if (e.ocupado) throw erro400('Já estou enviando.');
    if (['enviado', 'incerto', 'cancelado', 'cliente'].includes(e.situacao)) throw erro400('Este cartão já foi concluído. Peça de novo se precisar.');
    if (b.acao === 'cancelar') cancelar(e);
    else if (b.acao === 'responder' && e.situacao === 'perguntas') { responder(e, b.campos || {}); await dados.atualizar(); await avancar(e); }
    else if (b.acao === 'mesmo_assim' && e.situacao === 'falta' && !e.trava) { e.mesmoAssim = true; await avancar(e); }
    else if (b.acao === 'tentar' && e.situacao === 'falta') { await dados.atualizar(); await avancar(e); }
    else if (b.acao === 'numero' && e.situacao === 'pronto') trocarNumero(e, b.numero);
    else if (b.acao === 'enviar') await enviar(e, String(b.numero || ''));
    else throw erro400('Não entendi o que fazer com o documento.');
    const f = passo(e, null); return { cartao: ver(e), frase: f };
  }
  function documento(id, usuario, n) { const e = meu(id, usuario), d = e.docs[Number(n)]; if (!d || !e.pdfs[d]) throw Object.assign(new Error('Documento não encontrado.'), { status: 404 }); return { nome: arquivo(e, d), pdf: e.pdfs[d] }; }
  const aberta = (usuario) => { faxina(); const l = [...todas.values()].filter((e) => e.usuario === usuario && ['perguntas', 'falta', 'pronto'].includes(e.situacao)); return l.length ? ver(l.at(-1)) : undefined; };

  // Conversa nova: o cartão sumiu da tela, então um "sim" solto não pode mais enviar nada.
  function esquecer(usuario) { perguntou.delete(usuario); for (const e of todas.values()) if (e.usuario === usuario && !e.ocupado && ['cliente', 'perguntas', 'falta', 'pronto'].includes(e.situacao)) cancelar(e); }

  return { ouvir, comecar, pedidoDoClaude, agir, documento, aberta, esquecer };
}
module.exports = { criarEmissao, gerarPdf, bonito };
