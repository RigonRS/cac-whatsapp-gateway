// ============================================================
// ARIA / DOCUMENTOS — deixa "Recebidos Whatsapp" arrumado, SÓ COM SCRIPT (nunca chama o Claude).
//   chegou   a cada minuto: lê o que acabou de chegar pelo WhatsApp e põe o nome certo
//   varrer   de madrugada: arruma o que ficou para trás em todas as pastas
//   voltar   devolve os nomes originais
//   contar   conta os arquivos de cada pasta, sem abrir nenhum; progresso() mostra o andamento no Gestão
// Só muda o nome: não move, não apaga e não mexe em arquivo que uma pessoa renomeou.
// ============================================================
const fs = require('fs');
const R = require('./regras');

const HORAS = [1, 5]; // a varredura trabalha entre 1h e 5h (Brasília)
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

function criarArrumador({ db, graph, dados, leitor, aoLer = () => {}, agora = Date.now, pausa = 300 }) {
  const st = db.prepare('SELECT * FROM arrumados WHERE item_id = ?');
  const stSalva = db.prepare(`INSERT INTO arrumados (item_id, ctag, hash, versao, cliente_id, nome_original, nome, ts) VALUES (@item_id, @ctag, @hash, @versao, @cliente_id, @nome_original, @nome, @ts)
    ON CONFLICT(item_id) DO UPDATE SET ctag = excluded.ctag, hash = excluded.hash, versao = excluded.versao, cliente_id = excluded.cliente_id, nome = excluded.nome, ts = excluded.ts`);
  const cfg = (k) => { const c = db.prepare('SELECT valor FROM config WHERE chave = ?').get(k); return c && c.valor; };
  const guarda = db.prepare('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor');
  const stPasta = db.prepare(`INSERT INTO recebidos_pastas (pasta_id, total, falta, erros) VALUES (@id, @total, @falta, @erros)
    ON CONFLICT(pasta_id) DO UPDATE SET total = excluded.total, falta = excluded.falta, erros = CASE WHEN @parcial THEN MIN(erros, excluded.falta) ELSE excluded.erros END`);
  const bater = (ts = agora()) => guarda.run('varrer_visto', String(ts)); // "estou trabalhando agora"
  const criado = (i) => Date.parse(i.createdDateTime || i.lastModifiedDateTime);
  const naoIdentificado = (nome) => R.chave(nome).startsWith(R.chave(R.SEM_TIPO));

  async function renomear(item, novo) {
    const [base, ext] = R.separar(novo);
    for (let n = 1; n <= 40; n++) {
      const nome = n === 1 ? novo : `${base} (${n})${ext}`;
      if (nome === item.name) return item;
      try { return { ...item, ...(await graph.renomearArquivo(item.id, nome)), name: nome }; } catch (e) { if (!/já existe/.test(e.message)) throw e; }
    }
    return item;
  }

  // Lê e renomeia um arquivo. Devolve { hash, leitura, visao, nome, pessoa } — pessoa = alguém mudou o nome depois do script.
  async function um(cliente, item, { mudarNome = true } = {}) {
    const original = item.name, ja = st.get(item.id), pessoa = !!ja && item.name !== ja.nome;
    const pronto = ja && !falta(item) && ja.ctag === item.cTag && leitor.jaLido(ja.hash);
    if (pronto) return { ...pronto, nome: item.name, pessoa };
    const buffer = await graph.baixarArquivo(item.id), r = await leitor.ler(buffer);
    let atual = item;
    if (mudarNome && !pessoa) atual = await renomear(item, R.nomeRecebido(r.leitura, cliente, ja && naoIdentificado(item.name) ? ja.nome_original : item.name, R.hojeISO(criado(item))));
    if (mudarNome || ja) stSalva.run({ item_id: item.id, ctag: atual.cTag || null, hash: r.hash, versao: leitor.VERSAO, cliente_id: cliente ? String(cliente.id) : null, nome_original: original, nome: pessoa ? ja.nome : atual.name, ts: agora() });
    try { aoLer({ cliente, item: atual, leitura: r.leitura, hash: r.hash, chegou: R.hojeISO(criado(item)) }); } catch (e) { console.warn('[aria] anotar pagamento:', e.message); }
    return { ...r, buffer, nome: atual.name, pessoa };
  }

  async function arquivos(maeId) {
    const r = (await graph.listarFilhos(maeId)).find((i) => i.folder && R.chave(i.name) === 'recebidos whatsapp'); if (!r) return [];
    const itens = await graph.listarFilhos(r.id);
    for (const s of itens.filter((i) => i.folder)) itens.push(...(await graph.listarFilhos(s.id)).filter((i) => i.file));
    return itens.filter((i) => i.file && leitor.LEGIVEL.test(i.name) && !(i.size > 25e6));
  }
  const falta = (i) => { const ja = st.get(i.id); return !ja || (ja.versao !== leitor.VERSAO && naoIdentificado(i.name)); };

  // Arruma a pasta de um cliente. Um arquivo com defeito não atrapalha os outros.
  async function pasta(cliente, maeId, { desde = 0, continuar = () => true } = {}) {
    let feitos = 0, erros = 0;
    const todos = await arquivos(maeId), antes = todos.filter(falta);
    for (const i of antes.filter((x) => criado(x) >= desde)) {
      if (!continuar()) break;
      try { await um(cliente, i); feitos++; } catch (e) { erros++; console.warn('[aria] arrumar recebido:', e.message); }
    }
    stPasta.run({ id: maeId, total: todos.length, falta: antes.length - feitos, erros, parcial: desde > 0 ? 1 : 0 });
    return { feitos, erros };
  }

  // Conta o que existe em cada pasta, uma vez, para a barra do Gestão ter um total. Depois quem atualiza é pasta().
  let contando = false;
  async function contar() {
    if (contando || cfg('contado_em')) return 0;
    contando = true;
    try {
      const pastas = await graph.listarPastasClientes(), tem = db.prepare('SELECT 1 FROM recebidos_pastas WHERE pasta_id = ?');
      guarda.run('pastas_total', String(pastas.length));
      let n = 0, seguidos = 0;
      for (const p of pastas.filter((x) => !tem.get(x.id))) { // parou no meio: continua de onde estava
        try { const t = await arquivos(p.id); if (!tem.get(p.id)) stPasta.run({ id: p.id, total: t.length, falta: t.filter(falta).length, erros: 0, parcial: 0 }); n++; seguidos = 0; }
        catch (e) { console.warn('[aria] contar pasta:', e.message); if (++seguidos >= 5) return n; }
        await espera(pausa);
      }
      guarda.run('contado_em', R.hojeISO(agora())); return n;
    } finally { contando = false; }
  }

  // Só números: nenhum nome de cliente ou de arquivo.
  function progresso() {
    const s = db.prepare('SELECT COUNT(*) AS pastas, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(falta), 0) AS falta, COALESCE(SUM(erros), 0) AS erros FROM recebidos_pastas').get();
    const l = db.prepare('SELECT nome, nome_original, ts FROM arrumados').all();
    return { contando: !cfg('contado_em'), pastas: s.pastas, pastas_total: Math.max(Number(cfg('pastas_total')) || 0, s.pastas),
      total: s.total, feitos: s.total - s.falta, falta: s.falta, erros: s.erros,
      renomeados: l.filter((a) => a.nome !== a.nome_original).length, nao_identificados: l.filter((a) => naoIdentificado(a.nome)).length,
      ultimo: l.reduce((m, a) => Math.max(m, a.ts), 0) || null, trabalhando: agora() - (Number(cfg('varrer_visto')) || 0) < 4 * 60000, horas: HORAS };
  }

  const clientePorNome = (nome) => dados.lista('clientes').find((c) => R.chave(c.Title) === R.chave(nome)) || null;
  let rodando = false;
  const sozinho = async (fn) => { if (rodando) return 0; rodando = true; try { return await fn(); } finally { rodando = false; } };

  // O que chegou desde a última olhada. O caminho salvo diz de que cliente é: ".../CR'S/Fulano/Recebidos Whatsapp/arquivo".
  const chegou = (bancoWhats) => sozinho(async () => {
    if (!fs.existsSync(bancoWhats)) return 0;
    const ate = Number(cfg('arrumado_ate')) || Math.floor(agora() / 1000) - 86400;
    const w = new (require('better-sqlite3'))(bancoWhats, { readonly: true, fileMustExist: true });
    let l; try { l = w.prepare('SELECT ts, saved_path FROM messages WHERE from_me = 0 AND saved_path IS NOT NULL AND ts > ? ORDER BY ts LIMIT 40').all(ate); } finally { w.close(); }
    if (!l.length) return 0;
    await dados.atualizar(); // cliente cadastrado agora há pouco
    let feitos = 0;
    for (const nome of new Set(l.map((m) => (String(m.saved_path).match(/\/([^/]+)\/Recebidos Whatsapp\//i) || [])[1]).filter(Boolean))) {
      const mae = await graph.pastaMaeCliente(nome); if (!mae) continue;
      feitos += (await pasta(clientePorNome(nome), mae.id, { desde: (l[0].ts - 86400) * 1000 })).feitos;
    }
    guarda.run('arrumado_ate', String(l[l.length - 1].ts)); // só avança se nada quebrou no meio
    return feitos;
  });

  const horaBR = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(agora())));
  const varrer = ({ aQualquerHora = false } = {}) => sozinho(async () => {
    const hoje = R.hojeISO(agora()), naHora = () => aQualquerHora || (horaBR() >= HORAS[0] && horaBR() < HORAS[1]);
    if (!naHora() || (!aQualquerHora && cfg('varrido_em') === hoje)) return 0;
    await dados.atualizar();
    let feitos = 0, seguidos = 0;
    const pastas = await graph.listarPastasClientes(), existe = new Set(pastas.map((p) => p.id));
    guarda.run('pastas_total', String(pastas.length));
    for (const x of db.prepare('SELECT pasta_id FROM recebidos_pastas').all()) if (!existe.has(x.pasta_id)) db.prepare('DELETE FROM recebidos_pastas WHERE pasta_id = ?').run(x.pasta_id);
    const continuar = () => { const sim = naHora(); if (sim) bater(); return sim; };
    try { for (const p of pastas) {
      if (!continuar()) return feitos; // continua na próxima madrugada
      try { const r = await pasta(clientePorNome(p.name), p.id, { continuar }); feitos += r.feitos; seguidos = 0; }
      catch (e) { console.warn('[aria] varrer pasta:', e.message); if (++seguidos >= 5) return feitos; }
      await espera(pausa); // sem pressa: o WhatsApp vem primeiro
    } } finally { bater(0); }
    guarda.run('varrido_em', hoje); guarda.run('contado_em', hoje); return feitos;
  });

  async function voltar() {
    let n = 0;
    for (const a of db.prepare('SELECT * FROM arrumados WHERE nome <> nome_original').all()) {
      try { const i = await graph.itemPorId(a.item_id); if (!i || i.name !== a.nome) continue; await graph.renomearArquivo(a.item_id, a.nome_original); db.prepare('UPDATE arrumados SET nome = nome_original WHERE item_id = ?').run(a.item_id); n++; }
      catch (e) { console.warn('[aria] voltar nome:', e.message); }
    }
    return n;
  }

  function iniciar(bancoWhats) {
    const roda = (fn, oque) => () => fn().then((n) => { if (n) console.log(`[aria] ${n} arquivo(s) recebido(s) ${oque}`); }).catch((e) => console.warn('[aria] arrumar:', e.message));
    setInterval(roda(() => chegou(bancoWhats), 'com nome novo'), 60000).unref();
    setInterval(roda(varrer, 'arrumados de madrugada'), 10 * 60000).unref();
    const conta = () => contar().then((n) => { if (n) console.log(`[aria] recebidos contados em ${n} pasta(s)`); }).catch((e) => console.warn('[aria] contar recebidos:', e.message));
    setTimeout(conta, 60000).unref(); setInterval(conta, 10 * 60000).unref();
  }
  return { um, arquivos, pasta, chegou, varrer, voltar, contar, progresso, iniciar };
}
module.exports = { criarArrumador };

// Uso no servidor:  docker compose exec aria node aria/documentos/arrumar.js agora | voltar
if (require.main === module) (async () => {
  const { abrirBanco } = require('../banco'), graph = require('../../graph'), db = abrirBanco();
  const dados = { lista: (n) => dados[n] || [], atualizar: async () => {}, clientes: await graph.lerDadosInterno('clientes') };
  const a = criarArrumador({ db, graph, dados, leitor: require('./leitor').criarLeitor({ db }) });
  const oque = process.argv[2];
  if (oque === 'agora') console.log(`Arrumados: ${await a.varrer({ aQualquerHora: true })}`);
  else if (oque === 'voltar') console.log(`Voltaram ao nome original: ${await a.voltar()}`);
  else console.log('Diga "agora" (arrumar tudo já) ou "voltar" (devolver os nomes originais).');
})().catch((e) => { console.error(e.message); process.exit(1); });
