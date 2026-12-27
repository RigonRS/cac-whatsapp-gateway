// ============================================================
// ARIA — aviso no grupo de informativos quando uma organização termina com a página fechada.
// Quem envia é o gateway (contêiner do WhatsApp), pela rota interna /interno/aviso, assinada com o
// segredo que os dois já dividem em data/midia-secret. O grupo é sempre o dos relatórios automáticos:
// daqui não dá para escolher outro destino.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const assinar = (segredo, c) => crypto.createHmac('sha256', segredo).update(JSON.stringify(['aviso', c.ts, c.texto])).digest('hex');

function criarAvisos({ dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data'), url = process.env.GATEWAY_INTERNO || 'http://gateway:3000', agora = Date.now } = {}) {
  async function mandar(usuario, texto) {
    const corpo = { ts: agora(), texto: `*Aria* (pedido de ${usuario})\n${String(texto).slice(0, 1400)}` };
    const r = await fetch(`${url}/interno/aviso`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assinatura': assinar(fs.readFileSync(path.join(dataDir, 'midia-secret'), 'utf8').trim(), corpo) }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  }
  return { mandar };
}
module.exports = { criarAvisos, assinar };
