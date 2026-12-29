// ============================================================
// ARIA / EMISSÃO — dados do procurador, usados só na Procuração.
// Nada do procurador fica neste código nem no site: o parágrafo (com RG e CPF) e a cópia do documento
// vêm da pasta de dados do OneDrive (Gestão → Configurações → Documento do procurador).
// Uma cópia fica em data/, para quando o OneDrive não responder.
// ============================================================
const fs = require('fs');
const path = require('path');

function criarProcurador({ graph, dataDir = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data') }) {
  const pasta = path.join(dataDir, 'aria-emissao'), arqTexto = path.join(pasta, 'outorgado.txt'), arqPdf = path.join(pasta, 'procurador.pdf');
  const gravar = (a, c) => { fs.mkdirSync(pasta, { recursive: true, mode: 0o700 }); fs.writeFileSync(a + '.tmp', c, { mode: 0o600 }); fs.renameSync(a + '.tmp', a); };
  async function dados() {
    let d;
    try { d = await graph.lerDadosInterno('procurador_doc'); }
    catch (e) {
      console.warn('[aria] dados do procurador:', e.message);
      if (!fs.existsSync(arqTexto) || !fs.existsSync(arqPdf)) throw new Error('Não consegui buscar os dados do procurador. Tente de novo em instantes.');
      return { outorgado: fs.readFileSync(arqTexto, 'utf8'), pdf: arqPdf };
    }
    const pdf = Buffer.from(String((d && d.conteudo) || ''), 'base64'), texto = String((d && d.outorgado) || '');
    const falta = [...(pdf.subarray(0, 4).toString() === '%PDF' ? [] : ['o documento']), ...(texto ? [] : ['o RG e o CPF'])];
    if (falta.length) throw new Error(`Falta guardar ${falta.join(' e ')} do procurador. No Gestão, abra Configurações, Documento do procurador.`);
    gravar(arqTexto, texto.replace(/<(\/?)strong>/g, '<$1b>').replace(/\s+/g, ' ').trim()); gravar(arqPdf, pdf);
    return { outorgado: fs.readFileSync(arqTexto, 'utf8'), pdf: arqPdf };
  }
  return { dados };
}
module.exports = { criarProcurador };
