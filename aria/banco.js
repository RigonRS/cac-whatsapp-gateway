// ============================================================
// ARIA — banco próprio (data/aria.db), separado do banco do WhatsApp.
// ============================================================
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

function abrirBanco(caminho) {
  const arq = caminho || process.env.ARIA_DB || path.join(__dirname, '..', 'data', 'aria.db');
  if (arq !== ':memory:') fs.mkdirSync(path.dirname(arq), { recursive: true });
  const db = new Database(arq);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 4000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT NOT NULL,
      criada INTEGER NOT NULL,
      ultima INTEGER NOT NULL,
      tokens INTEGER DEFAULT 0,          -- tamanho da última chamada (para trocar de conversa)
      encerrada INTEGER DEFAULT 0
    );
    -- Mensagens exatamente como foram para o Claude (a conversa só cresce, nunca é editada).
    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversa_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_conversa ON mensagens(conversa_id, id);
    -- Um registro por pedido feito pelo Matheus ou pela Simone. Sem ele o cérebro não roda.
    CREATE TABLE IF NOT EXISTS pedidos (
      id TEXT PRIMARY KEY,
      usuario TEXT NOT NULL,
      conversa_id INTEGER,
      texto TEXT,
      resposta TEXT,
      situacao TEXT NOT NULL,            -- rodando | pronto | cancelado | erro
      ts INTEGER NOT NULL,
      fim INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_pedidos_usuario ON pedidos(usuario, ts);
    -- Uma linha por chamada ao Claude. "reservado" = pior custo possível, antes da resposta.
    CREATE TABLE IF NOT EXISTS gastos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pedido_id TEXT NOT NULL,
      mes TEXT NOT NULL,                 -- AAAA-MM no horário de Brasília
      ts INTEGER NOT NULL,
      modelo TEXT NOT NULL,
      situacao TEXT NOT NULL,            -- reservado | pago
      usd REAL NOT NULL,
      brl REAL NOT NULL,
      uso TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_gastos_mes ON gastos(mes);
    CREATE INDEX IF NOT EXISTS idx_gastos_pedido ON gastos(pedido_id);
    CREATE TABLE IF NOT EXISTS memoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id TEXT,                   -- vazio = regra geral
      cliente_nome TEXT,
      texto TEXT NOT NULL,
      autor TEXT,
      ts INTEGER NOT NULL
    );
    -- Jeitos de ouvir um nome que alguém já corrigiu.
    CREATE TABLE IF NOT EXISTS nomes_ouvidos (
      ouvido TEXT PRIMARY KEY,           -- som do que foi ouvido (chave fonética)
      texto TEXT,
      cliente_id TEXT NOT NULL,
      autor TEXT,
      ts INTEGER NOT NULL
    );
    -- Uso dos serviços de voz no mês (letras faladas e segundos ouvidos).
    CREATE TABLE IF NOT EXISTS uso_voz (
      mes TEXT NOT NULL,
      servico TEXT NOT NULL,
      quantidade REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (mes, servico)
    );
  `);
  return db;
}

// Mês atual no horário de Brasília (AAAA-MM).
function mesAtual(agora = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
    .format(new Date(agora)).slice(0, 7);
}

module.exports = { abrirBanco, mesAtual };
