// OneDrive de mentira, na memória: pastas, arquivos e os JSONs do Gestão com versão (eTag).
function falsoOneDrive(dados) {
  let n = 0; const itens = new Map(), json = new Map(); const g = { itens, json, conflitos: 0, antesDeGravar: null, respeitaVersao: true };
  const novo = (pai, name, x) => { const i = { id: 'i' + (++n), name, eTag: 'e' + n, cTag: 'c' + n, webUrl: 'https://sp/' + n, createdDateTime: new Date().toISOString(), lastModifiedDateTime: new Date().toISOString(), parentReference: { id: pai }, ...x }; itens.set(i.id, i); return i; };
  const raiz = novo(null, 'CRS', { folder: {} });
  for (const [k, v] of Object.entries(dados)) json.set(k, { v: 1, s: JSON.stringify(v) });
  const filhos = (id) => [...itens.values()].filter((i) => i.parentReference.id === id);
  const jaTem = (pai, nome) => filhos(pai).find((i) => i.name.toLowerCase() === nome.toLowerCase());
  Object.assign(g, {
    raiz, filhos, novo,
    pasta(...cam) { let p = raiz; for (const c of cam) p = jaTem(p.id, c) || novo(p.id, c, { folder: {} }); return p; },
    receber(cliente, nome, conteudo, dias = 0) { const quando = new Date(Date.now() - dias * 86400000).toISOString(); return novo(g.pasta(cliente, 'Recebidos Whatsapp').id, nome, { file: {}, size: conteudo.length, buf: Buffer.from(conteudo), createdDateTime: quando, lastModifiedDateTime: quando }); },
    arvore(id = raiz.id, pre = '') { return filhos(id).flatMap((i) => [pre + i.name, ...g.arvore(i.id, pre + i.name + '/')]).sort(); },
    ler: (nome) => JSON.parse(json.get(nome).s),
    salvar(nome, v) { json.set(nome, { v: json.get(nome).v + 1, s: JSON.stringify(v) }); },
    // ---- o que a Aria usa ----
    pastaMaeCliente: async (t) => filhos(raiz.id).find((i) => i.name === t) || null,
    listarPastasClientes: async () => filhos(raiz.id), listarFilhos: async (id) => filhos(id), itemPorId: async (id) => itens.get(id) || null,
    criarPastaEm: async (pai, nome) => jaTem(pai, nome) || { ...novo(pai, nome, { folder: {} }), criada: true },
    enviarParaPasta: async (pai, nome, b) => { if (g.falhaEnvio) throw new Error('fora do ar'); return jaTem(pai, nome) ? null : novo(pai, nome, { file: {}, size: b.length, buf: b }); },
    baixarArquivo: async (id) => itens.get(id).buf, mandarParaLixeira: async (id) => { itens.delete(id); },
    renomearArquivo: async (id, nome) => { const i = itens.get(id), x = jaTem(i.parentReference.id, nome); if (x && x.id !== id) throw new Error('já existe outro arquivo com esse nome na pasta'); i.name = nome; return i; },
    listarDadosInterno: async () => new Map([...json].map(([k, x]) => [k, String(x.v)])), lerDadosInterno: async (k) => JSON.parse(json.get(k).s),
    lerComVersao: async (k) => { const x = json.get(k); return x ? { versao: String(x.v), dados: JSON.parse(x.s) } : { versao: null, dados: null }; },
    gravarSeIgual: async (k, v, versao) => {
      if (g.antesDeGravar && k === 'processos') { const f = g.antesDeGravar; g.antesDeGravar = null; f(); }
      if (g.falhaGravacao && k === 'processos') throw new Error('OneDrive fora do ar');
      const x = json.get(k) || { v: 0 };
      if (versao && g.respeitaVersao && versao !== String(x.v)) { g.conflitos++; return null; }
      json.set(k, { v: x.v + 1, s: JSON.stringify(v) }); return String(x.v + 1);
    },
    apagarTesteDados: async (k) => { json.delete(k); },
  });
  return g;
}
module.exports = { falsoOneDrive };
