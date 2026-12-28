// ============================================================
// SERVIDOR — API HTTP + tempo real (Socket.IO) da central de WhatsApp.
// ============================================================
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const auth = require('./auth');
const { requireAuth, verifyIdToken, nomeAtendente, atendenteAutorizado } = auth;
const db = require('./db');
const wa = require('./wa');
const agendador = require('./agendador');
const graph = require('./graph');
const docsPortal = require('./docsportal');
const { criarAgenda } = require('./agenda');
const { criarMidia } = require('./midia');
const { criarEnvioDocumento } = require('./interno');

// Erros não tratados (ex.: de dentro da biblioteca do WhatsApp) NÃO derrubam mais o
// programa: antes ele reiniciava e as mensagens que estavam sendo gravadas se perdiam.
process.on('unhandledRejection', (e) => {
  console.error('[server] erro não tratado (promessa):', e && (e.stack || e.message || e));
  try { wa.registrarEvento('erro-nao-tratado', (e && (e.message || String(e))) || '?'); } catch (_) {}
});
process.on('uncaughtException', (e) => {
  console.error('[server] erro não tratado:', e && (e.stack || e.message || e));
  try { wa.registrarEvento('erro-nao-tratado', (e && (e.message || String(e))) || '?'); } catch (_) {}
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FRONT_ORIGIN = (process.env.FRONT_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
const corsOrigin = FRONT_ORIGIN.length ? FRONT_ORIGIN : true;

const app = express();
app.use(express.json({ limit: '30mb' }));
app.use(cors({ origin: corsOrigin }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigin } });

// ---- Autenticação do Socket.IO (mesmo id_token do CAC Gestão) ----
io.use(async (socket, next) => {
  try {
    const decoded = await verifyIdToken(socket.handshake.auth?.token);
    if (!atendenteAutorizado(decoded)) return next(new Error('Acesso não autorizado'));
    socket.atendente = nomeAtendente(decoded);
    next();
  } catch (e) { next(new Error('Não autorizado')); }
});

io.on('connection', (socket) => {
  console.log('[io] atendente conectado:', socket.atendente);
  socket.emit('status', wa.getEstado());
});

// ---- Arquivos de mídia (fotos/documentos) servidos para o front ----
// Só com link assinado (ver midia.js). Todo aviso de mensagem para o painel passa por
// emitirMensagem, que coloca a assinatura.
const midia = criarMidia({ dataDir: DATA_DIR });
app.use('/media', cors({ origin: corsOrigin }), midia.conferir, express.static(path.join(DATA_DIR, 'media')));
const emitirMensagem = (m) => io.emit('message', midia.assinarMensagem(m));

// ---- Rotas ----
app.get('/health', (req, res) => res.json({ ok: true }));
// Aviso da Aria para o grupo dos relatórios automáticos. Só aceita de dentro do servidor (o Caddy
// acrescenta X-Forwarded-For no que vem da internet) e com a assinatura do segredo local.
app.post('/interno/aviso', async (req, res) => {
  if (req.headers['x-forwarded-for'] || !midia.conferirInterno(req.body, req.headers['x-assinatura'])) return res.status(404).end();
  try { await wa.enviarParaGrupo((await agendador.carregarConfig()).grupoNome, req.body.texto.slice(0, 1500)); res.json({ ok: true }); }
  catch (e) { res.status(503).json({ error: e.message }); }
});

// Documento emitido pela Aria, depois que o usuário confirmou o número.
app.post('/interno/documento', criarEnvioDocumento({ wa, db, midia, emitirMensagem }));

// ============================================================
// AGENDA DE AVALIAÇÕES (psicóloga / instrutor de tiro) — páginas externas com login próprio
// (agenda.prbelico.com.br) + rotas do Gestão. Ver agenda.js.
// ============================================================
const agenda = criarAgenda({
  db: db.conexao,
  wa,
  dataDir: DATA_DIR,
  aoEnviarWhats: (enviado) => {
    if (!enviado) return;
    enviado.author = 'Agenda';
    if (!enviado.phone) enviado.phone = db.getChatPhone(enviado.jid);
    db.registrarMensagem({ ...enviado, nomeContato: null });
    emitirMensagem(enviado);
  },
  aoMudar: (d) => io.emit('agenda', d),
  // V6.21: celular do cliente para o lembrete de 1 dia antes
  buscarClientes: () => graph.getClientes(),
});
agenda.montarRotas(app, { requireAuth, express, pastaPublica: path.join(__dirname, 'public', 'agenda') });
agenda.iniciarLembretes();

// ============================================================
// ASSISTENTE (IA local) — leitura de dados protegida por token compartilhado.
// Usado pelo orquestrador que roda no PC do usuário (projeto assistente-local).
// O token fica no .env da VPS (ASSISTENTE_TOKEN) e no config do assistente local.
// ============================================================
function requireAssistente(req, res, next) {
  const esperado = process.env.ASSISTENTE_TOKEN;
  if (!esperado) return res.status(503).json({ error: 'Assistente não configurado (ASSISTENTE_TOKEN ausente no servidor).' });
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.headers['x-assistente-token'] || req.query.token || '');
  if (token !== esperado) return res.status(401).json({ error: 'Token do assistente inválido.' });
  next();
}

app.get('/dados/clientes', requireAssistente, async (req, res) => {
  try {
    const lista = await graph.getClientes();
    // Remove campo sensível (senha do gov.br) antes de entregar ao assistente.
    const limpos = (lista || []).map(c => { const { SenhaGOV, ...resto } = c; return resto; });
    res.json({ clientes: limpos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/dados/processos', requireAssistente, async (req, res) => {
  try { res.json({ processos: await graph.getProcessos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/dados/documentos', requireAssistente, async (req, res) => {
  try { res.json({ documentos: await graph.getDocumentos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/dados/armas', requireAssistente, async (req, res) => {
  try { res.json({ armas: await graph.getArmas() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/dados/orcamentos', requireAssistente, async (req, res) => {
  try { res.json({ orcamentos: await graph.getOrcamentos() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/dados/demandas', requireAssistente, async (req, res) => {
  try { res.json({ demandas: await graph.getDemandas() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// Arquivos de dados "extras" (movimentações, acessos do portal, config/ajustes de extras...).
// A lista branca fica no graph.js (getArquivoDados). Nunca expõe clientes/senha GOV.
app.get('/dados/arquivo/:nome', requireAssistente, async (req, res) => {
  try { res.json({ nome: req.params.nome, conteudo: await graph.getArquivoDados(req.params.nome) }); }
  catch (e) { res.status(e.message && e.message.includes('não liberado') ? 404 : 500).json({ error: e.message }); }
});

app.get('/status', requireAuth, (req, res) => {
  const e = wa.getEstado();
  res.json({ conectado: e.conectado, numero: e.numero, sincronizando: e.sincronizando, saude: wa.getSaude() });
});

// Diário de diagnóstico da conexão (quedas, reconexões, mensagens ilegíveis, erros)
app.get('/diagnostico', requireAuth, (req, res) => {
  const e = wa.getEstado();
  res.json({ conectado: e.conectado, numero: e.numero, saude: wa.getSaude(), eventos: wa.getDiagnostico() });
});
// Pede ao celular as mensagens que faltam numa conversa (chegam depois, pelo histórico)
app.post('/recuperar', requireAuth, async (req, res) => {
  try {
    const jids = [].concat((req.body && (req.body.jids || req.body.jid)) || []).filter(Boolean);
    if (!jids.length) return res.status(400).json({ error: 'jid é obrigatório' });
    const resultados = [];
    for (const jid of jids) {
      try { resultados.push({ jid, ...(await wa.recuperarMensagens(String(jid), 50)) }); }
      catch (e) { resultados.push({ jid, ok: false, erro: e.message }); }
    }
    console.log(`[wa] recuperar mensagens pedido por ${req.atendente}: ${jids.join(', ')}`);
    res.json({ ok: resultados.some(r => r.ok), resultados });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/qr', requireAuth, (req, res) => {
  if (!req.isAdmin) return res.status(403).json({ error: 'Apenas administradores podem parear o número.' });
  const e = wa.getEstado();
  res.json({ conectado: e.conectado, qr: e.qr });
});

app.post('/logout', requireAuth, async (req, res) => {
  if (!req.isAdmin) return res.status(403).json({ error: 'Apenas administradores podem desconectar o número.' });
  try { await wa.logout(); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/read-all', requireAuth, (req, res) => { db.marcarTodosLidos(); io.emit('read', { all: true }); res.json({ ok: true }); });

app.post('/unread', requireAuth, (req, res) => {
  const { jid } = req.body || {};
  if (!jid) return res.status(400).json({ error: 'jid é obrigatório' });
  db.marcarNaoLido(jid);
  io.emit('unread', { jid });
  res.json({ ok: true });
});

app.get('/chats', requireAuth, (req, res) => res.json({ chats: db.listarChats() }));

// "Minhas conversas": conversas em que o operador logado enviou mensagem nos últimos dias
app.get('/minhas-conversas', requireAuth, (req, res) => {
  const dias = Math.min(60, Math.max(1, Number(req.query.dias) || 7));
  res.json({ atendente: req.atendente, dias, conversas: db.conversasDoOperador(req.atendente, dias) });
});

app.get('/search', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ resultados: [] });
  res.json({ resultados: db.buscarMensagens(q) });
});

app.get('/contatos', requireAuth, (req, res) => {
  const arr = db.listarContatos().map(c => {
    let phone = c.phone;
    if (!phone && String(c.jid || '').endsWith('@s.whatsapp.net')) phone = String(c.jid).split('@')[0].replace(/\D/g, '');
    return { phone: phone || null, nome: c.nome };
  }).filter(c => c.phone);
  res.json({ contatos: arr });
});

app.get('/messages', requireAuth, (req, res) => {
  const jid = req.query.jid;
  if (!jid) return res.status(400).json({ error: 'jid é obrigatório' });
  db.marcarLido(jid);
  io.emit('read', { jid });
  res.json({ messages: db.listarMensagens(jid).map(midia.assinarMensagem) });
});

app.get('/avatar', requireAuth, async (req, res) => {
  try { res.json({ url: await wa.avatarUrl(req.query.jid) }); }
  catch (e) { res.json({ url: null }); }
});

app.post('/send', requireAuth, async (req, res) => {
  try {
    const { jid, text, quotedId } = req.body || {};
    if (!jid || !text) return res.status(400).json({ error: 'jid e text são obrigatórios' });
    let quoted = null, replyBody = null;
    if (quotedId) {
      const q = db.getMensagem(quotedId);
      if (q && q.raw) { try { quoted = JSON.parse(q.raw); } catch (e) {} }
      if (q) replyBody = (q.body || '').slice(0, 140) || (q.type && q.type !== 'text' ? `[${q.type}]` : null);
    }
    const enviado = await wa.sendText(jid, text, quoted);
    enviado.author = req.atendente;
    enviado.replyId = quotedId || null;
    enviado.replyBody = replyBody;
    if (!enviado.phone) enviado.phone = db.getChatPhone(jid); // agrupa @lid x @s.whatsapp.net
    db.registrarMensagem({ ...enviado, nomeContato: null });
    emitirMensagem(enviado);
    res.json({ ok: true, message: midia.assinarMensagem(enviado) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/send-media', requireAuth, async (req, res) => {
  try {
    const { jid, filename, mimetype, dataBase64, caption } = req.body || {};
    if (!jid || !dataBase64) return res.status(400).json({ error: 'jid e arquivo são obrigatórios' });
    const buffer = Buffer.from(dataBase64, 'base64');
    const enviado = await wa.sendMedia(jid, filename || 'arquivo', mimetype || 'application/octet-stream', buffer, caption);
    enviado.author = req.atendente;
    if (!enviado.phone) enviado.phone = db.getChatPhone(jid);
    db.registrarMensagem({ ...enviado, nomeContato: null });
    emitirMensagem(enviado);
    res.json({ ok: true, message: midia.assinarMensagem(enviado) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/forward', requireAuth, async (req, res) => {
  try {
    const { toJid, messageId } = req.body || {};
    if (!toJid || !messageId) return res.status(400).json({ error: 'toJid e messageId são obrigatórios' });
    const msg = db.getMensagem(messageId);
    if (!msg) return res.status(404).json({ error: 'Mensagem não encontrada' });
    const enviado = await wa.forward(toJid, msg);
    enviado.author = req.atendente;
    if (!enviado.phone) enviado.phone = db.getChatPhone(toJid);
    db.registrarMensagem({ ...enviado, nomeContato: null });
    emitirMensagem(enviado);
    res.json({ ok: true, message: midia.assinarMensagem(enviado) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---- Contato digitando / gravando: o painel pede ao abrir a conversa ----
app.post('/presence/subscribe', requireAuth, async (req, res) => {
  const jids = [].concat((req.body || {}).jids || (req.body || {}).jid || []).slice(0, 5);
  for (const j of jids) await wa.assinarPresenca(String(j));
  res.json({ ok: true });
});

// ---- Operadores online (o Gestão avisa "estou aqui" a cada minuto) ----
// V6.24: o último sinal fica gravado no banco (não some quando o servidor reinicia
// nem quando o operador fecha a aba). "saiu" só tira o "online", mantendo a data.
db.conexao.exec(`CREATE TABLE IF NOT EXISTS operadores_sinal (
  nome TEXT PRIMARY KEY, ultimo INTEGER, saiu INTEGER DEFAULT 0, ultimo_login INTEGER
)`);
const OPERADOR_ONLINE_MS = 150 * 1000;
const sinalOperador = (nome) => db.conexao.prepare(`SELECT * FROM operadores_sinal WHERE nome = ?`).get(nome);
app.post('/operadores/ping', requireAuth, (req, res) => {
  const agora = Date.now();
  const ant = sinalOperador(req.atendente);
  // novo login = não estava online (sem sinal recente ou tinha saído)
  const novoLogin = !ant || ant.saiu || !ant.ultimo || agora - ant.ultimo >= OPERADOR_ONLINE_MS;
  db.conexao.prepare(`INSERT INTO operadores_sinal (nome, ultimo, saiu, ultimo_login) VALUES (?, ?, 0, ?)
    ON CONFLICT(nome) DO UPDATE SET ultimo = excluded.ultimo, saiu = 0, ultimo_login = CASE WHEN ? THEN excluded.ultimo ELSE COALESCE(ultimo_login, excluded.ultimo) END`)
    .run(req.atendente, agora, agora, novoLogin ? 1 : 0);
  res.json({ ok: true });
});
app.post('/operadores/sair', requireAuth, (req, res) => {
  db.conexao.prepare(`UPDATE operadores_sinal SET saiu = 1, ultimo = ? WHERE nome = ?`).run(Date.now(), req.atendente);
  res.json({ ok: true });
});
app.get('/operadores', requireAuth, (req, res) => {
  if (!req.isAdmin) return res.status(403).json({ error: 'Apenas administradores.' });
  const agora = Date.now();
  const operadores = auth.NOMES_OPERADORES.map(nome => {
    const r = sinalOperador(nome) || {};
    const ultimo = r.ultimo || null;
    return { nome, online: !!ultimo && !r.saiu && agora - ultimo < OPERADOR_ONLINE_MS, ultimo, ultimoLogin: r.ultimo_login || null };
  });
  res.json({ operadores });
});

// ---- Editar / apagar mensagem ----
// Editar: só mensagens de texto enviadas por nós, até 15 minutos depois do envio.
// Apagar para todos: só as nossas, até 2 dias (o WhatsApp recusa depois disso).
// Apagar para mim: qualquer mensagem; some da central.
const LIMITE_EDICAO_S = 15 * 60;
const LIMITE_APAGAR_TODOS_S = 2 * 24 * 60 * 60;
app.post('/message/edit', requireAuth, async (req, res) => {
  try {
    const { messageId } = req.body || {};
    const texto = String((req.body || {}).text || '').trim();
    const msg = messageId && db.getMensagem(messageId);
    if (!msg) return res.status(404).json({ error: 'Mensagem não encontrada' });
    if (!texto) return res.status(400).json({ error: 'O texto não pode ficar vazio' });
    if (!msg.from_me || msg.type !== 'text') return res.status(400).json({ error: 'Só dá para editar mensagens de texto enviadas por nós' });
    if (msg.deleted) return res.status(400).json({ error: 'Mensagem apagada' });
    const agora = Math.floor(Date.now() / 1000);
    if (agora - Number(msg.ts) > LIMITE_EDICAO_S) return res.status(400).json({ error: 'Passou o prazo de 15 minutos para editar' });
    await wa.editarTexto(msg, texto);
    db.editarCorpo(msg.id, texto, agora);
    io.emit('message-update', { id: msg.id, jid: msg.jid, body: texto, edited: agora });
    console.log(`[wa] ${req.atendente} editou a mensagem ${msg.id}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/message/delete', requireAuth, async (req, res) => {
  try {
    const { messageId, paraTodos } = req.body || {};
    const msg = messageId && db.getMensagem(messageId);
    if (!msg) return res.status(404).json({ error: 'Mensagem não encontrada' });
    if (paraTodos) {
      if (!msg.from_me) return res.status(400).json({ error: 'Só dá para apagar para todos as mensagens enviadas por nós' });
      if (Math.floor(Date.now() / 1000) - Number(msg.ts) > LIMITE_APAGAR_TODOS_S) return res.status(400).json({ error: 'Passou o prazo do WhatsApp para apagar para todos (2 dias)' });
      await wa.apagarParaTodos(msg);
      db.marcarApagada(msg.id);
      io.emit('message-update', { id: msg.id, jid: msg.jid, deleted: true });
    } else {
      await wa.apagarParaMim(msg);
      db.ocultarMensagem(msg.id);
      io.emit('message-update', { id: msg.id, jid: msg.jid, hidden: true });
    }
    console.log(`[wa] ${req.atendente} apagou a mensagem ${msg.id} ${paraTodos ? 'para todos' : 'para mim'}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/assign', requireAuth, (req, res) => {
  const { jid } = req.body || {};
  if (!jid) return res.status(400).json({ error: 'jid é obrigatório' });
  db.definirAtendente(jid, req.atendente);
  io.emit('assigned', { jid, atendente: req.atendente });
  res.json({ ok: true });
});

// Marca uma conversa como resolvida (não requer resposta) -> sai do relatório de
// conversas sem resposta até o cliente mandar uma mensagem nova.
app.post('/resolver', requireAuth, (req, res) => {
  const { jid } = req.body || {};
  if (!jid) return res.status(400).json({ error: 'jid é obrigatório' });
  db.marcarResolvida(jid, Math.floor(Date.now() / 1000));
  io.emit('resolved', { jid });
  res.json({ ok: true });
});

// ---- Relatórios automáticos (grupo de informativos) ----
// Lista os grupos do número conectado (para escolher no painel de Configurações).
app.get('/grupos', requireAuth, async (req, res) => {
  if (!req.isAdmin) return res.status(403).json({ error: 'Apenas administradores.' });
  try { res.json({ grupos: await agendador.listarGruposDisponiveis() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Envia um relatório agora (teste). body: { tipo } ou { tipo: 'todos' }.
app.post('/relatorios/testar', requireAuth, async (req, res) => {
  if (!req.isAdmin) return res.status(403).json({ error: 'Apenas administradores.' });
  try {
    const { tipo } = req.body || {};
    if (tipo === 'todos') { const r = await agendador.enviarTodosAgora(); return res.json({ ok: true, resultado: r }); }
    const r = await agendador.enviarAgora(tipo);
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---- Importação de documentos da pasta "DOCUMENTOS PORTAL" (usada pelo Gestão) ----
app.get('/docs-portal/cliente/:id', requireAuth, async (req, res) => {
  try {
    const cliente = await docsPortal.clientePorId(req.params.id);
    res.json(await docsPortal.lerPastaCliente(cliente));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.post('/docs-portal/renomear', requireAuth, async (req, res) => {
  try {
    const { clienteId, itens } = req.body || {};
    if (!clienteId || !Array.isArray(itens) || !itens.length) return res.status(400).json({ error: 'clienteId e itens são obrigatórios' });
    res.json({ resultados: await docsPortal.renomear(clienteId, itens, req.atendente) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Habitualidades (ANEXO E) encontradas nas pastas do cliente
app.get('/habitualidades/cliente/:id', requireAuth, async (req, res) => {
  try {
    const cliente = await docsPortal.clientePorId(req.params.id);
    res.json(await docsPortal.lerHabitualidadesCliente(cliente));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.post('/docs-portal/mover-vencidos', requireAuth, async (req, res) => {
  try {
    const { clienteId, itemIds } = req.body || {};
    if (!clienteId || !Array.isArray(itemIds) || !itemIds.length) return res.status(400).json({ error: 'clienteId e itemIds são obrigatórios' });
    res.json({ resultados: await docsPortal.moverVencidos(clienteId, itemIds, req.atendente) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.post('/docs-portal/varredura', requireAuth, (req, res) => {
  docsPortal.iniciarVarredura(req.atendente);
  res.json(docsPortal.estadoVarredura());
});

app.get('/docs-portal/varredura', requireAuth, (req, res) => res.json(docsPortal.estadoVarredura()));

// ---- Resumo da última mensagem de cada conversa ----
// Corrige os resumos antigos na partida e avisa o painel a cada mudança
// (agrupando rajadas: na importação de histórico chegam muitas mensagens de uma vez).
try { const n = db.recalcularTodasUltimas(); console.log(`[db] resumo da última mensagem recalculado em ${n} conversa(s)`); }
catch (e) { console.error('[db] recalcular resumos:', e.message); }
const _previewsPendentes = new Map();
let _previewTimer = null;
db.aoMudarPreview((p) => {
  _previewsPendentes.set(p.jid, p);
  if (_previewTimer) return;
  _previewTimer = setTimeout(() => {
    _previewTimer = null;
    const lote = [..._previewsPendentes.values()];
    _previewsPendentes.clear();
    if (lote.length > 200) { io.emit('refresh'); return; }
    for (const x of lote) io.emit('chat-preview', x);
  }, 250);
});

// ---- WhatsApp: liga os eventos ao banco e ao tempo real ----
wa.initWA({
  onMessage: (registro) => {
    db.registrarMensagem(registro);
    emitirMensagem(registro);
    // V6.21: resposta do cliente ao lembrete da avaliação (SIM / NÃO)
    try { agenda.aoReceberMensagem(registro); } catch (e) { console.error('[agenda] resposta ao lembrete:', e.message); }
    // Se a mensagem foi enviada por nós (de outro aparelho), a conversa foi lida -> sincroniza
    if (registro.fromMe) { db.marcarLido(registro.jid); io.emit('read', { jid: registro.jid }); }
  },
  onStatus: (estado) => io.emit('status', { conectado: estado.conectado, qr: estado.qr, numero: estado.numero, sincronizando: estado.sincronizando, syncProgress: estado.syncProgress }),
  onRefresh: () => io.emit('refresh'),
  onRead: (jid) => { db.marcarLido(jid); io.emit('read', { jid }); },
  onReaction: (d) => io.emit('reaction', d),
  onMessageUpdate: (d) => io.emit('message-update', d),
  onPresence: (d) => io.emit('presence', d),
  onCall: (d) => io.emit('call', d),
  onSync: (info) => io.emit('sync', info),
});

// Agendador dos relatórios automáticos (checa de minuto em minuto).
agendador.iniciar();
// Copia o cadastro de clubes para a pasta do renomeador (no início e de hora em hora).
docsPortal.iniciarExportacaoClubes();

server.listen(PORT, () => console.log(`[server] ouvindo na porta ${PORT}`));
