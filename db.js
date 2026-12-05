// ============================================================
// BANCO DE DADOS — SQLite (histórico de conversas e mensagens)
// ============================================================
const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'cac-wa.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS chats (
    jid TEXT PRIMARY KEY,
    name TEXT,
    phone TEXT,
    last_message TEXT,
    last_ts INTEGER,
    unread INTEGER DEFAULT 0,
    assigned_to TEXT
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    jid TEXT,
    phone TEXT,
    from_me INTEGER,
    body TEXT,
    type TEXT,
    media_name TEXT,
    media_url TEXT,
    saved_path TEXT,
    ts INTEGER,
    author TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages(jid, ts);
  CREATE TABLE IF NOT EXISTS contatos (
    jid TEXT PRIMARY KEY,
    phone TEXT,
    nome TEXT
  );
  CREATE TABLE IF NOT EXISTS docs_extraidos (
    item_id TEXT PRIMARY KEY,
    chave TEXT,
    dados TEXT,
    ts INTEGER
  );
`);

// Migração: adiciona colunas novas em bancos já existentes
function addCol(table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
addCol('chats', 'phone', 'TEXT');
addCol('messages', 'phone', 'TEXT');
addCol('messages', 'media_url', 'TEXT');
addCol('messages', 'reaction', 'TEXT');
addCol('messages', 'raw', 'TEXT');
addCol('messages', 'reply_id', 'TEXT');
addCol('messages', 'reply_body', 'TEXT');
// Controle do relatório "conversas sem resposta":
//  resolved_ts       -> conversa marcada como resolvida até este instante (não requer resposta)
//  report_count      -> quantas vezes já apareceu em relatórios enviados sem resposta nossa
//  report_count_ts   -> a qual "ts" da última mensagem do cliente esse contador se refere
// Mensagem apagada para todos (deleted=1), editada (edited = quando) e
// apagada só para nós (hidden=1: some da central, fica no banco).
addCol('messages', 'deleted', 'INTEGER');
addCol('messages', 'edited', 'INTEGER');
addCol('messages', 'hidden', 'INTEGER');
addCol('chats', 'resolved_ts', 'INTEGER');
addCol('chats', 'report_count', 'INTEGER');
addCol('chats', 'report_count_ts', 'INTEGER');
// Confirmação de entrega (tiques): 0 erro, 1 pendente, 2 enviada (servidor),
// 3 entregue no aparelho, 4 lida, 5 áudio ouvido. Só faz sentido nas nossas mensagens.
addCol('messages', 'status', 'INTEGER');
// Resumo da última mensagem da conversa (para a lista de conversas):
// tipo, detalhes (duração do áudio, se é áudio gravado/encaminhado), se é nossa,
// tiques e se foi apagada. Sempre recalculado a partir da mensagem mais recente visível.
addCol('chats', 'last_type', 'TEXT');
addCol('chats', 'last_meta', 'TEXT');
addCol('chats', 'last_from_me', 'INTEGER');
addCol('chats', 'last_status', 'INTEGER');
addCol('chats', 'last_deleted', 'INTEGER');
addCol('chats', 'last_id', 'TEXT');
db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_from_me_ts ON messages(from_me, ts)`);

const stmtUpsertChat = db.prepare(`
  INSERT INTO chats (jid, name, phone, last_message, last_ts, unread)
  VALUES (@jid, @name, @phone, @last_message, @last_ts, @unread)
  ON CONFLICT(jid) DO UPDATE SET
    name = COALESCE(excluded.name, chats.name),
    phone = COALESCE(excluded.phone, chats.phone),
    last_message = CASE WHEN excluded.last_ts >= COALESCE(chats.last_ts, 0) THEN excluded.last_message ELSE chats.last_message END,
    last_ts = MAX(COALESCE(chats.last_ts, 0), excluded.last_ts),
    unread = chats.unread + excluded.unread
`);

const stmtInsertMsg = db.prepare(`
  INSERT OR IGNORE INTO messages (id, jid, phone, from_me, body, type, media_name, media_url, saved_path, ts, author, raw, reply_id, reply_body, status)
  VALUES (@id, @jid, @phone, @from_me, @body, @type, @media_name, @media_url, @saved_path, @ts, @author, @raw, @reply_id, @reply_body, @status)
`);

// ---- Resumo da última mensagem (lista de conversas) ----
// O servidor avisa o painel (evento 'chat-preview') sempre que o resumo muda.
let _previewHook = null;
function aoMudarPreview(fn) { _previewHook = fn; }

// Detalhes da mensagem que a lista usa: duração do áudio/vídeo, áudio gravado (ptt), encaminhada.
function metaDaMensagem(m) {
  const meta = {};
  try {
    const p = JSON.parse(m.raw || 'null');
    const msg = (p && p.message) || {};
    const conteudo = msg.audioMessage || msg.videoMessage || msg.ptvMessage || msg.imageMessage || msg.documentMessage || msg.stickerMessage
      || msg.extendedTextMessage || null;
    if (conteudo) {
      if (conteudo.seconds != null) meta.seg = Number(conteudo.seconds) || 0;
      if (msg.audioMessage && conteudo.ptt) meta.ptt = 1;
      if (msg.ptvMessage) meta.ptv = 1;
      const ctx = conteudo.contextInfo;
      if (ctx && (ctx.isForwarded || Number(ctx.forwardingScore) > 0)) meta.fwd = 1;
    }
  } catch (e) {}
  if (m.type === 'document' && m.media_name) meta.nome = m.media_name;
  if (m.edited) meta.editada = 1;
  return meta;
}
// Texto curto da mensagem (sem o tipo: a lista mostra o ícone do tipo à parte)
function textoResumo(m) {
  if (m.type === 'indecifravel') return '⚠️ Mensagem não lida pelo sistema — confira no celular';
  return m.body || '';
}
const stmtUltimaVisivel = db.prepare(`SELECT id, from_me, body, type, media_name, ts, raw, status, deleted, edited
  FROM messages WHERE jid = ? AND COALESCE(hidden, 0) = 0 ORDER BY ts DESC, rowid DESC LIMIT 1`);
const stmtGravaPreview = db.prepare(`UPDATE chats SET last_message = @last_message, last_ts = @last_ts, last_type = @last_type,
  last_meta = @last_meta, last_from_me = @last_from_me, last_status = @last_status, last_deleted = @last_deleted, last_id = @last_id WHERE jid = @jid`);
// Recalcula o resumo a partir da mensagem visível mais recente (recebida OU enviada).
// Resolve: mensagem editada mostrando o texto antigo, apagada aparecendo, e a lista
// mostrando só a última enviada quando uma recebida chegou depois (ou fora de ordem).
function recalcularUltima(jid, emitir = true) {
  if (!jid) return null;
  const m = stmtUltimaVisivel.get(jid);
  if (!m) return null;
  const p = {
    jid,
    last_message: m.deleted ? '' : textoResumo(m),
    last_ts: m.ts,
    last_type: m.type || 'text',
    last_meta: JSON.stringify(metaDaMensagem(m)),
    last_from_me: m.from_me ? 1 : 0,
    last_status: m.status == null ? null : Number(m.status),
    last_deleted: m.deleted ? 1 : 0,
    last_id: m.id,
  };
  const atual = db.prepare(`SELECT last_message, last_ts, last_type, last_meta, last_from_me, last_status, last_deleted, last_id FROM chats WHERE jid = ?`).get(jid);
  if (!atual) return null;
  const mudou = ['last_message', 'last_ts', 'last_type', 'last_meta', 'last_from_me', 'last_status', 'last_deleted', 'last_id']
    .some(k => String(atual[k] == null ? '' : atual[k]) !== String(p[k] == null ? '' : p[k]));
  if (!mudou) return p;
  stmtGravaPreview.run(p);
  if (emitir && _previewHook) { try { _previewHook(p); } catch (e) {} }
  return p;
}
// Recalcula todas as conversas (na partida do servidor: corrige resumos antigos).
function recalcularTodasUltimas() {
  const jids = db.prepare(`SELECT jid FROM chats`).all().map(r => r.jid);
  let n = 0;
  db.transaction(() => { for (const j of jids) { if (recalcularUltima(j, false)) n++; } })();
  return n;
}

// ---- Tiques de entrega ----
// Atualizações de status que chegam antes da mensagem estar gravada (corrida no envio).
const _statusPendente = new Map();
function atualizarStatus(id, status) {
  const st = Number(status);
  if (!id || !Number.isFinite(st)) return null;
  const r = db.prepare(`UPDATE messages SET status = CASE WHEN COALESCE(status, 0) > ? THEN status ELSE ? END WHERE id = ?`).run(st, st, id);
  if (!r.changes) {
    _statusPendente.set(id, Math.max(st, _statusPendente.get(id) || 0));
    if (_statusPendente.size > 3000) _statusPendente.delete(_statusPendente.keys().next().value);
    return null;
  }
  const row = db.prepare(`SELECT jid, status FROM messages WHERE id = ?`).get(id);
  if (row) recalcularUltima(row.jid);
  return row ? { id, jid: row.jid, status: row.status } : null;
}

// Grava a mensagem. Retorna 'nova', 'substituida' (trocou o aviso de mensagem ilegível
// pela mensagem de verdade) ou 'repetida' (já existia: não mexe na conversa de novo,
// senão o contador de não lidas subia duas vezes para a mesma mensagem).
function registrarMensagem(msg) {
  const existente = msg.id ? db.prepare(`SELECT type, author, status FROM messages WHERE id = ?`).get(msg.id) : null;
  if (existente) {
    // Nossa mensagem chega duas vezes: pelo eco do WhatsApp (autor "sistema") e pela rota de envio
    // (autor = operador). Fica sempre o nome do operador (usado em "Minhas conversas").
    if (msg.fromMe && msg.author && msg.author !== 'sistema' && (!existente.author || existente.author === 'sistema')) {
      db.prepare(`UPDATE messages SET author = ? WHERE id = ?`).run(msg.author, msg.id);
    }
    if (msg.status != null && Number(msg.status) > Number(existente.status || 0)) {
      db.prepare(`UPDATE messages SET status = ? WHERE id = ?`).run(Number(msg.status), msg.id);
      recalcularUltima(msg.jid);
    }
    if (existente.type !== 'indecifravel' || msg.type === 'indecifravel') return 'repetida';
    db.prepare(`UPDATE messages SET body = ?, type = ?, media_name = ?, media_url = ?, saved_path = ?, raw = ?, reply_id = ?, reply_body = ?, phone = COALESCE(?, phone) WHERE id = ?`)
      .run(msg.body || '', msg.type || 'text', msg.mediaName || null, msg.mediaUrl || null, msg.savedPath || null, msg.raw || null, msg.replyId || null, msg.replyBody || null, msg.phone || null, msg.id);
    recalcularUltima(msg.jid);
    return 'substituida';
  }
  stmtInsertMsg.run({
    id: msg.id,
    jid: msg.jid,
    phone: msg.phone || null,
    from_me: msg.fromMe ? 1 : 0,
    body: msg.body || '',
    type: msg.type || 'text',
    media_name: msg.mediaName || null,
    media_url: msg.mediaUrl || null,
    saved_path: msg.savedPath || null,
    ts: msg.ts,
    author: msg.author || null,
    raw: msg.raw || null,
    reply_id: msg.replyId || null,
    reply_body: msg.replyBody || null,
    status: (() => {
      const pend = msg.id ? _statusPendente.get(msg.id) : undefined;
      if (pend !== undefined) _statusPendente.delete(msg.id);
      const st = Math.max(Number(msg.status) || 0, pend || 0);
      return (msg.fromMe && st) ? st : null;
    })(),
  });
  stmtUpsertChat.run({
    jid: msg.jid,
    name: msg.nomeContato || null,
    phone: msg.phone || null,
    last_message: resumoMsg(msg),
    last_ts: msg.ts,
    unread: msg.fromMe ? 0 : 1,
  });
  recalcularUltima(msg.jid);
  return 'nova';
}
function resumoMsg(msg) {
  if (msg.type === 'indecifravel') return '⚠️ Mensagem não lida pelo sistema — confira no celular';
  return (msg.type && msg.type !== 'text' && msg.type !== 'other')
    ? `[${msg.type}] ${msg.body || msg.mediaName || ''}`.trim()
    : (msg.body || '');
}
// Completa a mídia de uma mensagem que foi gravada antes do download terminar
function atualizarMidia(id, mediaName, mediaUrl, savedPath) {
  db.prepare(`UPDATE messages SET media_name = COALESCE(?, media_name), media_url = COALESCE(?, media_url), saved_path = COALESCE(?, saved_path) WHERE id = ?`)
    .run(mediaName || null, mediaUrl || null, savedPath || null, id);
}
// Mensagem mais recente da conversa que tem a chave original (para pedir ao celular as anteriores)
function ultimaMensagemComChave(jid) {
  return db.prepare(`SELECT id, ts, raw FROM messages WHERE jid = ? AND raw IS NOT NULL AND type != 'indecifravel' ORDER BY ts DESC LIMIT 1`).get(jid);
}

function listarChats() {
  return db.prepare(`SELECT * FROM chats ORDER BY last_ts DESC`).all();
}

function listarMensagens(jid, limite = 500) {
  // Traz as MAIS RECENTES (DESC + LIMIT) e devolve em ordem crescente. Antes usava ASC,
  // que trazia as 500 mais ANTIGAS: numa conversa com +500 mensagens, as recentes ficavam
  // de fora e não apareciam (ex.: metade @s.whatsapp.net antiga do contato).
  const rows = db.prepare(`SELECT * FROM messages WHERE jid = ? AND COALESCE(hidden, 0) = 0 ORDER BY ts DESC LIMIT ?`).all(jid, limite);
  return rows.reverse();
}

// ---- Mensagem apagada / editada ----
function _jidDaMensagem(id) {
  const r = db.prepare(`SELECT jid FROM messages WHERE id = ?`).get(id);
  return r ? r.jid : null;
}
function marcarApagada(id) {
  const n = db.prepare(`UPDATE messages SET deleted = 1 WHERE id = ?`).run(id).changes;
  if (n) recalcularUltima(_jidDaMensagem(id));
  return n;
}
function editarCorpo(id, body, ts) {
  const n = db.prepare(`UPDATE messages SET body = ?, edited = ? WHERE id = ?`).run(body, ts, id).changes;
  if (n) recalcularUltima(_jidDaMensagem(id));
  return n;
}
// Texto da ligação (recebida -> perdida/atendida), sem marcar como "editada"
function atualizarCorpoChamada(id, body) {
  const n = db.prepare(`UPDATE messages SET body = ? WHERE id = ? AND type = 'chamada'`).run(body, id).changes;
  if (n) recalcularUltima(_jidDaMensagem(id));
  return n;
}
function ocultarMensagem(id) {
  const n = db.prepare(`UPDATE messages SET hidden = 1 WHERE id = ?`).run(id).changes;
  if (n) recalcularUltima(_jidDaMensagem(id));
  return n;
}

// "Minhas conversas": conversas em que este operador enviou mensagem nos últimos N dias.
function conversasDoOperador(atendente, dias = 7) {
  if (!atendente) return [];
  const desde = Math.floor(Date.now() / 1000) - Math.max(1, Number(dias) || 7) * 86400;
  return db.prepare(`SELECT jid, MAX(ts) AS ultimo, COUNT(*) AS qtd FROM messages
    WHERE from_me = 1 AND ts >= ? AND LOWER(TRIM(author)) = LOWER(TRIM(?)) GROUP BY jid ORDER BY ultimo DESC`).all(desde, atendente);
}

function getMensagem(id) {
  return db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id);
}

// Telefone já conhecido de uma conversa (para agrupar mensagens enviadas ao mesmo contato)
function getChatPhone(jid) {
  const r = db.prepare(`SELECT phone FROM chats WHERE jid = ?`).get(jid);
  return (r && r.phone) ? r.phone : null;
}

const stmtUpsertContato = db.prepare(`
  INSERT INTO contatos (jid, phone, nome) VALUES (@jid, @phone, @nome)
  ON CONFLICT(jid) DO UPDATE SET
    phone = COALESCE(excluded.phone, contatos.phone),
    nome  = COALESCE(excluded.nome, contatos.nome)
`);
function salvarContato(jid, phone, nome) {
  if (!jid && !phone) return;
  try { stmtUpsertContato.run({ jid: jid || phone, phone: phone || null, nome: nome || null }); } catch (e) {}
}
function listarContatos() {
  return db.prepare(`SELECT jid, phone, nome FROM contatos WHERE nome IS NOT NULL AND nome != ''`).all();
}

// Zera nomes de conversa que ficaram iguais ao nome do próprio número conectado
function limparNomeDono(nome) {
  if (!nome) return 0;
  const r = db.prepare(`UPDATE chats SET name = NULL WHERE TRIM(name) = TRIM(?) COLLATE NOCASE`).run(nome);
  return r.changes || 0;
}

// Busca por conteúdo das mensagens; devolve a mais recente por conversa
function buscarMensagens(termo, limite = 40) {
  const rows = db.prepare(`SELECT id, jid, body, ts FROM messages WHERE body LIKE ? AND COALESCE(hidden, 0) = 0 ORDER BY ts DESC LIMIT 500`).all(`%${termo}%`);
  const vistos = new Set(); const out = [];
  for (const r of rows) { if (vistos.has(r.jid)) continue; vistos.add(r.jid); out.push(r); if (out.length >= limite) break; }
  return out;
}

function marcarLido(jid) {
  db.prepare(`UPDATE chats SET unread = 0 WHERE jid = ?`).run(jid);
}

function marcarTodosLidos() {
  db.prepare(`UPDATE chats SET unread = 0 WHERE unread > 0`).run();
}

function marcarNaoLido(jid) {
  db.prepare(`UPDATE chats SET unread = CASE WHEN unread > 0 THEN unread ELSE 1 END WHERE jid = ?`).run(jid);
}

function setReacao(id, emoji) {
  db.prepare(`UPDATE messages SET reaction = ? WHERE id = ?`).run(emoji || null, id);
}

function definirAtendente(jid, atendente) {
  db.prepare(`UPDATE chats SET assigned_to = ? WHERE jid = ?`).run(atendente, jid);
}

// ---- Relatório "conversas sem resposta" ----
// Marca uma conversa como resolvida (não requer resposta) até o instante informado.
// Volta a ser monitorada automaticamente quando o cliente mandar uma mensagem nova (ts maior).
function marcarResolvida(jid, ts) {
  db.prepare(`UPDATE chats SET resolved_ts = ? WHERE jid = ?`).run(ts || Math.floor(Date.now() / 1000), jid);
}

// Guarda quantas vezes a conversa já apareceu no relatório (count) e a qual mensagem
// do cliente (ts) esse contador se refere, para zerar quando o cliente escrever de novo.
function setContadorRelatorio(jid, count, ts) {
  db.prepare(`UPDATE chats SET report_count = ?, report_count_ts = ? WHERE jid = ?`).run(count, ts, jid);
}

// ---- Cache da leitura dos PDFs da pasta DOCUMENTOS PORTAL ----
// "chave" muda quando o conteúdo do arquivo (ou a versão do extrator) muda.
function getExtracaoDoc(itemId, chave) {
  const r = db.prepare(`SELECT chave, dados FROM docs_extraidos WHERE item_id = ?`).get(itemId);
  if (!r || r.chave !== chave) return null;
  try { return JSON.parse(r.dados); } catch (e) { return null; }
}
function salvarExtracaoDoc(itemId, chave, dados) {
  db.prepare(`INSERT INTO docs_extraidos (item_id, chave, dados, ts) VALUES (?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET chave = excluded.chave, dados = excluded.dados, ts = excluded.ts`)
    .run(itemId, chave, JSON.stringify(dados), Date.now());
}

module.exports = { conexao: db, atualizarCorpoChamada, aoMudarPreview, recalcularUltima, recalcularTodasUltimas, atualizarStatus, conversasDoOperador, atualizarMidia, ultimaMensagemComChave, marcarApagada, editarCorpo, ocultarMensagem, getExtracaoDoc, salvarExtracaoDoc, registrarMensagem, listarChats, listarMensagens, getMensagem, getChatPhone, marcarLido, marcarTodosLidos, marcarNaoLido, setReacao, definirAtendente, salvarContato, listarContatos, limparNomeDono, buscarMensagens, marcarResolvida, setContadorRelatorio };
