// ============================================================
// WHATSAPP (Baileys) — conexão via QR, receber/enviar (texto e mídia),
// foto de perfil, importação de histórico e arquivamento na pasta do cliente.
// ============================================================
const path = require('path');
const fs = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const pino = require('pino');

const clientes = require('./clientes');
const SUBPASTA_INTERMEDIADOR = 'Enviado por Intermediador';
const graph = require('./graph');
const db = require('./db');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AUTH_DIR = process.env.AUTH_DIR || path.join(DATA_DIR, 'auth');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ============================================================
// DIÁRIO DE DIAGNÓSTICO — guarda os últimos eventos da conexão (quedas,
// reconexões, mensagens que não puderam ser lidas, erros) num arquivo, para
// descobrir depois por que alguma mensagem não apareceu. Sobrevive a reinícios.
// ============================================================
const DIAG_FILE = path.join(DATA_DIR, 'diagnostico.json');
const DIAG_MAX = 300;
let DIAG = [];
try { DIAG = JSON.parse(fs.readFileSync(DIAG_FILE, 'utf8')); if (!Array.isArray(DIAG)) DIAG = []; } catch (e) { DIAG = []; }
let _diagTimer = null;
function registrarEvento(tipo, detalhe) {
  const ev = { ts: Date.now(), tipo, detalhe: detalhe ? String(detalhe).slice(0, 400) : null };
  DIAG.push(ev);
  if (DIAG.length > DIAG_MAX) DIAG = DIAG.slice(-DIAG_MAX);
  console.log(`[wa][diag] ${new Date(ev.ts).toISOString()} ${tipo}${ev.detalhe ? ' — ' + ev.detalhe : ''}`);
  // Grava no disco com um pequeno atraso (agrupa rajadas de eventos)
  if (!_diagTimer) _diagTimer = setTimeout(() => {
    _diagTimer = null;
    try { fs.writeFileSync(DIAG_FILE, JSON.stringify(DIAG)); } catch (e) {}
  }, 2000);
}
function getDiagnostico() { return DIAG.slice().reverse(); }
registrarEvento('servidor-iniciado', 'o programa do WhatsApp foi (re)iniciado');

// Promessa com tempo-limite: evita que um download/envio travado segure as próximas mensagens
function comTempoLimite(promessa, ms, rotulo) {
  let t;
  return Promise.race([
    promessa,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${rotulo}: tempo esgotado (${Math.round(ms / 1000)}s)`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ============================================================
// SAÚDE DA CONEXÃO — detecta sessão corrompida (Bad MAC / falha de
// descriptografia / init queries travado) e tenta se recuperar sozinho.
// ============================================================
const saude = {
  badMacTimestamps: [],   // horários dos erros de sessão recentes
  ultimaMsgRecebida: null,
  ultimaMsgEnviada: null,
  ultimoErroDecrypt: null,
  reconexoesAuto: [],     // horários das reconexões automáticas (janela de 30 min)
  precisaReparear: false, // true = erros persistem mesmo após reconectar -> precisa QR
  ultimaConexao: null,
};
const _RE_ERRO_SESSAO = /Bad MAC|failed to decrypt|No matching sessions|init queries|closed session/i;
function _textoLog(args) {
  try {
    return (args || []).map(a => {
      if (a == null) return '';
      if (typeof a === 'string') return a;
      if (a instanceof Error) return (a.message || '') + ' ' + (a.stack || '');
      if (a.err && a.err.message) return a.err.message;
      if (a.message) return a.message;
      try { return JSON.stringify(a); } catch (e) { return String(a); }
    }).join(' ');
  } catch (e) { return ''; }
}
function contarErroSessao(args) {
  try {
    if (_RE_ERRO_SESSAO.test(_textoLog(args))) {
      const now = Date.now();
      saude.badMacTimestamps.push(now);
      saude.ultimoErroDecrypt = now;
      if (saude.badMacTimestamps.length > 500) saude.badMacTimestamps = saude.badMacTimestamps.slice(-500);
    }
  } catch (e) {}
}
function _badMacRecentes(janelaMs) {
  const now = Date.now();
  return saude.badMacTimestamps.filter(t => now - t < janelaMs).length;
}

// Logger pino que conta os erros de sessão (para o watchdog de saúde)
const _basePino = pino({ level: process.env.LOG_LEVEL || 'warn' });
function _wrapLogger(inst) {
  const mk = (name) => (...args) => { if (name === 'error' || name === 'warn' || name === 'fatal') contarErroSessao(args); return inst[name](...args); };
  const w = {
    silent: (...a) => (inst.silent ? inst.silent(...a) : undefined),
    trace: mk('trace'), debug: mk('debug'), info: mk('info'),
    warn: mk('warn'), error: mk('error'), fatal: mk('fatal'),
    child: (b) => _wrapLogger(inst.child(b)),
  };
  Object.defineProperty(w, 'level', { get: () => inst.level, set: (v) => { try { inst.level = v; } catch (e) {} }, enumerable: true, configurable: true });
  return w;
}
const logger = _wrapLogger(_basePino);

// Também captura os "Bad MAC" que o libsignal imprime direto no console.error
const _origConsoleError = console.error.bind(console);
console.error = (...args) => { try { contarErroSessao(args); } catch (e) {} return _origConsoleError(...args); };

// Watchdog: reinicia a conexão se houver surto de erros de sessão sem receber
// mensagens; após 3 tentativas sem sucesso, marca que precisa re-parear (QR).
let _watchdogAtivo = false;
function iniciarWatchdogSaude() {
  if (_watchdogAtivo) return;
  _watchdogAtivo = true;
  setInterval(() => { try { verificarSaudeConexao(); } catch (e) {} }, 60 * 1000);
}
function verificarSaudeConexao() {
  const now = Date.now();
  saude.reconexoesAuto = saude.reconexoesAuto.filter(t => now - t < 30 * 60 * 1000);
  const recentes = _badMacRecentes(3 * 60 * 1000);
  const recebendoOk = saude.ultimaMsgRecebida && (now - saude.ultimaMsgRecebida < 3 * 60 * 1000);
  // Enviar com sucesso também é sinal de conexão saudável: muitos erros de sessão são
  // apenas cópias das próprias mensagens enviadas (fromMe/@lid) que não precisam ser lidas.
  const enviandoOk = saude.ultimaMsgEnviada && (now - saude.ultimaMsgEnviada < 3 * 60 * 1000);
  if (recentes < 15 || recebendoOk || enviandoOk || saude.precisaReparear) return;
  if (saude.reconexoesAuto.length < 3) {
    console.log(`[wa][saude] surto de ${recentes} erros de sessao em 3min sem receber mensagens — reiniciando a conexao (tentativa ${saude.reconexoesAuto.length + 1}/3).`);
    saude.reconexoesAuto.push(now);
    registrarEvento('reinicio-automatico', `${recentes} erros de criptografia em 3 min sem receber mensagens`);
    saude.badMacTimestamps = [];
    try { sock && sock.end && sock.end(new Error('reinicio-automatico-saude')); } catch (e) {}
  } else {
    console.error('[wa][saude] erros de sessao persistentes apos 3 reconexoes — sessao corrompida. E NECESSARIO RE-PAREAR (desconectar + escanear o QR).');
    if (!saude.precisaReparear) registrarEvento('precisa-reparear', 'erros de criptografia continuaram após 3 reconexões');
    saude.precisaReparear = true;
  }
}
function getSaude() {
  const now = Date.now();
  return {
    precisaReparear: saude.precisaReparear,
    badMac3min: _badMacRecentes(3 * 60 * 1000),
    badMac10min: _badMacRecentes(10 * 60 * 1000),
    ultimaMsgRecebida: saude.ultimaMsgRecebida,
    minutosSemReceber: saude.ultimaMsgRecebida ? Math.round((now - saude.ultimaMsgRecebida) / 60000) : null,
    reconexoesAuto30min: saude.reconexoesAuto.length,
    statusConfirmados: saude.statusConfirmados || 0,
  };
}

let sock = null;
let estado = { conectado: false, qr: null, numero: null, sincronizando: false, syncProgress: null };
let handlers = { onMessage: () => {}, onStatus: () => {}, onRefresh: () => {}, onRead: () => {}, onReaction: () => {}, onSync: () => {}, onMessageUpdate: () => {}, onPresence: () => {}, onCall: () => {} };

// ---- Controle da sincronização de histórico (barra de progresso no front) ----
let syncTimer = null;
function marcarSyncAtivo(progress) {
  estado.sincronizando = true;
  if (typeof progress === 'number') estado.syncProgress = progress;
  handlers.onSync({ sincronizando: true, progress: estado.syncProgress });
  // Segurança: se nenhum lote novo chegar em 45s, considera a sincronização concluída.
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(marcarSyncFim, 45000);
}
function marcarSyncFim() {
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  if (!estado.sincronizando) return;
  estado.sincronizando = false; estado.syncProgress = null;
  handlers.onSync({ sincronizando: false, progress: 100 });
}
let meuNome = null;   // nome do próprio número conectado (para não usá-lo como nome de contato)

// Mapa LID (identificador de privacidade) -> telefone real, montado a partir dos contatos
const LID_PN = {};
// Nomes dos contatos (o que está salvo na agenda / pushName), por jid e por telefone (8 dígitos)
const NOMES = {};
function guardarNome(chave, nome) {
  if (chave && nome && !NOMES[chave]) NOMES[chave] = nome;
}
function registrarContatos(arr) {
  for (const c of (arr || [])) {
    try {
      const id = String(c.id || '');
      const lid = String(c.lid || '');
      if (lid.endsWith('@lid') && id.endsWith('@s.whatsapp.net')) LID_PN[lid] = id.split('@')[0].replace(/\D/g, '');
      if (id.endsWith('@lid') && String(c.jid || '').endsWith('@s.whatsapp.net')) LID_PN[id] = String(c.jid).split('@')[0].replace(/\D/g, '');
      // Nome salvo do contato (prioriza o nome da agenda, depois o pushName/verificado)
      const nome = c.name || c.notify || c.verifiedName || null;
      const phone = id.endsWith('@s.whatsapp.net') ? id.split('@')[0].replace(/\D/g, '') : (LID_PN[id] || null);
      if (nome) {
        guardarNome(id, nome);
        const dig = (phone || id.split('@')[0]).replace(/\D/g, '');
        if (dig.length >= 8) guardarNome(dig.slice(-8), nome);
        db.salvarContato(id, phone, nome);   // persiste no banco (sobrevive a reinícios)
      }
    } catch (e) {}
  }
}
// Carrega os contatos já salvos no banco para a memória (nomes por jid e telefone)
function carregarContatosSalvos() {
  try {
    for (const c of db.listarContatos()) {
      if (c.jid) guardarNome(c.jid, c.nome);
      const dig = String(c.phone || c.jid || '').replace(/\D/g, '');
      if (dig.length >= 8) guardarNome(dig.slice(-8), c.nome);
    }
  } catch (e) {}
}
// Descobre o melhor nome conhecido para um contato (agenda/pushName), por jid ou telefone
function nomeSalvo(jid, phone) {
  if (NOMES[jid]) return NOMES[jid];
  const dig = String(phone || jid || '').replace(/\D/g, '');
  if (dig.length >= 8 && NOMES[dig.slice(-8)]) return NOMES[dig.slice(-8)];
  return null;
}
function phoneDoLid(jid) {
  if (LID_PN[jid]) return LID_PN[jid];
  try { const m = sock?.signalRepository?.lidMapping; if (m?.getPNForLIDSync) { const pn = m.getPNForLIDSync(jid); if (pn) return String(pn).split('@')[0].replace(/\D/g, ''); } } catch (e) {}
  return null;
}

const EXT_POR_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'video/mp4': 'mp4', 'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

function nomeArquivoPadrao(tipo, mime, ts, id) {
  const mt = String(mime || '').split(';')[0].trim().toLowerCase();
  const ext = EXT_POR_MIME[mt] || (mt && mt.split('/')[1]) || 'bin';
  const data = new Date(ts * 1000).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // Sufixo único (parte do id da mensagem) para não sobrescrever quando várias
  // mídias chegam no mesmo segundo (ex.: várias imagens enviadas juntas)
  const uniq = id ? '-' + String(id).replace(/[^a-zA-Z0-9]/g, '').slice(-6) : '';
  return `${tipo}-${data}${uniq}.${ext}`;
}

function salvarMediaLocal(id, filename, buffer) {
  const safe = String(filename || 'arquivo').replace(/[^\w.\-]/g, '_');
  const stored = `${String(id).replace(/[^\w.\-]/g, '_')}-${safe}`.slice(-140);
  fs.writeFileSync(path.join(MEDIA_DIR, stored), buffer);
  return `/media/${stored}`;
}

// Desembrulha mensagens aninhadas (efêmeras, ver-uma-vez, documento-com-legenda, editadas)
function desembrulhar(message) {
  let msg = message || {};
  for (let i = 0; i < 5; i++) {
    if (msg.ephemeralMessage?.message) { msg = msg.ephemeralMessage.message; continue; }
    if (msg.viewOnceMessage?.message) { msg = msg.viewOnceMessage.message; continue; }
    if (msg.viewOnceMessageV2?.message) { msg = msg.viewOnceMessageV2.message; continue; }
    if (msg.viewOnceMessageV2Extension?.message) { msg = msg.viewOnceMessageV2Extension.message; continue; }
    if (msg.documentWithCaptionMessage?.message) { msg = msg.documentWithCaptionMessage.message; continue; }
    if (msg.editedMessage?.message) { msg = msg.editedMessage.message; continue; }
    if (msg.associatedChildMessage?.message) { msg = msg.associatedChildMessage.message; continue; }
    if (msg.lottieStickerMessage?.message) { msg = msg.lottieStickerMessage.message; continue; }
    if (msg.groupMentionedMessage?.message) { msg = msg.groupMentionedMessage.message; continue; }
    if (msg.botInvokeMessage?.message) { msg = msg.botInvokeMessage.message; continue; }
    break;
  }
  return msg;
}

// Texto legível de uma mensagem (para exibir citações/respostas)
function textoDeMensagem(message) {
  const msg = desembrulhar(message || {});
  return msg.conversation
    || msg.extendedTextMessage?.text
    || msg.imageMessage?.caption
    || msg.videoMessage?.caption
    || msg.documentMessage?.caption
    || (msg.imageMessage ? '[imagem]' : '')
    || (msg.videoMessage ? '[vídeo]' : '')
    || (msg.audioMessage ? '[áudio]' : '')
    || (msg.documentMessage ? '[documento]' : '')
    || (msg.stickerMessage ? '[figurinha]' : '')
    || '';
}
// Serializa {key,message} com segurança (evita quebrar o salvamento se houver algo não serializável)
function rawJSON(key, message) {
  try { return JSON.stringify({ key, message }); } catch (e) { return null; }
}
// contextInfo da mensagem (traz a citação/resposta)
function getContextInfo(message) {
  const msg = message || {};
  for (const k of Object.keys(msg)) {
    if (msg[k] && typeof msg[k] === 'object' && msg[k].contextInfo) return msg[k].contextInfo;
  }
  return null;
}

function extrairConteudo(m) {
  const msg = m.message || {};
  if (msg.conversation) return { type: 'text', body: msg.conversation };
  if (msg.extendedTextMessage) return { type: 'text', body: msg.extendedTextMessage.text || '' };
  if (msg.imageMessage) return { type: 'image', body: msg.imageMessage.caption || '', mime: msg.imageMessage.mimetype };
  if (msg.videoMessage) return { type: 'video', body: msg.videoMessage.caption || '', mime: msg.videoMessage.mimetype };
  if (msg.audioMessage) return { type: 'audio', body: '', mime: msg.audioMessage.mimetype };
  if (msg.documentMessage)
    return { type: 'document', body: msg.documentMessage.caption || '', mime: msg.documentMessage.mimetype, mediaName: msg.documentMessage.fileName };
  if (msg.stickerMessage) return { type: 'sticker', body: '', mime: msg.stickerMessage.mimetype };
  // Vídeo redondo (recado de vídeo)
  if (msg.ptvMessage) return { type: 'video', body: msg.ptvMessage.caption || '', mime: msg.ptvMessage.mimetype };
  // Contato compartilhado
  if (msg.contactMessage) return { type: 'text', body: `👤 Contato: ${msg.contactMessage.displayName || ''}${telDoVcard(msg.contactMessage.vcard)}` };
  if (msg.contactsArrayMessage) {
    const lista = (msg.contactsArrayMessage.contacts || []).map(c => `${c.displayName || ''}${telDoVcard(c.vcard)}`).join('; ');
    return { type: 'text', body: `👤 Contatos: ${lista}` };
  }
  // Localização
  const loc = msg.locationMessage || msg.liveLocationMessage;
  if (loc) {
    const nome = [loc.name, loc.address].filter(Boolean).join(' — ');
    const lat = loc.degreesLatitude, lng = loc.degreesLongitude;
    return { type: 'text', body: `📍 Localização${nome ? ': ' + nome : ''}${(lat != null && lng != null) ? ` https://maps.google.com/?q=${lat},${lng}` : ''}` };
  }
  // Enquete
  const enq = msg.pollCreationMessage || msg.pollCreationMessageV2 || msg.pollCreationMessageV3 || msg.pollCreationMessageV4;
  if (enq) return { type: 'text', body: `📊 Enquete: ${enq.name || ''}${(enq.options || []).length ? ' (' + enq.options.map(o => o.optionName).join(' / ') + ')' : ''}` };
  // Evento / respostas de botões e listas
  if (msg.eventMessage) return { type: 'text', body: `📅 Evento: ${msg.eventMessage.name || ''}` };
  if (msg.buttonsResponseMessage) return { type: 'text', body: msg.buttonsResponseMessage.selectedDisplayText || msg.buttonsResponseMessage.selectedButtonId || '[resposta de botão]' };
  if (msg.templateButtonReplyMessage) return { type: 'text', body: msg.templateButtonReplyMessage.selectedDisplayText || '[resposta de botão]' };
  if (msg.listResponseMessage) return { type: 'text', body: msg.listResponseMessage.title || msg.listResponseMessage.singleSelectReply?.selectedRowId || '[resposta de lista]' };
  if (msg.interactiveResponseMessage) return { type: 'text', body: msg.interactiveResponseMessage.body?.text || '[resposta]' };
  return { type: 'other', body: '' };
}
// Telefone de um cartão de contato (vCard)
function telDoVcard(v) {
  const m = String(v || '').match(/TEL[^:]*:([+\d\s()-]+)/i);
  return m ? ` (${m[1].trim()})` : '';
}
// Conteúdos técnicos que não são mensagem para mostrar (não precisam ir ao diário)
const _CHAVES_TECNICAS = new Set(['messageContextInfo', 'senderKeyDistributionMessage', 'reactionMessage', 'pollUpdateMessage', 'albumMessage', 'keepInChatMessage', 'pinInChatMessage', 'encReactionMessage', 'protocolMessage', 'deviceSentMessage', 'callLogMesssage', 'callLogMessage', 'secretEncryptedMessage', 'encEventResponseMessage', 'eventResponseMessage', 'messageHistoryNotice', 'messageHistoryBundle']);

// Descobre o telefone real. Para jid @lid (privacidade), tenta o número alternativo.
async function resolverPhone(jid, m) {
  if (jid.endsWith('@s.whatsapp.net')) return jid.split('@')[0].replace(/\D/g, '');
  if (jid.endsWith('@lid')) {
    const alt = m.key?.senderPn || m.key?.participantPn || m.key?.remoteJidAlt || null;
    if (alt) return String(alt).split('@')[0].replace(/\D/g, '');
    const mapped = phoneDoLid(jid);
    if (mapped) return mapped;
    try {
      const map = sock?.signalRepository?.lidMapping;
      if (map?.getPNForLID) { const pn = await map.getPNForLID(jid); if (pn) return String(pn).split('@')[0].replace(/\D/g, ''); }
    } catch (e) {}
  }
  return null;
}

// Cache de nomes de grupos (assunto/subject do grupo)
const GRUPOS = {};
async function nomeGrupo(jid) {
  if (GRUPOS[jid]) return GRUPOS[jid];
  try { const md = await sock.groupMetadata(jid); if (md?.subject) { GRUPOS[jid] = md.subject; return md.subject; } } catch (e) {}
  return null;
}

// Apaga as credenciais salvas (usado ao deslogar, para gerar um QR novo do zero)
function limparAuth() {
  try { for (const f of fs.readdirSync(AUTH_DIR)) fs.rmSync(path.join(AUTH_DIR, f), { recursive: true, force: true }); }
  catch (e) {}
}

// Reconexão centralizada (evita reconexões duplicadas concorrentes)
let _logoutIntencional = false;
let _reconectAgendado = false;
function agendarReconexao(ms, limpar) {
  if (_reconectAgendado) return;
  _reconectAgendado = true;
  setTimeout(() => {
    _reconectAgendado = false;
    try { sock && sock.end && sock.end(new Error('reconnect')); } catch (_) {}
    sock = null;
    if (limpar) limparAuth();
    conectar().catch((e) => console.error('[wa] reconectar:', e.message));
  }, ms);
}

// Cache simples (interface compatível com o Baileys: get/set/del/flushAll)
function criarCacheSimples() {
  const map = new Map();
  return {
    get: (k) => map.get(k),
    set: (k, v) => { map.set(k, v); },
    del: (k) => { map.delete(k); },
    flushAll: () => { map.clear(); },
  };
}
// Conta as retentativas de reenvio por mensagem — o Baileys usa isso para reentregar
// mensagens que o destinatário não conseguiu descriptografar (evita "Aguardando mensagem").
const msgRetryCounterCache = criarCacheSimples();

// Guarda em memória o conteúdo das últimas mensagens ENVIADAS, para o getMessage reentregar
// na hora do retry sem depender de ida ao banco (mais rápido e à prova de corrida).
const _sentCache = new Map();
function _guardarEnviada(id, message) {
  if (!id || !message) return;
  _sentCache.set(id, message);
  if (_sentCache.size > 400) { const primeiro = _sentCache.keys().next().value; _sentCache.delete(primeiro); }
}

async function conectar() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  // syncFullHistory:false -> conexão leve e confiável (evita o "init queries timed out" que
  // corrompia a sessão e deixava o ENVIO quebrado / "Aguardando mensagem"). O histórico recente
  // ainda é sincronizado normalmente. markOnlineOnConnect:false -> número aparece offline (gateway).
  // getMessage -> quando o destinatário não consegue decodificar e pede o reenvio, o Baileys
  // busca aqui o conteúdo original (guardado no banco) e reenvia — evita "Aguardando mensagem".
  sock = makeWASocket({
    version, printQRInTerminal: false, logger,
    // Chaves Signal com cache/serialização (evita corrida no "ratchet" que travava a
    // 2ª mensagem em diante em "Aguardando mensagem"). Recomendado pelo próprio Baileys.
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    syncFullHistory: false, markOnlineOnConnect: false,
    // Sem tempo-limite fixo nas consultas iniciais (evita o "init queries timed out (408)"
    // que derrubava a conexão logo após conectar). keepAlive mantém a conexão viva.
    defaultQueryTimeoutMs: undefined,
    keepAliveIntervalMs: 25000,
    retryRequestDelayMs: 500,
    msgRetryCounterCache,
    getMessage: async (key) => {
      try {
        const id = key && key.id;
        // 1º: memória (mensagens que acabamos de enviar); 2º: banco (histórico)
        if (id && _sentCache.has(id)) return _sentCache.get(id);
        const m = db.getMensagem(id);
        if (m && m.raw) { const p = JSON.parse(m.raw); if (p && p.message) return p.message; }
      } catch (e) {}
      return undefined;
    },
  });

  // Referência do socket desta conexão. Se depois for substituído por um novo,
  // os eventos que ainda dispararem neste (antigo) são ignorados — evita laço de
  // reconexão em que um socket descartado reagenda e mata o socket novo.
  const thisSock = sock;

  // CORREÇÃO DO "CONECTADO, MAS SURDO" (defeito da biblioteca Baileys 7.0.0-rc14):
  // o WhatsApp passou a mandar avisos <status> para aparelhos conectados, e a biblioteca
  // não responde "recebido" (ack). Enquanto isso, o WhatsApp SEGURA as mensagens novas
  // desta conexão e, ~50 min depois, derruba a conexão ("stream errored out" com
  // <ack class="status">) — e o ciclo se repete. Aqui respondemos o ack nós mesmos,
  // com os mesmos campos que a biblioteca usa para os outros avisos.
  let _statusAckLogado = false;
  if (sock.ws && typeof sock.ws.on === 'function' && typeof sock.sendNode === 'function') {
    sock.ws.on('CB:status', (node) => {
      if (thisSock !== sock) return;
      try {
        const a = (node && node.attrs) || {};
        if (!a.id || !a.from) return;
        const attrs = { id: a.id, to: a.from, class: 'status' };
        if (a.type) attrs.type = a.type;
        if (a.participant) attrs.participant = a.participant;
        if (a.recipient) attrs.recipient = a.recipient;
        Promise.resolve(thisSock.sendNode({ tag: 'ack', attrs }))
          .catch((e) => console.error('[wa] ack de <status>:', e && e.message));
        saude.statusConfirmados = (saude.statusConfirmados || 0) + 1;
        if (!_statusAckLogado) { _statusAckLogado = true; registrarEvento('status-confirmado', 'aviso <status> do WhatsApp respondido (correção do "conectado, mas surdo")'); }
      } catch (e) { console.error('[wa] ack de <status>:', e.message); }
    });
  } else {
    registrarEvento('erro-ao-processar', 'não foi possível instalar a correção do <status> (biblioteca diferente do esperado)');
  }

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('contacts.upsert', registrarContatos);
  sock.ev.on('contacts.update', registrarContatos);

  sock.ev.on('connection.update', async (u) => {
    if (thisSock !== sock) return; // evento de um socket antigo/descartado
    const { connection, lastDisconnect, qr } = u;
    if (qr) { estado.qr = await QRCode.toDataURL(qr); estado.conectado = false; handlers.onStatus(estado); }
    if (connection === 'open') {
      estado.conectado = true; estado.qr = null;
      estado.numero = sock?.user?.id ? sock.user.id.split(':')[0].split('@')[0] : null;
      saude.ultimaConexao = Date.now();
      handlers.onStatus(estado);
      console.log('[wa] conectado como', estado.numero);
      registrarEvento('conectado', estado.numero || '');
      // Corrige conversas cujo nome ficou com o nome do próprio número (bug antigo)
      meuNome = sock?.user?.name || sock?.user?.verifiedName || meuNome;
      if (meuNome) { try { const n = db.limparNomeDono(meuNome); if (n) console.log(`[wa] ${n} nome(s) contaminado(s) corrigido(s)`); } catch (e) {} }
    }
    if (connection === 'close') {
      estado.conectado = false;
      marcarSyncFim();
      const code = lastDisconnect?.error?.output?.statusCode;
      registrarEvento('desconectado', `código ${code || '?'} — ${lastDisconnect?.error?.message || 'sem detalhe'}`);
      handlers.onStatus(estado);
      if (code === DisconnectReason.loggedOut || _logoutIntencional) {
        _logoutIntencional = false;
        console.log('[wa] deslogado — limpando sessão e gerando novo QR.');
        agendarReconexao(2000, true);
      } else {
        console.log('[wa] reconectando...');
        agendarReconexao(3000, false);
      }
    }
  });

  // Importa histórico enviado pelo WhatsApp ao conectar
  sock.ev.on('messaging-history.set', async ({ messages, contacts, progress, isLatest }) => {
    registrarContatos(contacts);
    marcarSyncAtivo(progress);
    let n = 0;
    for (const m of (messages || [])) {
      try { if (await processarMensagem(m, false)) n++; } catch (e) {}
    }
    if (n) { console.log(`[wa] histórico importado: ${n} mensagens${typeof progress === 'number' ? ` (${progress}%)` : ''}`); registrarEvento('historico-recebido', `${n} mensagens gravadas`); handlers.onRefresh(); }
    if (isLatest) marcarSyncFim();
  });

  // type 'notify' = mensagem nova; type 'append' = mensagem adicionada ao histórico,
  // normalmente enviada/recebida por OUTRO aparelho do mesmo número. Ambos precisam
  // aparecer aqui (senão "mensagens enviadas por outros dispositivos" somem).
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const m of messages) {
      try { await processarMensagem(m, true); } catch (e) {
        console.error('[wa] processar:', e.message);
        registrarEvento('erro-ao-processar', `${m?.key?.remoteJid || '?'} — ${e.message}`);
      }
    }
  });

  // Conversa lida em outro aparelho/WhatsApp Web -> sincroniza como lida aqui
  const marcarLidoUpdate = (u) => {
    try {
      if (!u || !u.id) return;
      const uc = u.unreadCount;
      if (uc === 0 || uc === '0') handlers.onRead(u.id);
    } catch (e) {}
  };
  sock.ev.on('chats.update', (updates) => { for (const u of (updates || [])) marcarLidoUpdate(u); });
  sock.ev.on('chats.upsert', (chats) => { for (const u of (chats || [])) marcarLidoUpdate(u); });

  // Mensagem apagada para todos / editada (por nós em outro aparelho ou pelo contato).
  // Algumas versões do WhatsApp avisam por aqui; outras por um protocolMessage (ver processarMensagem).
  sock.ev.on('messages.update', (updates) => {
    for (const u of (updates || [])) {
      try {
        const id = u.key?.id; const jid = u.key?.remoteJid; const up = u.update || {};
        if (!id) continue;
        // Tiques: enviada / entregue / lida / ouvida
        if (up.status != null) aplicarStatus(id, jid, up.status);
        if (up.message === null && (up.messageStubType === 1 || up.messageStubType === 'REVOKE')) {
          aplicarApagada(id, jid);
        } else if (up.message) {
          const ed = up.message.editedMessage?.message?.protocolMessage?.editedMessage
            || up.message.protocolMessage?.editedMessage || up.message.editedMessage?.message;
          if (ed) aplicarEdicao(id, jid, textoDeMensagem(ed), Math.floor(Date.now() / 1000));
        }
      } catch (e) {}
    }
  });

  // Contato digitando / gravando áudio (só chega para conversas "assinadas" com presenceSubscribe)
  sock.ev.on('presence.update', ({ id, presences }) => {
    try {
      const estados = Object.values(presences || {}).map(p => p && p.lastKnownPresence).filter(Boolean);
      const estado = estados.includes('recording') ? 'recording' : (estados.includes('composing') ? 'composing' : (estados[0] || 'paused'));
      handlers.onPresence({ jid: id, estado });
    } catch (e) {}
  });

  // Reações às mensagens (emoji)
  // Ligações de voz / vídeo: avisa o painel e deixa registrado na conversa
  // ("Ligação de voz recebida" -> depois "perdida" ou "atendida no celular").
  sock.ev.on('call', (calls) => {
    for (const c of (calls || [])) { processarChamada(c).catch(e => console.error('[wa] chamada:', e.message)); }
  });

  sock.ev.on('messages.reaction', (reactions) => {
    for (const r of (reactions || [])) {
      try {
        const id = r.key?.id; const jid = r.key?.remoteJid;
        if (!id) continue;
        const emoji = r.reaction?.text || '';
        db.setReacao(id, emoji);
        handlers.onReaction({ id, jid, emoji });
      } catch (e) {}
    }
  });
}

// Processa uma mensagem. live=true: baixa mídia, arquiva e emite em tempo real.
// live=false: só grava (usado na importação de histórico). Retorna true se gravou.
async function processarMensagem(m, live = true) {
  const jid = m.key.remoteJid || '';
  if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter')) return false;
  if (!m.message) {
    // CIPHERTEXT (stub 2) = chegou, mas o WhatsApp não conseguiu descriptografar neste aparelho.
    // Antes era descartada sem aviso. Agora fica um aviso no lugar; se o celular reenviar
    // e der certo, o aviso é substituído pela mensagem de verdade (mesmo id).
    if (m.messageStubType === 2 || m.messageStubType === 'CIPHERTEXT') return registrarIlegivel(m, jid, live);
    return false;
  }
  m.message = desembrulhar(m.message);   // trata documento-com-legenda, efêmeras, etc.
  // Aviso de mensagem apagada para todos (REVOKE = 0) ou editada (MESSAGE_EDIT = 14):
  // não é uma mensagem nova, só altera a mensagem original.
  const pm = m.message.protocolMessage;
  if (pm) {
    const alvo = pm.key?.id;
    const ts = Number(m.messageTimestamp) || Math.floor(Date.now() / 1000);
    if (alvo && (pm.type === 0 || pm.type === 'REVOKE')) aplicarApagada(alvo, jid, live);
    else if (alvo && (pm.type === 14 || pm.type === 'MESSAGE_EDIT') && pm.editedMessage) aplicarEdicao(alvo, jid, textoDeMensagem(pm.editedMessage), ts, live);
    return false;
  }
  const ehGrupo = jid.endsWith('@g.us');

  const fromMe = !!m.key.fromMe;
  const ts = Number(m.messageTimestamp) || Math.floor(Date.now() / 1000);
  const pushName = m.pushName || null;
  const conteudo = extrairConteudo(m);
  if (conteudo.type === 'other') {
    const chaves = Object.keys(m.message || {}).filter(k => !_CHAVES_TECNICAS.has(k));
    if (chaves.length && live) registrarEvento('tipo-nao-suportado', `${jid} — ${chaves.join(', ')}`);
    return false;
  }
  const phone = ehGrupo ? null : await resolverPhone(jid, m);
  // Em conversa 1-a-1, o pushName de uma mensagem NOSSA é o nome do próprio número.
  // Aprende esse nome e limpa conversas que ficaram com ele (correção do bug antigo).
  if (fromMe && !ehGrupo && pushName && pushName !== meuNome) {
    meuNome = pushName;
    try { const n = db.limparNomeDono(meuNome); if (n) console.log(`[wa] ${n} nome(s) contaminado(s) corrigido(s)`); } catch (e) {}
  }
  // Guarda o pushName para reaproveitar em mensagens futuras deste contato
  if (pushName && !fromMe) { guardarNome(jid, pushName); if (phone) guardarNome(phone.slice(-8), pushName); }
  // Em grupo, o "contato" da conversa é o próprio grupo; quem enviou vai no campo author.
  // Em mensagens enviadas por nós (fromMe), o pushName é o NOSSO nome — nunca usar como nome do contato.
  const nomeContato = ehGrupo
    ? await nomeGrupo(jid)
    : (fromMe ? nomeSalvo(jid, phone) : (pushName || nomeSalvo(jid, phone)));

  let savedPath = null, mediaName = conteudo.mediaName || null, mediaUrl = null;
  const ehMidia = ['image', 'video', 'audio', 'document', 'sticker'].includes(conteudo.type);

  // Citação/resposta a outra mensagem
  const ctx = getContextInfo(m.message);
  let replyId = null, replyBody = null;
  if (ctx && ctx.quotedMessage) {
    replyId = ctx.stanzaId || null;
    replyBody = textoDeMensagem(ctx.quotedMessage).slice(0, 140) || null;
  }
  const montarRegistro = () => ({
    id: m.key.id, jid, phone, fromMe,
    body: conteudo.body, type: conteudo.type,
    mediaName, mediaUrl, savedPath, ts,
    author: fromMe ? 'sistema' : (ehGrupo ? pushName : null), nomeContato,
    raw: rawJSON(m.key, m.message),
    replyId, replyBody,
    status: fromMe ? (Number(m.status) || null) : null,
  });

  let jaGravada = false;
  if (ehMidia && live) {
    // Salva já (sem o arquivo): a mensagem nunca se perde, mesmo que o download demore/falhe.
    if (!mediaName) mediaName = nomeArquivoPadrao(conteudo.type, conteudo.mime, ts, m.key.id);
    const r0 = db.registrarMensagem(montarRegistro());
    // Mesma mensagem entregue de novo (reconexão) e o arquivo já foi baixado: não baixa/arquiva outra vez
    if (r0 === 'repetida') { const ja = db.getMensagem(m.key.id); if (ja && ja.media_url) return false; }
    jaGravada = true;
    // Baixa a mídia. Arquivos ENCAMINHADOS costumam falhar na 1ª tentativa
    // (o WhatsApp precisa re-hospedar a mídia original), então tentamos algumas vezes.
    let buffer = null;
    for (let tent = 1; tent <= 3 && !buffer; tent++) {
      try {
        buffer = await comTempoLimite(downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }), 60000, 'download da mídia');
      } catch (e) {
        console.error(`[wa] download mídia (tentativa ${tent}/3):`, e.message);
        if (tent < 3) await new Promise(r => setTimeout(r, 1500 * tent));
      }
    }
    if (buffer) {
      try {
        if (!mediaName) mediaName = nomeArquivoPadrao(conteudo.type, conteudo.mime, ts, m.key.id);
        mediaUrl = salvarMediaLocal(m.key.id, mediaName, buffer);
        // Só arquiva na pasta do cliente em conversas 1-a-1 (grupo não tem um único cliente).
        // Áudios não são arquivados (a pedido) — ficam só no histórico da conversa.
        if (!fromMe && !ehGrupo && phone && conteudo.type !== 'audio') {
          const cliente = await comTempoLimite(clientes.acharPorTelefone(phone), 30000, 'busca do cliente');
          // Intermediador (quem fala pelo cliente): o arquivo vai para "Recebidos Whatsapp/Enviado por Intermediador"
          // de cada cliente representado por este número.
          const representados = await comTempoLimite(clientes.acharRepresentados(phone), 30000, 'busca dos representados');
          for (const r of representados) {
            try {
              const salvo = await comTempoLimite(graph.salvarArquivoCliente(r.Title, mediaName, buffer, SUBPASTA_INTERMEDIADOR), 120000, 'envio à pasta');
              if (!savedPath) savedPath = `${graph.DOCS_PATH}/${r.Title}/${graph.SUBPASTA_RECEBIDOS}/${SUBPASTA_INTERMEDIADOR}/${(salvo && salvo.name) || mediaName}`;
              console.log(`[wa] arquivo "${mediaName}" do intermediador salvo na pasta de ${r.Title}`);
            } catch (e2) { console.error(`[wa] arquivar mídia do intermediador (${r.Title}):`, e2.message); }
          }
          if (cliente) {
            const salvo = await comTempoLimite(graph.salvarArquivoCliente(cliente.Title, mediaName, buffer), 120000, 'envio à pasta');
            savedPath = `${graph.DOCS_PATH}/${cliente.Title}/${graph.SUBPASTA_RECEBIDOS}/${(salvo && salvo.name) || mediaName}`;
            console.log(`[wa] arquivo "${mediaName}" salvo na pasta de ${cliente.Title}`);
          } else if (!representados.length) {
            console.warn(`[wa] mídia recebida de ${phone} sem cliente correspondente — não arquivada.`);
          }
        }
      } catch (e) { console.error('[wa] arquivar mídia:', e.message); }
    } else {
      console.error(`[wa] não foi possível baixar a mídia (${conteudo.type}) da mensagem ${m.key.id}.`);
      registrarEvento('midia-nao-baixada', `${phone || jid} — ${conteudo.type} (a mensagem aparece, mas sem o arquivo)`);
    }
  }

  const registro = montarRegistro();
  if (jaGravada) db.atualizarMidia(registro.id, registro.mediaName, registro.mediaUrl, registro.savedPath);
  else db.registrarMensagem(registro);
  // Recebeu/processou uma mensagem de verdade: a conexão está saudável.
  saude.ultimaMsgRecebida = Date.now();
  if (saude.precisaReparear) saude.precisaReparear = false;
  if (live) handlers.onMessage(registro);
  return true;
}

// ---- Ligações ----
const _chamadas = new Map();   // id da chamada -> { jid, video, atendida }
function textoChamada(video, situacao) {
  const tipo = video ? 'Chamada de vídeo' : 'Ligação de voz';
  if (situacao === 'perdida') return `${video ? '📹' : '📞'} ${tipo} perdida`;
  if (situacao === 'atendida') return `${video ? '📹' : '📞'} ${tipo} atendida (no celular)`;
  if (situacao === 'recusada') return `${video ? '📹' : '📞'} ${tipo} recusada`;
  return `${video ? '📹' : '📞'} ${tipo} recebida`;
}
async function processarChamada(c) {
  if (!c || !c.id || !c.from) return;
  if (c.isGroup || String(c.from).endsWith('@g.us')) return;
  const status = c.status;            // offer | ringing | accept | reject | timeout | terminate
  const video = !!c.isVideo;
  if (status === 'offer') {
    if (_chamadas.has(c.id)) return;
    _chamadas.set(c.id, { jid: c.from, video, atendida: false });
    if (_chamadas.size > 300) _chamadas.delete(_chamadas.keys().next().value);
    let phone = null;
    try { phone = await resolverPhone(c.from, { key: { remoteJid: c.from } }); } catch (e) {}
    const ts = Math.floor((c.date ? new Date(c.date).getTime() : Date.now()) / 1000) || Math.floor(Date.now() / 1000);
    const registro = {
      id: 'CALL-' + c.id, jid: c.from, phone, fromMe: false, body: textoChamada(video, 'recebida'), type: 'chamada',
      mediaName: null, mediaUrl: null, savedPath: null, ts, author: null, nomeContato: nomeSalvo(c.from, phone), raw: null, replyId: null, replyBody: null,
    };
    if (db.registrarMensagem(registro) === 'nova') handlers.onMessage(registro);
    handlers.onCall({ id: c.id, jid: c.from, phone, video, status: 'recebendo', nome: registro.nomeContato || null });
    return;
  }
  const info = _chamadas.get(c.id);
  if (!info) return;
  let situacao = null;
  if (status === 'accept') { info.atendida = true; situacao = 'atendida'; }
  else if (status === 'reject') situacao = info.atendida ? null : 'recusada';
  else if (status === 'timeout' || status === 'terminate') situacao = info.atendida ? null : 'perdida';
  if (!situacao) return;
  const id = 'CALL-' + c.id;
  if (db.atualizarCorpoChamada(id, textoChamada(info.video, situacao))) {
    handlers.onMessageUpdate({ id, jid: info.jid, body: textoChamada(info.video, situacao), chamada: true });
  }
  handlers.onCall({ id: c.id, jid: info.jid, video: info.video, status: situacao });
  if (status === 'timeout' || status === 'terminate' || status === 'reject') _chamadas.delete(c.id);
}

// Grava um aviso no lugar de uma mensagem que não pôde ser descriptografada
async function registrarIlegivel(m, jid, live) {
  const fromMe = !!m.key.fromMe;
  const ehGrupo = jid.endsWith('@g.us');
  const ts = Number(m.messageTimestamp) || Math.floor(Date.now() / 1000);
  let phone = null;
  try { phone = ehGrupo ? null : await resolverPhone(jid, m); } catch (e) {}
  const registro = {
    id: m.key.id, jid, phone, fromMe,
    body: '⚠️ Esta mensagem não pôde ser lida pelo sistema (falha de criptografia do WhatsApp). Confira no celular — se o celular reenviar, ela aparece aqui sozinha.',
    type: 'indecifravel', mediaName: null, mediaUrl: null, savedPath: null, ts,
    author: fromMe ? 'sistema' : (ehGrupo ? (m.pushName || null) : null),
    nomeContato: ehGrupo ? await nomeGrupo(jid) : (fromMe ? nomeSalvo(jid, phone) : (m.pushName || nomeSalvo(jid, phone))),
    raw: rawJSON(m.key, null), replyId: null, replyBody: null,
  };
  const r = db.registrarMensagem(registro);
  if (r === 'nova') {
    saude.ultimoErroDecrypt = Date.now();
    registrarEvento('mensagem-ilegivel', `${phone || jid} ${fromMe ? '(enviada pelo celular)' : '(recebida)'} — ${(m.messageStubParameters || []).join(' ') || 'sem detalhe'}`);
    if (live) handlers.onMessage(registro);
  }
  return r === 'nova';
}

// Pede ao CELULAR as mensagens anteriores à última que temos desta conversa
// (preenche buracos: mensagens que chegaram no celular mas não aqui).
// O resultado chega depois, pelo evento de histórico (messaging-history.set).
async function recuperarMensagens(jid, qtd = 50) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  if (typeof sock.fetchMessageHistory !== 'function') throw new Error('Esta versão da conexão não permite buscar mensagens no celular.');
  const ancora = db.ultimaMensagemComChave(jid);
  if (!ancora) throw new Error('Conversa sem mensagens de referência para buscar.');
  let key = null;
  try { key = JSON.parse(ancora.raw).key; } catch (e) {}
  if (!key || !key.id) throw new Error('Conversa sem mensagens de referência para buscar.');
  const pedido = await sock.fetchMessageHistory(qtd, { remoteJid: key.remoteJid || jid, fromMe: !!key.fromMe, id: key.id }, Number(ancora.ts) * 1000);
  registrarEvento('recuperacao-pedida', `${jid} — até ${qtd} mensagens antes de ${new Date(ancora.ts * 1000).toISOString()}`);
  return { ok: true, pedido: pedido || null };
}

async function sendText(jid, texto, quoted, extra) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const alvo = jid.includes('@') ? jid : `${jid.replace(/\D/g, '')}@s.whatsapp.net`;
  const opts = quoted ? { quoted } : {};
  const r = await sock.sendMessage(alvo, { text: texto, ...(extra || {}) }, opts);
  _guardarEnviada(r.key.id, r.message);
  saude.ultimaMsgEnviada = Date.now();
  return { id: r.key.id, jid: alvo, phone: alvo.endsWith('@s.whatsapp.net') ? alvo.split('@')[0] : null, fromMe: true, body: texto, type: 'text', ts: Math.floor(Date.now() / 1000), author: 'sistema', raw: rawJSON(r.key, r.message), status: 2 };
}

async function sendMedia(jid, filename, mimetype, buffer, caption, extra) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const alvo = jid.includes('@') ? jid : `${jid.replace(/\D/g, '')}@s.whatsapp.net`;
  const mt = mimetype || 'application/octet-stream';
  let content, tipo;
  if (mt.startsWith('image/')) { content = { image: buffer, caption: caption || undefined, mimetype: mt }; tipo = 'image'; }
  else if (mt.startsWith('video/')) { content = { video: buffer, caption: caption || undefined, mimetype: mt }; tipo = 'video'; }
  else if (mt.startsWith('audio/')) { content = { audio: buffer, mimetype: mt }; tipo = 'audio'; }
  else { content = { document: buffer, fileName: filename, mimetype: mt, caption: caption || undefined }; tipo = 'document'; }
  const r = await sock.sendMessage(alvo, { ...content, ...(extra || {}) });
  _guardarEnviada(r.key.id, r.message);
  saude.ultimaMsgEnviada = Date.now();
  const mediaUrl = salvarMediaLocal(r.key.id, filename, buffer);
  return { id: r.key.id, jid: alvo, phone: alvo.endsWith('@s.whatsapp.net') ? alvo.split('@')[0] : null, fromMe: true, body: caption || '', type: tipo, mediaName: filename, mediaUrl, ts: Math.floor(Date.now() / 1000), author: 'sistema', raw: rawJSON(r.key, r.message), status: 2 };
}

// ---- Apagar / editar mensagem ----
// Chave original da mensagem no WhatsApp (guardada no "raw"); sem ela, monta pelo id.
function chaveDaMensagem(msg) {
  try { const k = JSON.parse(msg.raw || 'null')?.key; if (k && k.id) return k; } catch (e) {}
  return { remoteJid: msg.jid, fromMe: !!msg.from_me, id: msg.id };
}
function aplicarApagada(id, jid, live = true) {
  if (db.marcarApagada(id) && live) handlers.onMessageUpdate({ id, jid, deleted: true });
}
// Tique de entrega de uma mensagem nossa (só sobe: entregue não volta a "enviada")
function aplicarStatus(id, jid, status) {
  const st = Number(status);
  if (!Number.isFinite(st)) return;
  try {
    const r = db.atualizarStatus(id, st);
    if (r) handlers.onMessageUpdate({ id, jid: r.jid || jid, status: r.status });
  } catch (e) {}
}
function aplicarEdicao(id, jid, body, ts, live = true) {
  if (!body) return;
  if (db.editarCorpo(id, body, ts) && live) handlers.onMessageUpdate({ id, jid, body, edited: ts });
}
// Apaga para todos (some do celular do contato também).
async function apagarParaTodos(msg) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const key = chaveDaMensagem(msg);
  await sock.sendMessage(key.remoteJid, { delete: key });
}
// Apaga só para nós: tira do WhatsApp deste número (melhor esforço) — a central esconde de qualquer jeito.
async function apagarParaMim(msg) {
  if (!sock || !estado.conectado) return;
  const key = chaveDaMensagem(msg);
  try { await sock.chatModify({ deleteForMe: { deleteMedia: true, key, timestamp: Number(msg.ts) || Math.floor(Date.now() / 1000) } }, key.remoteJid); }
  catch (e) { console.warn('[wa] apagar para mim:', e.message); }
}
// Edita o texto de uma mensagem enviada por nós.
async function editarTexto(msg, texto) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const key = chaveDaMensagem(msg);
  await sock.sendMessage(key.remoteJid, { text: texto, edit: key });
}

// Pede ao WhatsApp para avisar quando o contato estiver digitando/gravando (vale por um tempo).
async function assinarPresenca(jid) {
  if (!sock || !estado.conectado || !jid || String(jid).endsWith('@g.us')) return;
  try { await sock.presenceSubscribe(jid); } catch (e) {}
}

// Desconecta o número (desloga a sessão). O WhatsApp volta a pedir um novo QR.
// NÃO depende do sock.logout() concluir — a sessão pode estar travada/corrompida.
async function logout() {
  estado.conectado = false; estado.numero = null; estado.qr = null;
  saude.precisaReparear = false; saude.badMacTimestamps = []; saude.reconexoesAuto = [];
  handlers.onStatus(estado);
  _logoutIntencional = true;
  // Tenta deslogar direito (fire-and-forget, com timeout implícito pela rede de segurança abaixo)
  try { if (sock && sock.logout) sock.logout().catch(() => {}); } catch (e) {}
  // Rede de segurança: limpa as credenciais e reconecta em ~1,5s, gerando um QR novo,
  // mesmo que o logout normal trave por causa da sessão corrompida.
  agendarReconexao(1500, true);
  return true;
}

// Encaminha uma mensagem já registrada (texto ou mídia) para outro contato
const MIME_POR_TIPO = { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/ogg', sticker: 'image/webp' };
// Marca de "Encaminhada" que o WhatsApp mostra para quem recebe.
const MARCA_ENCAMINHADA = { contextInfo: { isForwarded: true, forwardingScore: 1 } };
async function forward(toJid, msg) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const tipo = msg.type || 'text';
  const alvo = toJid.includes('@') ? toJid : `${toJid.replace(/\D/g, '')}@s.whatsapp.net`;
  // 1º) Encaminhamento "de verdade" do WhatsApp (com a mensagem original guardada)
  try {
    const orig = JSON.parse(msg.raw || 'null');
    if (orig && orig.key && orig.message) {
      const r = await sock.sendMessage(alvo, { forward: { key: orig.key, message: orig.message } });
      _guardarEnviada(r.key.id, r.message);
      saude.ultimaMsgEnviada = Date.now();
      return { id: r.key.id, jid: alvo, phone: alvo.endsWith('@s.whatsapp.net') ? alvo.split('@')[0] : null, fromMe: true,
        body: msg.body || '', type: tipo, mediaName: msg.media_name || null, mediaUrl: msg.media_url || null,
        ts: Math.floor(Date.now() / 1000), author: 'sistema', raw: rawJSON(r.key, r.message), status: 2 };
    }
  } catch (e) { console.warn('[wa] encaminhar (original):', e.message); }
  // 2º) Reenvia o conteúdo, marcado como encaminhado
  if (tipo === 'text' || tipo === 'other' || !msg.media_url) {
    return sendText(toJid, msg.body || '', null, MARCA_ENCAMINHADA);
  }
  const stored = String(msg.media_url).replace('/media/', '');
  const buffer = fs.readFileSync(path.join(MEDIA_DIR, stored));
  const ext = (msg.media_name || '').split('.').pop().toLowerCase();
  const mime = MIME_POR_TIPO[tipo]
    || Object.keys(EXT_POR_MIME).find(k => EXT_POR_MIME[k] === ext)
    || 'application/octet-stream';
  return sendMedia(toJid, msg.media_name || 'arquivo', mime, buffer, msg.body || undefined, MARCA_ENCAMINHADA);
}

async function avatarUrl(jid) {
  if (!sock) return null;
  let alvo = jid.includes('@') ? jid : `${jid.replace(/\D/g, '')}@s.whatsapp.net`;
  try { const u = await sock.profilePictureUrl(alvo, 'image'); if (u) return u; } catch (e) {}
  // Se for @lid, tenta pelo telefone real
  if (String(jid).endsWith('@lid')) {
    const pn = phoneDoLid(jid);
    if (pn) { try { return await sock.profilePictureUrl(`${pn}@s.whatsapp.net`, 'image'); } catch (e) {} }
  }
  return null;
}

// ---- Grupos (usado pelos relatórios automáticos) ----
// Lista os grupos de que o número participa: [{ jid, nome }].
async function listarGrupos() {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  const grupos = await sock.groupFetchAllParticipating();
  return Object.values(grupos || {})
    .map(g => ({ jid: g.id, nome: g.subject || '' }))
    .sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
}

// Envia um texto a um grupo identificado pelo NOME (assunto) ou já pelo jid (@g.us).
async function enviarParaGrupo(nomeOuJid, texto) {
  let jid = String(nomeOuJid || '').trim();
  if (!jid) throw new Error('Grupo não informado.');
  if (!jid.endsWith('@g.us')) {
    const grupos = await listarGrupos();
    const alvo = jid.toLowerCase();
    const g = grupos.find(x => (x.nome || '').trim().toLowerCase() === alvo);
    if (!g) throw new Error(`Grupo "${nomeOuJid}" não encontrado nos grupos do número conectado.`);
    jid = g.jid;
  }
  return sendText(jid, texto);
}

// Acha o jid de WhatsApp de um telefone brasileiro. Celulares antigos às vezes estão
// cadastrados com 8 dígitos (sem o 9 extra): testa com e sem o 9.
// exigir: em vez de arriscar um palpite, avisa que o número não tem WhatsApp (ou que não deu para conferir).
async function resolverNumero(fone, { exigir = false } = {}) {
  if (!sock || !estado.conectado) throw new Error('WhatsApp não está conectado.');
  let d = String(fone || '').replace(/\D/g, '');
  if (d.length <= 11) d = '55' + d;
  const ddd = d.slice(2, 4), resto = d.slice(4);
  const cands = [d];
  if (resto.length === 8) cands.push('55' + ddd + '9' + resto);
  else if (resto.length === 9 && resto[0] === '9') cands.push('55' + ddd + resto.slice(1));
  let falhou = false;
  for (const c of cands) {
    try { const r = await sock.onWhatsApp(c); const x = (r || []).find(i => i && i.exists); if (x && x.jid) return x.jid; } catch (e) { falhou = true; }
  }
  if (exigir) throw new Error(falhou ? 'Não consegui conferir o número no WhatsApp. Tente de novo em instantes.' : 'Este número não tem WhatsApp.');
  return cands[cands.length > 1 && resto.length === 8 ? 1 : 0] + '@s.whatsapp.net';
}

function getEstado() { return { conectado: estado.conectado, qr: estado.qr, numero: estado.numero, sincronizando: estado.sincronizando, syncProgress: estado.syncProgress }; }

function initWA(h) {
  handlers = { ...handlers, ...h };
  carregarContatosSalvos();
  iniciarWatchdogSaude();
  conectar().catch((e) => console.error('[wa] erro ao conectar:', e.message));
}

module.exports = { registrarEvento, getDiagnostico, recuperarMensagens, assinarPresenca, apagarParaTodos, apagarParaMim, editarTexto, initWA, sendText, sendMedia, forward, avatarUrl, getEstado, getSaude, logout, listarGrupos, enviarParaGrupo, resolverNumero };
