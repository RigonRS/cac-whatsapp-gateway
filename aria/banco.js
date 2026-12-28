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
    CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT);
    -- Documentos: o que já foi lido (pelo conteúdo do arquivo, para não ler nem pagar duas vezes).
    CREATE TABLE IF NOT EXISTS leituras (
      hash TEXT PRIMARY KEY,
      versao TEXT,
      leitura TEXT,                      -- resultado do script
      visao TEXT,                        -- resultado do Claude, quando precisou
      ts INTEGER NOT NULL
    );
    -- Arquivos de "Recebidos Whatsapp" já lidos e renomeados pelo script. nome_original permite voltar atrás.
    CREATE TABLE IF NOT EXISTS arrumados (
      item_id TEXT PRIMARY KEY,
      ctag TEXT, hash TEXT, versao TEXT,
      cliente_id TEXT,
      nome_original TEXT, nome TEXT,
      ts INTEGER NOT NULL
    );
    -- Andamento da arrumação, uma linha por pasta de cliente (só contagem).
    CREATE TABLE IF NOT EXISTS recebidos_pastas (
      pasta_id TEXT PRIMARY KEY,
      total INTEGER NOT NULL, falta INTEGER NOT NULL, erros INTEGER NOT NULL DEFAULT 0
    );
    -- Um registro por arquivo recebido do cliente.
    CREATE TABLE IF NOT EXISTS docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id TEXT NOT NULL UNIQUE,      -- arquivo original, em "Recebidos Whatsapp"
      cliente_id TEXT NOT NULL,
      nome TEXT, hash TEXT, tipo TEXT,
      situacao TEXT NOT NULL,            -- organizado | duvida | sem_uso | ignorado | repetido | desfeito
      motivo TEXT,
      acao_id INTEGER,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_docs_cliente ON docs(cliente_id, situacao);
    -- Cada organização feita, com tudo o que é preciso para desfazer.
    CREATE TABLE IF NOT EXISTS acoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT, cliente_id TEXT, cliente_nome TEXT,
      situacao TEXT NOT NULL,            -- fazendo | feito | desfeito
      passos TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    -- Comprovantes de clientes que caíram numa conta do escritório, reconhecidos pelo script.
    CREATE TABLE IF NOT EXISTS pagamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL UNIQUE,         -- o mesmo arquivo enviado duas vezes conta uma vez só
      item_id TEXT, arquivo TEXT,
      cliente_id TEXT, pasta TEXT,
      valor REAL NOT NULL, data TEXT, data_certa INTEGER,
      banco TEXT, conta TEXT, pagador TEXT, transacao TEXT, agendado INTEGER DEFAULT 0,
      situacao TEXT NOT NULL,            -- novo | registrado | ja_estava | ignorado
      avisar INTEGER DEFAULT 0,          -- 1 = acabou de chegar e ainda não foi para o sino
      mostrado TEXT,                     -- pedido em que apareceu: só registra num pedido seguinte
      feito TEXT,                        -- o que foi gravado e como estava antes, para desfazer
      quem TEXT, ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pagamentos ON pagamentos(situacao, cliente_id);
    -- Onde cada documento entrou. marcado = 0 em demanda/orçamento espera o processo ser aberto.
    CREATE TABLE IF NOT EXISTS entregas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER, acao_id INTEGER, cliente_id TEXT,
      nivel TEXT, alvo_id TEXT, tipo_processo TEXT,
      item TEXT, tipo_doc TEXT,
      pasta_id TEXT, arquivo_id TEXT,
      marcado INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_entregas_alvo ON entregas(nivel, alvo_id);
  `);
  return db;
}

// Mês atual no horário de Brasília (AAAA-MM).
function mesAtual(agora = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' })
    .format(new Date(agora)).slice(0, 7);
}

module.exports = { abrirBanco, mesAtual };
