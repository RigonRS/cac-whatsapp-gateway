// ============================================================
// ARIA / EMISSÃO — dados do procurador, usados só na Procuração.
// Nada do procurador fica neste código. O parágrafo vem do Gestão publicado; a cópia do documento
// vem da pasta de dados do OneDrive (Gestão → Configurações → Documento do procurador), nunca do site.
// Uma cópia de cada fica em data/, para quando um dos dois não responder.
// ============================================================
const fs = require('fs');
const path = require('path');

function criarProcurador({ graph, dataDir = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), site = process.env.GESTAO_URL || String(process.env.FRONT_ORIGIN || '').split(',')[0].trim() || 'https://gestao.prbelico.com.br', baixar = fetch, agora = Date.now } = {}) {
  const pasta = path.join(dataDir, 'aria-emissao'), arqTexto = path.join(pasta, 'outorgado.txt'), arqPdf = path.join(pasta, 'procurador.pdf');
  const pegar = async (nome) => { const r = await baixar(`${site.replace(/\/+$/, '')}/${nome}`, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const novo = (a) => { try { return agora() - fs.statSync(a).mtimeMs < 86400000; } catch (e) { return false; } };
  const gravar = (a, c) => { fs.mkdirSync(pasta, { recursive: true, mode: 0o700 }); fs.writeFileSync(a + '.tmp', c, { mode: 0o600 }); fs.renameSync(a + '.tmp', a); };
  async function texto() {
    if (!novo(arqTexto)) {
      try {
        const m = (await pegar('app.js')).toString('utf8').match(/<p>(<strong>Outorgado:<\/strong>[^`$]{40,900}?)<\/p>/);
        if (!m) throw new Error('o Gestão mudou o modelo da procuração');
        gravar(arqTexto, m[1].replace(/<(\/?)strong>/g, '<$1b>').replace(/\s+/g, ' ').trim());
      } catch (e) { console.warn('[aria] texto da procuração:', e.message); if (!fs.existsSync(arqTexto)) throw new Error('Não consegui buscar o modelo da procuração no Gestão. Tente de novo em instantes.'); }
    }
    return fs.readFileSync(arqTexto, 'utf8');
  }
  async function documento() {
    let d;
    try { d = await graph.lerDadosInterno('procurador_doc'); }
    catch (e) { console.warn('[aria] documento do procurador:', e.message); if (fs.existsSync(arqPdf)) return arqPdf; throw new Error('Não consegui buscar o documento do procurador. Tente de novo em instantes.'); }
    const pdf = Buffer.from(String((d && d.conteudo) || ''), 'base64');
    if (pdf.subarray(0, 4).toString() !== '%PDF') throw new Error('Falta guardar o documento do procurador. No Gestão, abra Configurações, Documento do procurador, e escolha o arquivo.');
    gravar(arqPdf, pdf);
    return arqPdf;
  }
  async function dados() { const [outorgado, pdf] = await Promise.all([texto(), documento()]); return { outorgado, pdf }; }
  return { dados };
}
module.exports = { criarProcurador };
