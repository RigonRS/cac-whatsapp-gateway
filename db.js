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

const stmtUpsertChat = db.prepare(`
  INSERT INTO chats (jid, name, phone, last_message, last_ts, unread)
  VALUES (@jid, @name, @phone, @last_message, @last_ts, @unread)
  ON CONFLICT(jid) DO UPDATE SET
    name = COALESCE(excluded.name, chats.name),
    phone = COALESCE(excluded.phone, chats.phone),
    last_message = excluded.last_message,
    last_ts = excluded.last_ts,
    unread = chats.unread + excluded.unread
`);

const stmtInsertMsg = db.prepare(`
  INSERT OR IGNORE INTO messages (id, jid, phone, from_me, body, type, media_name, media_url, saved_path, ts, author, raw, reply_id, reply_body)
  VALUES (@id, @jid, @phone, @from_me, @body, @type, @media_name, @media_url, @saved_path, @ts, @author, @raw, @reply_id, @reply_body)
`);

// Grava a mensagem. Retorna 'nova', 'substituida' (trocou o aviso de mensagem ilegível
// pela mensagem de verdade) ou 'repetida' (já existia: não mexe na conversa de novo,
// senão o contador de não lidas subia duas vezes para a mesma mensagem).
function registrarMensagem(msg) {
  const existente = msg.id ? db.prepare(`SELECT type FROM messages WHERE id = ?`).get(msg.id) : null;
  if (existente) {
    if (existente.type !== 'indecifravel' || msg.type === 'indecifravel') return 'repetida';
    db.prepare(`UPDATE messages SET body = ?, type = ?, media_name = ?, media_url = ?, saved_path = ?, raw = ?, reply_id = ?, reply_body = ?, phone = COALESCE(?, phone) WHERE id = ?`)
      .run(msg.body || '', msg.type || 'text', msg.mediaName || null, msg.mediaUrl || null, msg.savedPath || null, msg.raw || null, msg.replyId || null, msg.replyBody || null, msg.phone || null, msg.id);
    const chat = db.prepare(`SELECT last_ts FROM chats WHERE jid = ?`).get(msg.jid);
    if (chat && Number(chat.last_ts) === Number(msg.ts)) {
      db.prepare(`UPDATE chats SET last_message = ? WHERE jid = ?`).run(resumoMsg(msg), msg.jid);
    }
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
  });
  stmtUpsertChat.run({
    jid: msg.jid,
    name: msg.nomeContato || null,
    phone: msg.phone || null,
    last_message: resumoMsg(msg),
    last_ts: msg.ts,
    unread: msg.fromMe ? 0 : 1,
  });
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
function marcarApagada(id) {
  return db.prepare(`UPDATE messages SET deleted = 1 WHERE id = ?`).run(id).changes;
}
function editarCorpo(id, body, ts) {
  return db.prepare(`UPDATE messages SET body = ?, edited = ? WHERE id = ?`).run(body, ts, id).changes;
}
function ocultarMensagem(id) {
  return db.prepare(`UPDATE messages SET hidden = 1 WHERE id = ?`).run(id).changes;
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

module.exports = { atualizarMidia, ultimaMensagemComChave, marcarApagada, editarCorpo, ocultarMensagem, getExtracaoDoc, salvarExtracaoDoc, registrarMensagem, listarChats, listarMensagens, getMensagem, getChatPhone, marcarLido, marcarTodosLidos, marcarNaoLido, setReacao, definirAtendente, salvarContato, listarContatos, limparNomeDono, buscarMensagens, marcarResolvida, setContadorRelatorio };
