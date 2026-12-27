// ============================================================
// ARIA / DOCUMENTOS — gravação segura nos dados do Gestão.
// Lê a versão, muda só o que precisa e grava dizendo "só aceite se ninguém mexeu".
// Se alguém gravou no meio, lê de novo, reaplica a mudança e tenta outra vez.
// ============================================================
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

function criarGravador({ db, graph, aoGravar = () => {}, pausa = 400 }) {
  const ler = (k) => (db.prepare('SELECT valor FROM config WHERE chave = ?').get(k) || {}).valor;
  const guardar = (k, v) => db.prepare('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').run(k, v);

  // Uma vez só, num arquivo de teste: descobre qual tipo de gravação respeita a conferência.
  let testando = null;
  async function descobrirModo() {
    const salvo = ler('gravacao_modo'); if (salvo) return salvo;
    testando = testando || (async () => {
      const T = 'teste_aria'; let achado = 'nenhum', passageiro = false;
      try {
        for (const modo of ['direto', 'sessao']) {
          try {
            const v1 = await graph.gravarSeIgual(T, { n: 1 }, null, 'direto');
            const v2 = await graph.gravarSeIgual(T, { n: 2 }, null, 'direto');
            const velha = await graph.gravarSeIgual(T, { n: 3 }, v1, modo);       // tem de ser recusada
            const { versao, dados } = await graph.lerComVersao(T);
            if (velha !== null || dados.n !== 2 || !v2) continue;
            if (await graph.gravarSeIgual(T, { n: 4 }, versao, modo)) { achado = modo; break; } // tem de ser aceita
          } catch (e) { if (!e.status || e.status === 429 || e.status >= 500) passageiro = true; console.warn(`[aria] teste de gravação (${modo}):`, e.message); }
        }
      } finally { await graph.apagarTesteDados(T).catch(() => {}); }
      if (achado !== 'nenhum' || !passageiro) guardar('gravacao_modo', achado); // internet falhou no teste: tenta de novo na próxima
      return achado;
    })().finally(() => { testando = null; });
    return testando;
  }

  // mudar(lista) altera a lista e devolve o resultado; undefined = nada a gravar.
  // mais = quantos registros a mudança pode incluir (ou retirar, se negativo). Sem isso, a quantidade tem de ficar igual.
  let fila = Promise.resolve();
  function alterar(nome, mudar, op) {
    const p = fila.then(() => fazer(nome, mudar, op)); fila = p.catch(() => {}); return p;
  }
  async function fazer(nome, mudar, { mais = 0 } = {}) {
    const modo = await descobrirModo();
    for (let tent = 1; tent <= 6; tent++) {
      const { versao, dados } = await graph.lerComVersao(nome);
      if (!Array.isArray(dados) || !dados.length) throw new Error(`O arquivo de ${nome} veio vazio ou incompleto. Não gravei nada.`);
      const antes = dados.length;
      const r = mudar(dados);
      if (r === undefined) return undefined;
      if (dados.length < antes + Math.min(0, mais) || dados.length > antes + Math.max(0, mais)) throw new Error('A mudança alteraria a quantidade de registros. Não gravei nada.');
      const nova = await graph.gravarSeIgual(nome, dados, modo === 'nenhum' ? null : versao, modo === 'sessao' ? 'sessao' : 'direto');
      if (nova) { aoGravar(nome); return r; }
      await espera(pausa * tent + Math.random() * pausa);
    }
    throw new Error('Outras pessoas estavam salvando ao mesmo tempo e não consegui gravar. Tente de novo em um minuto.');
  }
  return { alterar, descobrirModo, ler, guardar };
}
module.exports = { criarGravador };
