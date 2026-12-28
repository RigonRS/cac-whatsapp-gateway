// ============================================================
// LINKS DE ARQUIVOS DO WHATSAPP — antes, qualquer pessoa com o endereço abria a foto
// ou o documento. Agora o link leva uma assinatura com prazo: só o servidor consegue
// gerá-la, e ele só entrega links assinados para quem está logado.
// No banco continua gravado o endereço simples ("/media/arquivo"); a assinatura é
// colocada na hora de responder.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DIA_S = 24 * 60 * 60;

function criarMidia({ dataDir, agora = () => Date.now() }) {
  // O segredo fica gravado em data/ para os links continuarem valendo depois de reiniciar.
  const arq = path.join(dataDir, 'midia-secret');
  let segredo = '';
  try { segredo = fs.readFileSync(arq, 'utf8').trim(); } catch (e) {}
  if (segredo.length < 32) {
    segredo = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(arq, segredo, { mode: 0o600 });
  }

  const hmac = (nome, exp) => crypto.createHmac('sha256', segredo).update(`${nome}|${exp}`).digest('base64url').slice(0, 32);

  // Vale de 1 a 2 dias. O prazo é "arredondado" para o dia: o link do mesmo arquivo fica
  // igual o dia todo e o navegador aproveita a cópia que já baixou.
  function assinarUrl(url) {
    if (typeof url !== 'string' || !url.startsWith('/media/')) return url;
    const nome = url.slice('/media/'.length).split('?')[0];
    const exp = (Math.floor(agora() / 1000 / DIA_S) + 2) * DIA_S;
    let real = nome;   // a assinatura é do nome verdadeiro; no link ele pode vir com %20 etc.
    try { real = decodeURIComponent(nome); } catch (e) {}
    return `/media/${nome}?e=${exp}&s=${hmac(real, exp)}`;
  }

  // Cópia da mensagem com o link assinado (aceita o formato do banco e o do tempo real).
  function assinarMensagem(m) {
    if (!m || (!m.media_url && !m.mediaUrl)) return m;
    const c = { ...m };
    if (c.media_url) c.media_url = assinarUrl(c.media_url);
    if (c.mediaUrl) c.mediaUrl = assinarUrl(c.mediaUrl);
    return c;
  }

  function conferir(req, res, next) {
    let nome = '';
    try { nome = decodeURIComponent(req.path.replace(/^\/+/, '')); } catch (e) {}
    const exp = Number(req.query.e) || 0;
    const recebido = Buffer.from(String(req.query.s || ''));
    const esperado = Buffer.from(hmac(nome, exp));
    const ok = nome && exp * 1000 > agora() && recebido.length === esperado.length && crypto.timingSafeEqual(recebido, esperado);
    if (!ok) return res.status(403).type('text/plain; charset=utf-8').send('Este link venceu ou não é válido. Abra o arquivo pela página do WhatsApp no Gestão.');
    res.set('Cache-Control', 'private, max-age=86400');
    next();
  }

  // Pedido vindo da Aria (outro contêiner, mesmo segredo): vale por 1 minuto. Ver aria/avisos.js.
  function conferirInterno(corpo, assinatura) {
    if (!corpo || typeof corpo.texto !== 'string' || Math.abs(agora() - Number(corpo.ts)) > 60000) return false;
    const esperado = Buffer.from(crypto.createHmac('sha256', segredo).update(JSON.stringify(['aviso', corpo.ts, corpo.texto])).digest('hex')), veio = Buffer.from(String(assinatura || ''));
    return veio.length === esperado.length && crypto.timingSafeEqual(veio, esperado);
  }

  // Documento emitido pela Aria: a assinatura cobre número, nome, autor e o conteúdo do arquivo.
  function conferirDocumento(c, assinatura) {
    if (!c || ['fone', 'nome', 'autor', 'base64'].some((k) => typeof c[k] !== 'string' || !c[k]) || Math.abs(agora() - Number(c.ts)) > 60000) return false;
    const resumo = crypto.createHash('sha256').update(c.base64).digest('hex');
    const esperado = Buffer.from(crypto.createHmac('sha256', segredo).update(JSON.stringify(['documento', c.ts, c.fone, c.nome, c.autor, resumo])).digest('hex')), veio = Buffer.from(String(assinatura || ''));
    return veio.length === esperado.length && crypto.timingSafeEqual(veio, esperado);
  }

  return { assinarUrl, assinarMensagem, conferir, conferirInterno, conferirDocumento };
}

module.exports = { criarMidia };
