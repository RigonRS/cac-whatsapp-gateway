// ============================================================
// ARIA — o que sai pelo WhatsApp: o aviso no grupo de informativos (organização que terminou com a
// página fechada) e o documento emitido, depois que o usuário confirmou o número.
// Quem envia é o gateway (contêiner do WhatsApp), pela rota interna /interno/aviso, assinada com o
// segredo que os dois já dividem em data/midia-secret. O grupo do aviso é sempre o dos relatórios automáticos:
// daqui não dá para escolher outro destino.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const assinar = (segredo, c) => crypto.createHmac('sha256', segredo).update(JSON.stringify(['aviso', c.ts, c.texto])).digest('hex');

const assinarDocumento = (segredo, c) => crypto.createHmac('sha256', segredo).update(JSON.stringify(['documento', c.ts, c.fone, c.nome, c.autor, crypto.createHash('sha256').update(c.base64).digest('hex')])).digest('hex');

function criarAvisos({ dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data'), url = process.env.GATEWAY_INTERNO || 'http://gateway:3000', agora = Date.now } = {}) {
  async function mandar(usuario, texto) {
    const corpo = { ts: agora(), texto: `*Aria* (pedido de ${usuario})\n${String(texto).slice(0, 1400)}` };
    const r = await fetch(`${url}/interno/aviso`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assinatura': assinar(fs.readFileSync(path.join(dataDir, 'midia-secret'), 'utf8').trim(), corpo) }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  }
  // Documento já confirmado pelo usuário. Erro com naoSaiu = com certeza não foi enviado; sem isso, ninguém sabe.
  async function mandarDocumento({ fone, nome, pdf, autor }) {
    const c = { ts: agora(), fone, nome, autor, base64: pdf.toString('base64') };
    let r;
    try {
      const segredo = fs.readFileSync(path.join(dataDir, 'midia-secret'), 'utf8').trim();
      r = await fetch(`${url}/interno/documento`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assinatura': assinarDocumento(segredo, c) }, body: JSON.stringify(c), signal: AbortSignal.timeout(90000) });
    } catch (e) {
      if (e.code === 'ENOENT' || (e.cause && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(e.cause.code))) throw Object.assign(new Error('a central do WhatsApp está fora do ar.'), { naoSaiu: true });
      throw e;
    }
    if (r.ok) return;
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { naoSaiu: [404, 409, 413, 503].includes(r.status) });
  }
  return { mandar, mandarDocumento };
}
module.exports = { criarAvisos, assinar, assinarDocumento };
