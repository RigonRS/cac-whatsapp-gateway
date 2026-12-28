// ============================================================
// ROTAS INTERNAS — pedidos da Aria (outro contêiner do mesmo servidor).
// Só aceitam de dentro (o Caddy acrescenta X-Forwarded-For no que vem da internet) e com a
// assinatura do segredo local (ver midia.js).
// ============================================================
function criarEnvioDocumento({ wa, db, midia, emitirMensagem }) {
  // 409/503 = com certeza NÃO saiu. 500 = pode ter saído: a Aria pede para conferir na conversa.
  return async (req, res) => {
    const b = req.body || {};
    if (req.headers['x-forwarded-for'] || !midia.conferirDocumento(b, req.headers['x-assinatura'])) return res.status(404).end();
    const pdf = Buffer.from(b.base64, 'base64');
    if (!/^55\d{10,11}$/.test(b.fone) || pdf.subarray(0, 4).toString() !== '%PDF') return res.status(409).json({ error: 'Número ou documento inválido.' });
    let jid;
    try { jid = await wa.resolverNumero(b.fone, { exigir: true }); } catch (e) { return res.status(/não está conectado|conferir/.test(e.message) ? 503 : 409).json({ error: e.message }); }
    try {
      const enviado = await wa.sendMedia(jid, b.nome, 'application/pdf', pdf);
      enviado.author = b.autor;
      if (!enviado.phone) enviado.phone = db.getChatPhone(jid) || b.fone;
      db.registrarMensagem({ ...enviado, nomeContato: null });
      emitirMensagem(enviado);
      res.json({ ok: true });
    } catch (e) { console.error('[interno] envio de documento:', e.message); res.status(500).json({ error: e.message }); }
  };
}
module.exports = { criarEnvioDocumento };
