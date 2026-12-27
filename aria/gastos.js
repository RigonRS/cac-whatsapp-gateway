// ============================================================
// ARIA — controle do gasto com o Claude.
// Antes de cada chamada o pior custo possível é RESERVADO. Se a soma do mês passar do
// limite, a chamada nem acontece. Depois da resposta, a reserva vira o custo verdadeiro.
// ============================================================
const { mesAtual } = require('./banco');

// Preço em dólar por milhão de tokens. "acima" vale quando o pedido passa de 100 mil tokens.
// Conferido em 26/12/2026 (platform.claude.com → Pricing). Mudou o preço? Mude aqui.
const PRECOS = {
  'claude-haiku-5-5': {
    entrada: 0.10, saida: 0.50, gravaCache: 0.125, leCache: 0.01,
    corte: 100000, acima: { entrada: 0.50, saida: 2.50, gravaCache: 0.625, leCache: 0.05 },
  },
  'claude-sonnet-5-6': { entrada: 2, saida: 10, gravaCache: 2.5, leCache: 0.10 },
};

class LimiteAtingido extends Error {
  constructor(msg) { super(msg); this.name = 'LimiteAtingido'; }
}

const num = (v, padrao) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : padrao; };

function criarGastos({ db, agora = Date.now, limite, cambio } = {}) {
  const LIMITE = num(limite ?? process.env.ARIA_LIMITE_MES, 10);
  // Reais por dólar, já com folga para o imposto do cartão. Ajuste no .env quando o dólar mudar muito.
  const CAMBIO = num(cambio ?? process.env.ARIA_CAMBIO, 6.2);

  const stSoma = db.prepare('SELECT COALESCE(SUM(brl), 0) AS t FROM gastos WHERE mes = ?');
  const stPedido = db.prepare('SELECT COALESCE(SUM(brl), 0) AS t FROM gastos WHERE pedido_id = ?');
  const stNova = db.prepare(`INSERT INTO gastos (pedido_id, mes, ts, modelo, situacao, usd, brl)
    VALUES (?, ?, ?, ?, 'reservado', ?, ?)`);
  const stPaga = db.prepare(`UPDATE gastos SET situacao = 'pago', usd = ?, brl = ?, uso = ? WHERE id = ?`);
  const stApaga = db.prepare('DELETE FROM gastos WHERE id = ?');

  function preco(modelo, tokensEntrada) {
    const p = PRECOS[modelo];
    if (!p) throw new Error(`Modelo sem preço cadastrado: ${modelo}`); // sem preço não há trava: não chama
    return p.corte && tokensEntrada > p.corte ? p.acima : p;
  }

  // Custo verdadeiro, pelos números que a API devolve.
  function custoUsd(modelo, uso) {
    const u = uso || {};
    const ent = u.input_tokens || 0, grava = u.cache_creation_input_tokens || 0, le = u.cache_read_input_tokens || 0;
    const p = preco(modelo, ent + grava + le);
    return (ent * p.entrada + grava * p.gravaCache + le * p.leCache + (u.output_tokens || 0) * p.saida) / 1e6;
  }

  // Pior caso: nada no cache, resposta no tamanho máximo e 1 token a cada 2 letras.
  function piorCasoUsd(modelo, letras, maxTokens, tokensImagens = 0) {
    const ent = Math.ceil(letras / 2) + tokensImagens;
    const p = preco(modelo, ent);
    return (ent * Math.max(p.entrada, p.gravaCache) + maxTokens * p.saida) / 1e6;
  }

  const doMes = () => stSoma.get(mesAtual(agora())).t;

  const reservar = db.transaction((pedidoId, modelo, letras, maxTokens, tokensImagens) => {
    if (!pedidoId) throw new Error('Chamada ao Claude sem pedido de usuário.');
    const usd = piorCasoUsd(modelo, letras, maxTokens, tokensImagens);
    const brl = usd * CAMBIO;
    if (doMes() + brl > LIMITE) throw new LimiteAtingido('Limite de gasto do mês atingido.');
    return stNova.run(pedidoId, mesAtual(agora()), agora(), modelo, usd, brl).lastInsertRowid;
  });

  function confirmar(reservaId, modelo, uso) {
    const usd = custoUsd(modelo, uso);
    stPaga.run(usd, usd * CAMBIO, JSON.stringify(uso || {}), reservaId);
    return usd * CAMBIO;
  }
  // Só quando a chamada foi recusada antes de começar (não houve cobrança).
  function devolver(reservaId) { stApaga.run(reservaId); }

  function resumo(pedidoId) {
    const mes = doMes();
    return {
      pedido: pedidoId ? stPedido.get(pedidoId).t : 0,
      mes, limite: LIMITE,
      aviso: mes >= LIMITE ? 'limite' : (mes >= LIMITE * 0.7 ? '70' : null),
    };
  }
  return { reservar, confirmar, devolver, resumo, custoUsd, piorCasoUsd, LIMITE, CAMBIO };
}

module.exports = { criarGastos, LimiteAtingido, PRECOS };
