// ============================================================
// ARIA — cópia local dos dados do Gestão (JSONs do OneDrive).
// Uma única consulta à pasta diz o que mudou; só o que mudou é baixado de novo.
// A senha GOV é retirada antes de gravar: nem o Python nem o Claude chegam a vê-la.
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');

const PRINCIPAIS = ['clientes', 'processos', 'documentos', 'armas', 'orcamentos', 'demandas'];
const EXTRAS = ['movimentacoes', 'acessos_portal', 'config_extras', 'extras_avulsos', 'extras_pagos_mes',
  'extras_ajustes', 'valores_padrao', 'taxas_padrao', 'tipos_processo_config', 'clubes', 'checklists_config'];
const TODOS = [...PRINCIPAIS, ...EXTRAS];
const INTERVALO = 15000; // não pergunta ao OneDrive mais que uma vez a cada 15 segundos

const SECRETOS = /senha/i;
function semSegredos(v) {
  if (Array.isArray(v)) return v.map(semSegredos);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!SECRETOS.test(k)) o[k] = semSegredos(x);
    return o;
  }
  return v;
}

function criarDados({ graph, pasta, agora = Date.now }) {
  const PASTA = pasta || process.env.ARIA_DADOS || path.join(os.tmpdir(), 'aria-dados');
  fs.mkdirSync(PASTA, { recursive: true, mode: 0o700 });
  const versoes = {};     // nome -> eTag já baixado
  const memoria = {};     // nome -> conteúdo
  let ultima = 0, emCurso = null;

  async function baixar(nome, etag) {
    const conteudo = semSegredos(await graph.lerDadosInterno(nome));
    const destino = path.join(PASTA, `${nome}.json`);
    if (conteudo == null) { fs.rmSync(destino, { force: true }); }
    else {
      const tmp = `${destino}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(conteudo), { mode: 0o600 });
      fs.renameSync(tmp, destino); // troca de uma vez: o Python nunca lê um arquivo pela metade
    }
    memoria[nome] = conteudo;
    versoes[nome] = etag;
  }

  async function sincronizar() {
    const lista = await graph.listarDadosInterno(); // Map nome -> eTag
    const mudou = TODOS.filter((n) => (lista.get(n) ?? null) !== versoes[n]);
    const fila = mudou.slice();
    const erros = [];
    const operario = async () => {
      while (fila.length) {
        const n = fila.shift();
        if (!lista.has(n)) { memoria[n] = null; versoes[n] = null; fs.rmSync(path.join(PASTA, `${n}.json`), { force: true }); continue; }
        try { await baixar(n, lista.get(n)); } catch (e) { erros.push(`${n}: ${e.message}`); }
      }
    };
    await Promise.all([operario(), operario(), operario()]);
    // Falha num arquivo que já temos: segue com a cópia anterior. Falha num que nunca veio: avisa.
    const faltando = PRINCIPAIS.filter((n) => versoes[n] === undefined);
    if (faltando.length) throw new Error(`Não consegui ler: ${faltando.join(', ')}`);
    if (erros.length) console.warn('[aria] dados não atualizados:', erros.join(' | '));
    ultima = agora();
    return mudou;
  }

  // Deixa a cópia em dia. Chamadas ao mesmo tempo esperam a mesma atualização.
  function atualizar() {
    if (emCurso) return emCurso;
    if (ultima && agora() - ultima < INTERVALO) return Promise.resolve([]);
    emCurso = sincronizar()
      .catch((e) => {
        if (!ultima) throw e;             // nunca carregou: não tem o que responder
        console.warn('[aria] usando a cópia anterior dos dados:', e.message);
        return [];
      })
      .finally(() => { emCurso = null; });
    return emCurso;
  }

  const lista = (nome) => (Array.isArray(memoria[nome]) ? memoria[nome] : []);
  // Depois de uma gravação da própria Aria: a próxima consulta busca tudo de novo.
  const esquecer = () => { if (ultima) ultima = 1; };
  return { atualizar, esquecer, lista, valor: (n) => memoria[n], versao: (n) => versoes[n], PASTA, idade: () => (ultima ? agora() - ultima : null) };
}

module.exports = { criarDados, semSegredos, TODOS };
