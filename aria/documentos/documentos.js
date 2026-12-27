// ============================================================
// ARIA / DOCUMENTOS — do "Recebidos Whatsapp" até a pasta do processo e o checklist.
//   conferir/organizar  vê a última remessa pelo nome que o script já pôs (arrumar.js) e guarda o que é certo
//                       o Claude só olha um documento quando o usuário manda (olhar)
//   decidir             o usuário resolve uma dúvida ("esse é do D066", "pode usar mesmo assim")
//   desfazer            volta a última organização
//   acompanhar          sem Claude: marca o checklist quando o processo é aberto depois
// O original nunca é movido nem apagado. Nada é substituído.
// ============================================================
const R = require('./regras');

const DIA = 86400000, REMESSA_DIAS = 2, DIAS_MAX = 30, MAX_POR_VEZ = 30, VISOES_JUNTAS = 3;
const PODE_SER_LONGO = new Set(['guia', 'requerimento', 'habitualidade', 'car', 'residencia', 'simaf']); // mais de 5 páginas é normal
// Documentos de uma arma, de uma taxa ou de um pedido só: nunca servem para dois processos ao mesmo tempo.
const DE_UM_PROCESSO = new Set(['craf', 'nota_fiscal', 'gru', 'gru_paga', 'requerimento', 'termo_transferencia', 'autorizacao_caca']);
const GRAU = /^(junior|jr|filho|neto|sobrinho|segundo)$/;

function criarDocumentos({ db, graph, dados, leitor, olhar, gravador, arrumador, agora = Date.now }) {
  const hoje = () => R.hojeISO(agora());
  const stDoc = db.prepare('SELECT * FROM docs WHERE item_id = ?');
  const stSalvaDoc = db.prepare(`INSERT INTO docs (item_id, cliente_id, nome, hash, tipo, situacao, motivo, acao_id, ts) VALUES (@item_id, @cliente_id, @nome, @hash, @tipo, @situacao, @motivo, @acao_id, @ts)
    ON CONFLICT(item_id) DO UPDATE SET cliente_id = excluded.cliente_id, nome = excluded.nome, hash = excluded.hash, tipo = excluded.tipo, situacao = excluded.situacao, motivo = excluded.motivo, acao_id = excluded.acao_id, ts = excluded.ts`);
  const salvarDoc = (d) => { const v = { hash: null, tipo: null, motivo: null, acao_id: null, ts: agora() }; for (const k in d) if (d[k] !== undefined) v[k] = d[k]; stSalvaDoc.run(v); return stDoc.get(d.item_id).id; };
  const stEntrega = db.prepare(`INSERT INTO entregas (doc_id, acao_id, cliente_id, nivel, alvo_id, tipo_processo, item, tipo_doc, pasta_id, arquivo_id, marcado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  // ---------- Pasta mãe ----------
  let nomes = { lista: null, ate: 0 };
  async function pastasClientes() {
    if (!nomes.lista || agora() > nomes.ate) nomes = { lista: await graph.listarPastasClientes(), ate: agora() + 10 * 60000 };
    return nomes.lista;
  }
  function parecida(a, b) {
    const x = R.partes(a), y = R.partes(b); if (x.length < 2 || y.length < 2) return false;
    const g = (l) => l.filter((p) => GRAU.test(p)).join(); if (g(x) !== g(y)) return false;
    const [m, M] = x.length <= y.length ? [x, y] : [y, x];
    return M.length - m.length <= 1 && R.nomeNoTexto(m.join(' '), M.join(' ')) === 1 && m[0].slice(0, 3) === M[0].slice(0, 3);
  }
  // { pasta, recebidos: [pastas onde procurar] } ou { pergunta }
  async function pastaMae(cliente, escolha) {
    const titulo = String(cliente.Title || '').trim(), k = `pasta_cliente_${cliente.id}`;
    const exata = await graph.pastaMaeCliente(titulo);
    const lista = await pastasClientes();
    const outros = new Set(dados.lista('clientes').filter((c) => String(c.id) !== String(cliente.id)).map((c) => R.chave(c.Title)));
    const proximas = lista.filter((p) => (!exata || p.id !== exata.id) && !outros.has(R.chave(p.name)) && parecida(p.name, titulo));
    if (escolha === 'criar') {
      if (exata) return { pasta: exata, de: [exata] };
      const raiz = lista[0] && lista[0].parentReference; if (!raiz) throw new Error('Não achei a pasta dos clientes.');
      const nova = await graph.criarPastaEm(raiz.id, R.limparNome(titulo)); nomes.ate = 0; gravador.guardar(k, nova.id);
      return { pasta: nova, de: [nova] };
    }
    const cand = [exata, ...proximas].filter(Boolean);
    // Só a pasta com o nome do cadastro e a escolhida: outra parecida pode ser de um homônimo.
    const fontes = (p) => (exata && exata.id !== p.id ? [exata, p] : [p]);
    if (escolha) {
      const e = cand.find((p) => R.chave(p.name) === R.chave(escolha));
      if (!e) return { pergunta: { motivo: `Não achei a pasta "${escolha}" entre as deste cliente.`, pastas: cand.map((p) => p.name) } };
      gravador.guardar(k, e.id); return { pasta: e, de: fontes(e) };
    }
    const salva = cand.find((p) => p.id === gravador.ler(k));
    if (salva) return { pasta: salva, de: fontes(salva) };
    if (exata && !proximas.length) return { pasta: exata, de: [exata] };
    if (cand.length) return { pergunta: { motivo: cand.length > 1 ? 'Existem pastas parecidas para este cliente.' : 'Não existe pasta com o nome exato do cadastro, só esta parecida.', pastas: cand.map((p) => p.name) } };
    return { pergunta: { motivo: 'Este cliente ainda não tem pasta.', pastas: [], pode_criar: true } };
  }

  // ---------- O que chegou ----------
  const recebidos = async (pastas) => { const out = []; for (const p of pastas) out.push(...await arrumador.arquivos(p.id)); return out; };

  // ---------- Julgamento de um documento ----------
  function precisaOlhar(l, cliente) {
    if (l.formato === 'word' || l.formato === 'outro') return false;
    if (!l.certo) return true;
    const t = R.TIPOS[l.tipo] || {};
    if (t.assina && !l.assinaturas.length) return true;
    if (R.validadeDe(l.tipo, l).falta) return true;
    return !t.terceiro && R.dono(cliente, l) === 'indefinido';
  }
  function julgar(cliente, doc, possiveis, over = {}) {
    // Arquivo que uma pessoa renomeou no nosso padrão: vale o nome.
    const pn = doc.pessoa && !over.tipo ? R.lerNome(doc.nome) : null;
    if (pn) over = { ...over, tipo: pn.tipo, ...(pn.validade && !over.validade ? { validade: pn.validade } : {}) };
    const l = doc.leitura, v = doc.visao, j = R.juntar(l, v, over);
    const t = R.TIPOS[j.tipo], problemas = [], avisos = [];
    if (l.formato === 'word') problemas.push('é um arquivo do Word: peça em PDF ou salve em PDF');
    else if (l.formato === 'outro') problemas.push('o formato do arquivo não abre aqui');
    if (v && v.tipo === 'nao_documento' && !over.tipo && !over.item) return { ...j, ignorar: true };
    if (t && t.desprezar) return { ...j, ignorar: true };
    if (!t && !v && !over.item && !problemas.length) return { ...j, naoIdentificado: true, comSenha: (l.avisos || []).some((x) => /password/i.test(x)), problemas: ['o script não reconheceu'], opcoes: [], avisos, alvos: [] };
    if (!problemas.length && (!t || j.tipo === 'outro') && !over.item) problemas.push(doc.motivo ? `não identifiquei: ${doc.motivo}` : 'não consegui identificar o que é');
    if (v && !v.legivel) problemas.push('está cortado ou difícil de ler');
    if (v && v.varios) problemas.push('tem documentos diferentes no mesmo arquivo');

    // De quem é
    const enderecoTerceiro = j.tipo === 'residencia' && (cliente.NaoTitularEndereco1 === 'sim' || cliente.NaoTitularEndereco2 === 'sim');
    if (t && !t.terceiro && j.tipo !== 'outro') {
      const d = pn ? (pn.outraPessoa ? 'nao' : 'sim') : R.dono(cliente, j);
      if (d === 'nao') (enderecoTerceiro ? avisos : problemas).push(`está no nome de ${j.nome || 'outra pessoa'}`);
      else if (d === 'indefinido') problemas.push('não achei o nome nem o CPF do cliente nele');
    }
    // Validade
    let val = { validade: null };
    if (t) {
      val = over.validade ? { validade: over.validade } : R.validadeDe(j.tipo, j);
      if (val.falta) problemas.push(`não achei ${val.falta}${j.talvez ? ` (talvez ${R.br(j.talvez)}: confirme)` : ''}`);
      if (val.validade && l.ocr && !v && !pn && !over.validade && !over.emissao) avisos.push('a data foi lida de uma foto: confira');
      if (l.paginas > 5 && !v && !pn && !PODE_SER_LONGO.has(j.tipo)) problemas.push(`tem ${l.paginas} páginas: pode ter documentos diferentes juntos`);
      if (val.validade && val.validade < hoje()) problemas.push(`venceu em ${R.br(val.validade)}`);
      else if (val.validade && val.validade <= R.somarDias(hoje(), 7)) avisos.push(`vence em ${R.br(val.validade)}`);
      if (R.dataOk(j.emissao) && j.emissao > R.somarDias(hoje(), 1)) problemas.push(`a data (${R.br(j.emissao)}) está no futuro`);
    }
    // Assinatura
    const dig = l.assinaturas || []; let assinatura = null;
    if (dig.length) assinatura = `digital de ${dig.map((a) => a.nome + (a.data ? ` em ${R.br(a.data)}` : '')).join(' e ')}`;
    else if (v && v.assinatura !== 'nenhuma') assinatura = v.assinatura === 'digital' ? 'digital, só a imagem dela (confira o arquivo original)' : 'à mão';
    if (!assinatura && pn && pn.assinado) assinatura = 'conferida por quem renomeou o arquivo';
    if (t && t.assina) {
      if (!assinatura) problemas.push(v ? 'está sem assinatura' : 'não tem assinatura digital: veja se foi assinado à mão');
      else if (dig.length && !dig.some((a) => a.cpf === R.digitos(cliente.CPF) || R.nomeNoTexto(cliente.Title, a.nome) >= 0.75)) problemas.push(`foi assinado por ${dig[0].nome || 'outra pessoa'}, não pelo cliente`);
    }

    // Para onde vai
    let alvos = [], tambem = [], nivel = null; const opcoes = [];
    const rotulo = (a, pos) => ({ destino: `${a.nivel}:${a.id}`, processo: a.numero ? `${a.tipo} (${a.numero})` : a.tipo, item: a.itens[pos].nome });
    if (over.destino || over.item) {
      const todos = [...possiveis.processo, ...possiveis.demanda, ...possiveis.orcamento];
      const dest = String(over.destino || ''), num = R.numeroD(dest);
      let c = !dest ? todos : todos.filter((a) => `${a.nivel}:${a.id}` === dest || (num && a.numero === num) || R.chave(a.tipo) === R.chave(dest));
      if (dest && !c.length) problemas.push(`não achei o destino "${dest}"`);
      for (const a of c) {
        const pos = over.item ? a.itens.map((i, n) => (R.chave(i.nome) === R.chave(over.item) || String(n + 1) === String(over.item) ? n : -1)).filter((n) => n >= 0)
          : R.itensDoTipo(j.tipo, a.itens.map((i) => i.nome), cliente, j.texto);
        if (pos.length === 1) alvos.push({ ...a, pos: pos[0] }); else pos.forEach((n) => opcoes.push(rotulo(a, n)));
      }
      const n0 = ['processo', 'demanda', 'orcamento'].find((n) => alvos.some((a) => a.nivel === n)); // mesma ordem de sempre
      if (!dest) alvos = alvos.filter((a) => a.nivel === n0);
      nivel = n0 || null;
      if (!alvos.length) problemas.push(opcoes.length ? 'serve para mais de um item' : 'esse item não existe no checklist do destino');
    } else if (t && j.tipo !== 'outro') {
      const d = R.acharDestinos(j.tipo, possiveis, cliente, j.texto);
      ({ alvos, nivel, tambem } = d);
      d.ambiguos.forEach(({ alvo, opcoes: o }) => o.forEach((n) => opcoes.push(rotulo(alvo, n))));
      if (opcoes.length) { problemas.push('serve para mais de um item'); }
      else if (alvos.length > 1 && DE_UM_PROCESSO.has(j.tipo) && new Set(alvos.map((a) => a.id)).size > 1) {
        alvos.forEach((a) => opcoes.push(rotulo(a, a.pos))); alvos = [];
        problemas.push('mais de um processo pede esse documento, e cada um tem o seu');
      } else if (!alvos.length) {
        // Nenhum checklist em aberto pede: não é problema, só informação.
        if (!d.jaMarcados.length) return { ...j, validade: val.validade, assinatura, problemas: [], avisos: problemas.filter((p) => !/confira|confirme|veja se/.test(p)), alvos: [], opcoes: [], nivel: null, tambem: [], semUso: true };
        d.jaMarcados.forEach((a) => opcoes.push(rotulo(a, a.pos)));
        problemas.push('esse item já está marcado no checklist');
      }
    }
    // CRAF e nota fiscal são de uma arma: confere o número de série e não dá baixa se o processo tem várias armas.
    if (['craf', 'nota_fiscal'].includes(j.tipo)) alvos = alvos.map((a) => {
      const p = a.nivel === 'processo' && dados.lista('processos').find((x) => String(x.id) === a.id); if (!p) return a;
      const e = R.lerJson(p.DadosEspecificosJSON, {}) || {}, ids = (Array.isArray(e.armaIds) && e.armaIds.length ? e.armaIds : [e.armaId]).filter(Boolean).map((x) => String(x).split('|')[0]);
      const so = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), txt = so(j.texto), series = dados.lista('armas').filter((x) => ids.includes(String(x.id))).map((x) => so(x.NumeroSerie)).filter((x) => x.length >= 4);
      if (series.length && series.length === ids.length && txt.length > 100 && !series.some((x) => txt.includes(x)) && !over.destino) problemas.push(`não achei nele o número de série da arma do processo de ${a.tipo}`);
      return ids.length > 1 ? { ...a, semMarcar: `O processo de ${a.tipo} tem ${ids.length} armas: guardei o documento, mas marque "${a.itens[a.pos].nome}" quando todos chegarem.` } : a;
    });
    return { ...j, validade: val.validade, assinatura, problemas, avisos, alvos, opcoes, nivel, tambem };
  }

  function possiveisDe(cliente) {
    return R.alvosPossiveis({ cliente, processos: dados.lista('processos'), demandas: dados.lista('demandas'), orcamentos: dados.lista('orcamentos'), checklists: R.checklistsAtuais(dados.valor('checklists_config')) });
  }

  // olhar = o usuário mandou o Claude ver (gasta crédito). Sem isso, só o script.
  async function carregar(cliente, itens, ctx, { olhar: pago = false, mudarNome = true } = {}) {
    const docs = []; let n = 0;
    for (const item of itens) {
      if (ctx.sinal && ctx.sinal.aborted) throw Object.assign(new Error('cancelado'), { name: 'AbortError' });
      ctx.avisar('andamento', { texto: `Vendo arquivo ${++n} de ${itens.length}` });
      const d = { item, nome: item.name };
      try { Object.assign(d, await arrumador.um(cliente, item, { mudarNome })); }
      catch (e) { console.warn('[aria] ler documento:', e.message); d.leitura = { formato: 'outro', assinaturas: [], cpfs: [] }; d.motivo = 'não consegui abrir o arquivo'; d.falhou = true; }
      docs.push(d);
    }
    if (!pago) return docs;
    const fila = docs.filter((d) => !d.falhou && !d.visao && !(R.TIPOS[d.leitura.tipo] || {}).info && !(R.TIPOS[d.leitura.tipo] || {}).desprezar && precisaOlhar(d.leitura, cliente)); const total = fila.length; let feitos = 0;
    const operario = async () => {
      while (fila.length) {
        const d = fila.shift();
        if (ctx.sinal && ctx.sinal.aborted) throw Object.assign(new Error('cancelado'), { name: 'AbortError' });
        ctx.avisar('andamento', { texto: `Olhando ${++feitos} de ${total}` });
        let imgs; try { imgs = await leitor.imagens(await conteudo(d)); } catch (e) { d.motivo = 'não consegui abrir as páginas'; continue; }
        const r = await olhar.olhar({ imagens: imgs, leitura: d.leitura, pedidoId: ctx.pedidoId, sinal: ctx.sinal });
        if (r.visao) { d.visao = r.visao; leitor.guardarVisao(d.hash, r.visao); } else d.motivo = r.motivo;
      }
    };
    await Promise.all(Array.from({ length: VISOES_JUNTAS }, operario));
    return docs;
  }
  const conteudo = async (d) => d.buffer || (d.buffer = await graph.baixarArquivo(d.item.id)); // só baixa quando precisa

  // ---------- Guardar nas pastas ----------
  const nomeTipo = (t) => (R.TIPOS[t] || R.TIPOS.outro).nome;
  async function executar(cliente, mae, prontos, ctx) {
    const acaoId = db.prepare(`INSERT INTO acoes (usuario, cliente_id, cliente_nome, situacao, passos, ts) VALUES (?, ?, ?, 'fazendo', '[]', ?)`).run(ctx.usuario, String(cliente.id), cliente.Title, agora()).lastInsertRowid;
    const passos = []; const gravaPassos = () => db.prepare('UPDATE acoes SET passos = ? WHERE id = ?').run(JSON.stringify(passos), acaoId);
    const filhos = await graph.listarFilhos(mae.id); const dentro = new Map(); const pastas = new Map(); const feitos = []; let n = 0;
    const tiposDo = (a) => (a.numero ? [...new Set([...dados.lista('demandas'), ...dados.lista('orcamentos')].filter((x) => R.numeroD(x.numero) === a.numero).flatMap((x) => (x.itens || []).map((i) => i.tipo)))] : []);

    for (const d of prontos) {
      if (ctx.sinal && ctx.sinal.aborted) break; // o que já foi guardado fica registrado e pode ser desfeito
      ctx.avisar('andamento', { texto: `Guardando ${++n} de ${prontos.length}` });
      const docId = salvarDoc({ item_id: d.item.id, cliente_id: String(cliente.id), nome: d.item.name, hash: d.hash, tipo: d.j.tipo, situacao: 'duvida', motivo: 'interrompido no meio', acao_id: acaoId });
      const out = { doc: d, arquivos: [] }; const porPasta = new Map();
      for (const a of d.j.alvos) { const k = `${a.tipo}|${a.numero}`; if (!porPasta.has(k)) porPasta.set(k, []); porPasta.get(k).push(a); }
      try {
        const pdf = d.leitura.formato === 'foto' ? await leitor.paraPdf(await conteudo(d)) : await conteudo(d);
        for (const [k, alvos] of porPasta) {
          const a = alvos[0];
          if (!pastas.has(k)) {
            let p = R.pastaExistente(filhos.filter((i) => i.folder), a.tipo, a.numero, tiposDo(a));
            if (!p) { p = await graph.criarPastaEm(mae.id, R.nomePasta(a.tipo, a.numero)); if (p.criada) { passos.push({ pasta: p.id, nome: p.name }); gravaPassos(); } filhos.push(p); }
            pastas.set(k, p);
          }
          const pasta = pastas.get(k), item = a.itens[a.pos], ck = R.chave(item.nome);
          if (!dentro.has(pasta.id)) dentro.set(pasta.id, new Set((await graph.listarFilhos(pasta.id)).map((i) => i.name.toLowerCase())));
          const usados = dentro.get(pasta.id);
          const base = R.nomeArquivo(a.pos, item.nome, d.j.validade, /ctf/.test(ck) && /simaf/.test(ck) ? nomeTipo(d.j.tipo) : '');
          let nome = base, arq = null;
          for (let i = 2; !arq; i++) { if (!usados.has(nome.toLowerCase())) arq = await graph.enviarParaPasta(pasta.id, nome, pdf); if (!arq) { nome = base.replace(/\.pdf$/, ` (${i}).pdf`); if (i > 30) throw new Error('muitos arquivos com o mesmo nome'); } }
          usados.add(nome.toLowerCase());
          passos.push({ arquivo: arq.id, nome, versao: arq.cTag || null, tam: pdf.length }); gravaPassos();
          out.arquivos.push({ nome, pasta: pasta.name, alvos });
          for (const x of alvos) stEntrega.run(docId, acaoId, String(cliente.id), x.nivel, x.id, x.tipo, R.chave(x.itens[x.pos].nome), d.j.tipo, pasta.id, arq.id, x.semMarcar ? 1 : 0);
        }
        salvarDoc({ item_id: d.item.id, cliente_id: String(cliente.id), nome: d.item.name, hash: d.hash, tipo: d.j.tipo, situacao: 'organizado', acao_id: acaoId });
        feitos.push(out);
      } catch (e) {
        console.warn('[aria] guardar documento:', e.message);
        salvarDoc({ item_id: d.item.id, cliente_id: String(cliente.id), nome: d.item.name, hash: d.hash, tipo: d.j.tipo, situacao: 'duvida', motivo: 'erro ao guardar na pasta', acao_id: acaoId });
        out.erro = 'não consegui guardar na pasta agora'; feitos.push(out);
      }
    }
    // Uma gravação só no arquivo de processos, com todos os itens de uma vez.
    let checklist = [], erroChecklist = null;
    try {
      const m = await marcar((e) => e.acao_id === acaoId && e.nivel === 'processo', `Aria (pedido de ${ctx.usuario})`);
      checklist = m; if (m.length) { passos.push({ processos: m.map(({ id, marcados, statusAntes, status }) => ({ id, marcados: marcados.map(R.chave), statusAntes, status })) }); gravaPassos(); }
    } catch (e) { console.warn('[aria] marcar checklist:', e.message); erroChecklist = e.message; }
    db.prepare(`UPDATE acoes SET situacao = 'feito' WHERE id = ?`).run(acaoId);
    return { acaoId, feitos, checklist, erroChecklist, pastas: [...pastas.values()].map((p) => ({ nome: p.name, url: p.webUrl })) };
  }

  // Marca no Gestão os itens das entregas escolhidas. "CTF + SIMAF" só quando os dois chegaram.
  async function marcar(filtro, quem) {
    const pend = db.prepare('SELECT * FROM entregas WHERE marcado = 0').all().filter(filtro); if (!pend.length) return [];
    const todas = db.prepare(`SELECT alvo_id, item, tipo_doc FROM entregas WHERE nivel = 'processo'`).all();
    const completo = (e) => { if (!(/ctf/.test(e.item) && /simaf/.test(e.item))) return true; const t = new Set(todas.filter((x) => x.alvo_id === e.alvo_id && x.item === e.item).map((x) => x.tipo_doc)); return t.has('ctf') && t.has('simaf'); };
    const porProc = new Map(); for (const e of pend.filter(completo)) { if (!porProc.has(e.alvo_id)) porProc.set(e.alvo_id, new Set()); porProc.get(e.alvo_id).add(e.item); }
    if (!porProc.size) return [];
    let nada = [];
    const r = await gravador.alterar('processos', (lista) => {
      const out = []; let mudou = false;
      for (const [id, itens] of porProc) {
        const p = lista.find((x) => String(x.id) === id); if (!p) continue;
        const chk = R.lerJson(p.ChecklistJSON, []); if (!Array.isArray(chk) || !chk.length) continue;
        const era = chk.every((i) => i.concluido), marcados = [];
        for (const i of chk) if (i && !i.concluido && itens.has(R.chave(i.nome))) { i.concluido = true; marcados.push(i.nome); }
        const res = { id, processo: p.TipoProcesso, numero: R.numeroD(p.demandaNumero), marcados, statusAntes: p.Status, status: p.Status, faltam: chk.filter((i) => !i.concluido).map((i) => i.nome) };
        if (marcados.length) {
          mudou = true; p.ChecklistJSON = JSON.stringify(chk);
          const novo = R.statusAuto(p.Status, era, chk.every((i) => i.concluido), true);
          if (novo) { trocarStatus(p, novo, quem); res.status = novo; }
        }
        out.push(res);
      }
      return mudou ? out : (nada = out, undefined);
    });
    const res = r || nada;
    const ids = new Set(res.map((x) => x.id)); const st = db.prepare('UPDATE entregas SET marcado = 1 WHERE id = ?');
    pend.filter((e) => completo(e) && ids.has(e.alvo_id)).forEach((e) => st.run(e.id));
    return res;
  }
  function trocarStatus(p, novo, quem) {
    const h = R.lerJson(p.HistoricoStatus, []), d = new Date(agora()), o = { timeZone: 'America/Sao_Paulo' };
    h.push({ data: d.toLocaleDateString('pt-BR', o), hora: d.toLocaleTimeString('pt-BR', { ...o, hour: '2-digit', minute: '2-digit' }), status: novo, usuario: quem });
    p.Status = novo; p.HistoricoStatus = JSON.stringify(h);
  }

  // ---------- Resposta para o Claude (e para a tela) ----------
  const linhaDuvida = (d) => ({ documento: d.id, arquivo: d.nome, parece: d.j.tipo && d.j.tipo !== 'outro' ? nomeTipo(d.j.tipo) : undefined, problema: d.j.problemas.join('; '), ...(d.j.opcoes.length ? { opcoes: d.j.opcoes.slice(0, 6) } : {}) });
  const linhaCerta = (d) => ({ arquivo_recebido: d.nome, documento: nomeTipo(d.j.tipo), validade: d.j.validade ? R.br(d.j.validade) : undefined, assinatura: d.j.assinatura || undefined,
    destino: d.j.alvos.map((a) => (a.numero ? `${a.tipo} (${a.numero})` : a.tipo)), ...(d.j.avisos.length ? { atencao: d.j.avisos.join('; ') } : {}), ...(d.j.tambem.length ? { tambem_serve_para: d.j.tambem } : {}) });
  function avisosDeNivel(docs) {
    const a = new Set();
    for (const d of docs) for (const x of d.j.alvos) {
      if (x.semMarcar) a.add(x.semMarcar);
      if (x.nivel === 'demanda') a.add(`A demanda ${x.numero} ainda não teve o processo de ${x.tipo} aberto. O checklist será marcado sozinho quando abrir.`);
      if (x.nivel === 'orcamento') a.add(`O orçamento ${x.numero} (${x.tipo}) ainda não foi aprovado.`);
    }
    return [...a];
  }
  function faltando(cliente) {
    return possiveisDe(cliente).processo.map((p) => ({ processo: p.numero ? `${p.tipo} (${p.numero})` : p.tipo, status: p.status, faltam: p.itens.filter((i) => !i.concluido).map((i) => i.nome) })).filter((p) => p.faltam.length);
  }

  async function finalizar(cliente, mae, prontos, ctx, resto) {
    const r = await executar(cliente, mae, prontos, ctx);
    if (r.feitos.some((f) => f.arquivos.length)) ctx.avisar('organizacao', { acao: r.acaoId, pastas: r.pastas });
    dados.esquecer(); await dados.atualizar().catch(() => {});
    return { cliente: cliente.Title, id: `id:${cliente.id}`,
      organizados: r.feitos.filter((f) => !f.erro).map((f) => ({ ...linhaCerta(f.doc), virou: f.arquivos.map((a) => `${a.pasta} / ${a.nome}`) })),
      ...(r.feitos.some((f) => f.erro) ? { nao_guardados: r.feitos.filter((f) => f.erro).map((f) => ({ arquivo: f.doc.item.name, erro: f.erro })) } : {}),
      checklist_marcado: r.checklist.filter((c) => c.marcados.length).map((c) => ({ processo: c.numero ? `${c.processo} (${c.numero})` : c.processo, marcados: c.marcados, ...(c.status !== c.statusAntes ? { status_novo: c.status } : {}) })),
      ...(r.erroChecklist ? { erro_checklist: `Os arquivos foram guardados, mas o checklist não foi marcado: ${r.erroChecklist}` } : {}),
      avisos: avisosDeNivel(r.feitos.filter((f) => !f.erro).map((f) => f.doc)), ...resto, ainda_falta: faltando(cliente) };
  }

  // Queda no meio de uma organização: o que já foi guardado continua podendo ser desfeito.
  db.prepare(`UPDATE acoes SET situacao = 'feito' WHERE situacao = 'fazendo'`).run();

  let ocupado = Promise.resolve(); // uma organização por vez
  const umaPorVez = (fn) => { const p = ocupado.then(fn); ocupado = p.catch(() => {}); return p; };

  // ---------- Pedidos ----------
  const organizar = (cliente, op, ctx) => umaPorVez(async () => {
    ctx.avisar('andamento', { texto: 'Abrindo a pasta do cliente' });
    const m = await pastaMae(cliente, op.pasta);
    if (m.pergunta) return { cliente: cliente.Title, id: `id:${cliente.id}`, precisa_escolher_pasta: m.pergunta, instrucao: 'Pergunte qual pasta usar (ou se pode criar) e chame de novo informando "pasta". Nada foi feito ainda.' };
    const criado = (i) => Date.parse(i.createdDateTime || i.lastModifiedDateTime);
    const resolvido = (i) => { const d = stDoc.get(i.id); return d && ['organizado', 'ignorado', 'repetido'].includes(d.situacao); };
    const abertos = (await recebidos(m.de)).filter((i) => !resolvido(i)).sort((a, b) => criado(b) - criado(a));
    // Só a última remessa: o que chegou junto com o arquivo mais novo. Mais antigos, só se pedirem.
    const corte = op.dias ? agora() - op.dias * DIA : Math.max(agora() - DIAS_MAX * DIA, abertos.length ? criado(abertos[0]) - REMESSA_DIAS * DIA : 0);
    const novos = abertos.filter((i) => criado(i) >= corte), vez = novos.slice(0, MAX_POR_VEZ), antigos = abertos.length - novos.length;
    const extra = { ...(novos.length > vez.length ? { ficaram_para_a_proxima: novos.length - vez.length } : {}), ...(antigos ? { arquivos_anteriores_nao_vistos: antigos } : {}) };
    if (!vez.length) return { cliente: cliente.Title, id: `id:${cliente.id}`, resultado: 'Nenhum documento novo para conferir.', ...extra, ainda_falta: faltando(cliente) };

    const docs = await carregar(cliente, vez, ctx, { olhar: op.olhar, mudarNome: !op.soConferir });
    const possiveis = possiveisDe(cliente), vistos = new Set(db.prepare(`SELECT hash FROM docs WHERE cliente_id = ? AND situacao = 'organizado'`).all(String(cliente.id)).map((d) => d.hash));
    const prontos = [], duvidas = [], semTipo = [], semUso = []; let ignorados = 0, repetidos = 0;
    for (const d of docs) {
      const reg = { item_id: d.item.id, cliente_id: String(cliente.id), nome: d.nome, hash: d.hash };
      if (d.hash && vistos.has(d.hash)) { repetidos++; if (!op.soConferir) salvarDoc({ ...reg, situacao: 'repetido' }); continue; }
      if (d.hash) vistos.add(d.hash);
      d.j = julgar(cliente, d, possiveis);
      if (d.j.ignorar) { ignorados++; if (!op.soConferir) salvarDoc({ ...reg, situacao: 'ignorado', motivo: 'não é documento' }); continue; }
      if (d.j.semUso) { d.id = salvarDoc({ ...reg, tipo: d.j.tipo, situacao: 'sem_uso', motivo: 'nenhum checklist pede' }); semUso.push(d); continue; }
      if (d.j.naoIdentificado) { d.id = salvarDoc({ ...reg, situacao: 'duvida', motivo: 'não identificado' }); semTipo.push(d); continue; }
      const antes = stDoc.get(d.item.id);
      if (antes && antes.situacao === 'desfeito') d.j.problemas.unshift('você desfez a organização dele: diga para onde vai');
      if (d.j.problemas.length) { d.id = salvarDoc({ ...reg, tipo: d.j.tipo, situacao: antes && antes.situacao === 'desfeito' ? 'desfeito' : 'duvida', motivo: d.j.problemas.join('; ') }); duvidas.push(d); } else prontos.push(d);
    }
    const resto = { ...(duvidas.length ? { duvidas: duvidas.map(linhaDuvida) } : {}), ...(semTipo.length ? { nao_identificados: semTipo.map((d) => ({ documento: d.id, arquivo: d.nome, ...(d.j.comSenha ? { motivo: 'o PDF pede senha' } : {}) })) } : {}),
      ...(semUso.length ? { recebidos_que_nenhum_checklist_pede: semUso.map((d) => ({ documento: d.id, arquivo: d.nome, ...(d.j.avisos.length ? { atencao: d.j.avisos.join('; ') } : {}) })) } : {}), ...(ignorados ? { desprezados: ignorados } : {}), ...(repetidos ? { arquivos_repetidos: repetidos } : {}), ...extra };
    if (op.soConferir) return { cliente: cliente.Title, id: `id:${cliente.id}`, so_conferencia: 'Nada foi guardado nem marcado.', prontos_para_organizar: prontos.map(linhaCerta), avisos: avisosDeNivel(prontos), ...resto, ainda_falta: faltando(cliente) };
    if (!prontos.length) return { cliente: cliente.Title, id: `id:${cliente.id}`, organizados: 'nenhum', ...resto, ainda_falta: faltando(cliente) };
    return finalizar(cliente, m.pasta, prontos, ctx, resto);
  });

  const decidir = (docId, op, clientePorId, ctx) => umaPorVez(async () => {
    const reg = db.prepare('SELECT * FROM docs WHERE id = ?').get(docId);
    if (!reg) return { erro: 'Não achei esse documento. Use o número que veio nas dúvidas.' };
    if (reg.situacao === 'organizado') return { erro: 'Esse documento já foi organizado. Para mudar, desfaça primeiro.' };
    const cliente = clientePorId(reg.cliente_id); if (!cliente) return { erro: 'O cliente desse documento não está mais no cadastro.' };
    if (op.ignorar) { salvarDoc({ item_id: reg.item_id, cliente_id: reg.cliente_id, nome: reg.nome, hash: reg.hash, tipo: reg.tipo, situacao: 'ignorado', motivo: `ignorado por ${ctx.usuario}` }); return { ignorado: reg.nome }; }
    for (const k of ['emissao', 'validade']) if (op[k] && !R.dataOk(op[k])) return { erro: `Data inválida em ${k}. Use AAAA-MM-DD.` };
    const item = await graph.itemPorId(reg.item_id); if (!item) return { erro: 'O arquivo original não está mais na pasta.' };
    const m = await pastaMae(cliente); if (m.pergunta) return { precisa_escolher_pasta: m.pergunta };
    const [d] = await carregar(cliente, [item], ctx, { olhar: op.olhar }); d.id = reg.id;
    if (d.falhou) return { erro: 'Não consegui abrir o arquivo agora. Tente de novo.' };
    d.j = julgar(cliente, d, possiveisDe(cliente), op);
    if (d.j.ignorar) return { erro: 'Isso não parece ser um documento. Diga o que é, se for.' };
    if (d.j.naoIdentificado) return { nao_identificado: d.nome, ...(d.motivo ? { motivo: d.motivo } : {}), instrucao: 'Pergunte que documento é.' };
    if (d.j.semUso) return { documento: d.nome, resultado: 'Nenhum processo, demanda ou orçamento em aberto pede esse documento.', ...(d.j.avisos.length ? { atencao: d.j.avisos.join('; ') } : {}), instrucao: 'Se o usuário quiser guardar mesmo assim, pergunte o destino e o item.' };
    const semDestino = !d.j.alvos.length || ['word', 'outro'].includes(d.leitura.formato);
    if (d.j.problemas.length && (semDestino || !op.mesmoAssim)) return { nao_organizado: linhaDuvida(d), instrucao: semDestino ? 'Pergunte para onde vai.' : 'Se o usuário já confirmou que é para usar assim, chame de novo com mesmo_assim.' };
    return finalizar(cliente, m.pasta, [d], ctx, d.j.problemas.length ? { usado_mesmo_assim: d.j.problemas.join('; ') } : {});
  });

  const desfazer = (acaoId, usuario) => umaPorVez(async () => {
    const a = acaoId ? db.prepare('SELECT * FROM acoes WHERE id = ?').get(acaoId) : db.prepare(`SELECT * FROM acoes WHERE usuario = ? AND situacao = 'feito' AND ts > ? ORDER BY id DESC LIMIT 1`).get(usuario, agora() - 7 * 86400000);
    if (!a) return { erro: 'Não há nenhuma organização recente sua para desfazer.' };
    if (a.situacao === 'desfeito') return { erro: 'Essa organização já foi desfeita.' };
    const passos = JSON.parse(a.passos), out = { cliente: a.cliente_nome, retirados: 0, mantidos: [], checklist_desmarcado: [] };
    // Primeiro o checklist: se falhar, os arquivos continuam lá e dá para tentar de novo.
    const procs = new Map();
    for (const p of passos.flatMap((x) => x.processos || [])) { const j = procs.get(p.id); procs.set(p.id, j ? { ...p, statusAntes: j.statusAntes, marcados: [...j.marcados, ...p.marcados] } : p); }
    if (procs.size) {
      await gravador.alterar('processos', (lista) => {
        out.checklist_desmarcado = []; let mudou = false;
        for (const [id, f] of procs) {
          const p = lista.find((x) => String(x.id) === id); if (!p) continue;
          const chk = R.lerJson(p.ChecklistJSON, []), era = chk.every((i) => i.concluido), tirar = new Set(f.marcados), nomesT = [];
          for (const i of chk) if (i.concluido && tirar.has(R.chave(i.nome))) { i.concluido = false; nomesT.push(i.nome); }
          if (!nomesT.length) continue; mudou = true; p.ChecklistJSON = JSON.stringify(chk);
          if (f.status !== f.statusAntes && p.Status === f.status) trocarStatus(p, f.statusAntes, `Aria (desfeito por ${usuario})`);
          else { const novo = R.statusAuto(p.Status, era, false, false); if (novo) trocarStatus(p, novo, `Aria (desfeito por ${usuario})`); }
          out.checklist_desmarcado.push({ processo: p.TipoProcesso, itens: nomesT, status: p.Status });
        }
        return mudou ? true : undefined;
      });
    }
    for (const p of passos.filter((x) => x.arquivo)) {
      const i = await graph.itemPorId(p.arquivo); if (!i) continue;
      if (p.versao && i.cTag !== p.versao && i.size !== p.tam) { out.mantidos.push(`${i.name} (alguém alterou o arquivo depois)`); continue; }
      await graph.mandarParaLixeira(p.arquivo); out.retirados++;
    }
    for (const p of passos.filter((x) => x.pasta)) if (await graph.itemPorId(p.pasta) && !(await graph.listarFilhos(p.pasta)).length) await graph.mandarParaLixeira(p.pasta);
    db.prepare('DELETE FROM entregas WHERE acao_id = ?').run(a.id);
    db.prepare(`UPDATE docs SET situacao = 'desfeito', motivo = 'desfeito' WHERE acao_id = ? AND situacao = 'organizado'`).run(a.id);
    db.prepare(`UPDATE acoes SET situacao = 'desfeito' WHERE id = ?`).run(a.id);
    dados.esquecer();
    out.observacao = 'Os arquivos originais continuam em "Recebidos Whatsapp". As cópias foram para a Lixeira do SharePoint.';
    return out;
  });

  // ---------- Sem Claude: processo aberto depois, orçamento aprovado depois ----------
  const acompanhar = () => umaPorVez(async () => {
    // Demanda e orçamento esperam o processo. "processo" aqui é marcação que falhou: tenta de novo por 2 dias.
    const pend = db.prepare(`SELECT e.* FROM entregas e JOIN acoes a ON a.id = e.acao_id WHERE e.marcado = 0 AND a.situacao = 'feito' AND (e.nivel IN ('demanda', 'orcamento') OR a.ts > ?)`).all(agora() - 2 * 86400000); if (!pend.length) return 0;
    await dados.atualizar();
    const demandas = dados.lista('demandas'), processos = dados.lista('processos'), muda = db.prepare('UPDATE entregas SET nivel = ?, alvo_id = ? WHERE id = ?'); const pastasFeitas = new Set();
    for (const e of pend.filter((x) => x.nivel === 'orcamento')) {
      const d = demandas.find((x) => String(x.orcamentoId) === e.alvo_id); if (!d) continue;
      if (!pastasFeitas.has(e.pasta_id)) {
        pastasFeitas.add(e.pasta_id);
        try {
          const p = await graph.itemPorId(e.pasta_id), o = dados.lista('orcamentos').find((x) => String(x.id) === e.alvo_id), num = o && R.numeroD(o.numero);
          const novo = p && num && p.name.replace(new RegExp(`\\bO\\s*0*${Number(num.slice(1))}\\b`, 'i'), R.numeroD(d.numero));
          if (novo && novo !== p.name) await graph.renomearArquivo(p.id, novo);
        } catch (err) { console.warn('[aria] trocar O por D na pasta:', err.message); }
      }
      muda.run('demanda', String(d.id), e.id); e.nivel = 'demanda'; e.alvo_id = String(d.id);
    }
    const ids = new Set(pend.filter((x) => x.nivel === 'processo').map((x) => x.id));
    for (const e of pend.filter((x) => x.nivel === 'demanda')) {
      const ps = processos.filter((p) => String(p.demandaId || '') === e.alvo_id && p.TipoProcesso === e.tipo_processo && !R.FECHADOS.includes(p.Status) && R.checklistDo(p).some((i) => R.chave(i.nome) === e.item));
      if (!ps.length) continue;
      muda.run('processo', String(ps[0].id), e.id); ids.add(e.id);
      for (const p of ps.slice(1)) ids.add(stEntrega.run(e.doc_id, e.acao_id, e.cliente_id, 'processo', String(p.id), e.tipo_processo, e.item, e.tipo_doc, e.pasta_id, e.arquivo_id, 0).lastInsertRowid);
    }
    if (!ids.size) return 0;
    const m = await marcar((e) => ids.has(e.id), 'Aria (documentos que já tinham chegado)');
    // Guarda junto da organização original, para o "desfazer" também desmarcar.
    for (const aid of new Set(pend.filter((e) => ids.has(e.id)).map((e) => e.acao_id))) {
      const meus = new Set(db.prepare('SELECT alvo_id FROM entregas WHERE acao_id = ?').all(aid).map((x) => x.alvo_id)), a = db.prepare('SELECT passos FROM acoes WHERE id = ?').get(aid);
      const itensDe = (id) => new Set(db.prepare('SELECT item FROM entregas WHERE acao_id = ? AND alvo_id = ?').all(aid, id).map((x) => x.item));
      const ps = m.filter((x) => meus.has(x.id) && x.marcados.length).map(({ id, marcados, statusAntes, status }) => ({ id, marcados: marcados.map(R.chave).filter((k) => itensDe(id).has(k)), statusAntes, status }));
      if (a && ps.length) db.prepare('UPDATE acoes SET passos = ? WHERE id = ?').run(JSON.stringify([...JSON.parse(a.passos), { processos: ps }]), aid);
    }
    dados.esquecer(); return ids.size;
  });

  return { organizar, decidir, desfazer, acompanhar, faltando, parecida, julgar, precisaOlhar };
}
module.exports = { criarDocumentos };
