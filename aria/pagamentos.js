// ============================================================
// ARIA — pagamentos: do comprovante reconhecido pelo script até o orçamento pago e aprovado.
//   anotar     o script leu um comprovante que caiu numa conta do escritório (sem Claude)
//   avisar     põe o aviso no sino do Matheus e da Simone, já com o orçamento que combina
//   listar     compara cada comprovante com os orçamentos em aberto e sugere o que fazer
//   registrar  grava o pagamento e aprova o orçamento, SÓ depois do "sim" do usuário
//   desfazer   volta tudo como estava
// As contas e os campos são os mesmos do Gestão (app.js): coletarPagamentoOrc, salvarParcelasOrcamento,
// valorAvistaComCredito, calcDataParcela, proximoNumero e aprovarOrcamento. Mudou lá, mude aqui.
// ============================================================
const R = require('./documentos/regras');

const BANCOS = ['Sicredi PF', 'Sicredi PJ', 'Banco do Brasil PJ', 'Cresol PJ']; // BANCOS_ORC do Gestão
const DIAS_NOVO = 60;        // comprovante mais velho que isso não entra na lista
const IGUAL = 0.05, QUASE = 1; // R$ 334,00 no lugar de R$ 334,40: mostra, mas não trata como igual
const AVISADOS = ['Matheus', 'Simone'];

const cent = (n) => Math.round(n * 100) / 100;
const reais = (n) => `R$ ${cent(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?=,))/g, '.')}`;
const igual = (a, b, folga = IGUAL) => Math.abs(a - b) <= folga + 1e-9;
const total = (o) => Number(o.total) || 0;
const comDesconto = (o) => { const c = Math.max(0, Number(o.creditoHaver) || 0); return Math.max(0, cent((Math.max(0, total(o)) + c) * 0.95 - c)); };
const pendentes = (o) => (o.pagamento && o.pagamento.modalidade === 'parcelado' && o.pagamento.formaPagamento !== 'Cartão' && Array.isArray(o.pagamento.parcelas) ? o.pagamento.parcelas.map((p, i) => ({ ...p, n: i + 1 })).filter((p) => !p.pago) : []);
const semPagamento = (o) => !(o.pagamento && o.pagamento.modalidade);
const emAberto = (o) => o.status !== 'Rejeitado' && total(o) > 0 && (semPagamento(o) || pendentes(o).length > 0);
const aguardaAprovacao = (o) => !o.status || o.status === 'Pendente';
function maisMeses(iso, n) {
  const [y, m, d] = iso.split('-').map(Number), t = m - 1 + n, a = y + Math.floor(t / 12), mes = (t % 12) + 1;
  return `${a}-${String(mes).padStart(2, '0')}-${String(Math.min(d, new Date(a, mes, 0).getDate())).padStart(2, '0')}`;
}
const distancia = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

function criarPagamentos({ db, dados, gravador, agora = Date.now }) {
  const hoje = () => R.hojeISO(agora());
  const st = db.prepare('SELECT * FROM pagamentos WHERE id = ?');
  const orcamentosDe = (cid) => dados.lista('orcamentos').filter((o) => String(o.clienteId) === String(cid));
  const resumoOrc = (o) => ({ orcamento: o.numero, ...(o.numero ? {} : { orcamento: `id:${o.id}` }), itens: (o.itens || []).map((i) => `${i.qtd > 1 ? `${i.qtd}x ` : ''}${i.tipo}`).join(', '), total: reais(total(o)), a_vista_com_5: reais(comDesconto(o)),
    situacao: aguardaAprovacao(o) ? 'aguardando aprovação' : 'já aprovado', ...(semPagamento(o) ? {} : { parcelas_em_aberto: pendentes(o).map((p) => `${p.n}ª de ${reais(Number(p.valor) || 0)}, vence ${R.br(p.dataVencimento)}`) }) });

  // ---------- O script leu um comprovante ----------
  function anotar({ cliente, item, leitura, hash, chegou }) {
    const p = leitura && leitura.tipo === 'comprovante_pagamento' && leitura.pagamento;
    if (!p || !p.para_nos || !(p.valor > 0)) return null;
    const data = R.dataOk(p.data) ? p.data : null, dia = data || chegou;
    if (distancia(dia, hoje()) > DIAS_NOVO) return null;
    // O mesmo Pix em outro arquivo (print e PDF, por exemplo) também conta uma vez só
    const velho = db.prepare('SELECT id FROM pagamentos WHERE hash = ? OR (transacao IS NOT NULL AND transacao = ?)').get(hash, p.id || null);
    if (velho) return null;
    return db.prepare(`INSERT INTO pagamentos (hash, item_id, arquivo, cliente_id, pasta, valor, data, data_certa, banco, conta, pagador, transacao, agendado, situacao, avisar, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'novo', ?, ?)`)
      .run(hash, item.id, item.name, cliente ? String(cliente.id) : null, cliente ? cliente.Title : null, cent(p.valor), dia, data ? 1 : 0, BANCOS.includes(p.banco) ? p.banco : null, p.conta || null, p.pagador || null, p.id || null, p.agendado ? 1 : 0, distancia(chegou, hoje()) <= 1 ? 1 : 0, agora()).lastInsertRowid;
  }

  // ---------- Compara com os orçamentos ----------
  // Já foi registrado à mão no Gestão? Mesmo valor e mesmos dias.
  function jaRegistrado(p, orcs) {
    const perto = (d, dias = 5) => !R.dataOk(d) || distancia(d, p.data) <= dias;
    const usado = (id) => db.prepare(`SELECT 1 FROM pagamentos WHERE id <> ? AND situacao IN ('registrado', 'ja_estava') AND feito LIKE ?`).get(p.id, `%"${id}"%`);
    return orcs.find((o) => { const g = o.pagamento; if (!g || !g.modalidade || o.status === 'Rejeitado') return false;
      const bate = g.modalidade === 'avista' ? igual(Number(g.valorPago) || 0, p.valor, QUASE) && perto(g.dataPagamento)
        : (g.temEntrada && igual(Number(g.valorEntrada) || 0, p.valor) && perto(o.dataAprovacao || o.data, 15)) || (g.parcelas || []).some((x) => x.pago && igual(Number(x.valor) || 0, p.valor) && perto(x.dataPagamento));
      return bate && !usado(o.id); });
  }
  function sugestao(p, orcs) {
    const abertos = orcs.filter(emAberto), novos = abertos.filter(semPagamento), v = p.valor, num = (o) => o.numero || `id:${o.id}`;
    const s = (acao, os, texto, x = {}) => ({ acao, orcamentos: os.map(num), texto, ...x });
    const so = (l, f) => (l.length ? f(l) : null);
    const um = (l, f) => so(l, (y) => (y.length === 1 ? f(y[0]) : s('escolher', y, `o valor é igual em mais de um orçamento: ${y.map(num).join(', ')}`)));
    return um(novos.filter((o) => igual(comDesconto(o), v)), (o) => s('avista_5', [o], `bate com o ${num(o)} à vista com 5% de desconto`, { exato: true }))
      || um(novos.filter((o) => igual(total(o), v)), (o) => s('avista', [o], `é o valor cheio do ${num(o)}, sem o desconto`, { exato: true }))
      || um(abertos.filter((o) => pendentes(o).some((q) => igual(Number(q.valor) || 0, v))), (o) => { const q = pendentes(o).find((z) => igual(Number(z.valor) || 0, v)); return s('parcela', [o], `é a ${q.n}ª parcela do ${num(o)}`, { parcela: q.n, exato: true }); })
      || (novos.length > 1 && igual(cent(novos.reduce((a, o) => a + comDesconto(o), 0)), v) ? s('avista_5', novos, `é a soma de ${novos.map(num).join(' e ')}, à vista com 5% de desconto`, { exato: true }) : null)
      || (novos.length > 1 && igual(cent(novos.reduce((a, o) => a + total(o), 0)), v) ? s('avista', novos, `é a soma de ${novos.map(num).join(' e ')}, sem desconto`, { exato: true }) : null)
      || um(novos.filter((o) => igual(comDesconto(o), v, QUASE)), (o) => s('integral', [o], `é quase o ${num(o)} à vista com 5% de desconto (${reais(comDesconto(o))}): diferença de ${reais(Math.abs(comDesconto(o) - v))}. Pergunte se aceita como pagamento integral`))
      || um(novos.filter((o) => [2, 3, 4, 5, 6].some((n) => igual(cent(total(o) / n), v))), (o) => { const n = [2, 3, 4, 5, 6].find((x) => igual(cent(total(o) / x), v)); return s('perguntar', [o], `parece a 1ª de ${n} parcelas do ${num(o)}. Pergunte se é parcelado em ${n} vezes ou se aceita como pagamento integral`, { vezes: n }); })
      || so(abertos, (l) => s('perguntar', l, `não fecha com nenhum orçamento em aberto. Pergunte ${l.length > 1 ? 'de qual orçamento é e ' : ''}se é parcelado (entrada ou parcela) ou se aceita como pagamento integral`));
  }
  // Tudo o que se sabe de um comprovante agora. Se já foi lançado à mão, tira da lista.
  function conferir(p) {
    const meus = p.cliente_id ? orcamentosDe(p.cliente_id) : [];
    const ja = jaRegistrado(p, meus);
    if (ja) { db.prepare(`UPDATE pagamentos SET situacao = 'ja_estava', feito = ? WHERE id = ?`).run(JSON.stringify({ orcamentos: [{ id: String(ja.id) }] }), p.id); return { resolvido: ja.numero || `id:${ja.id}` }; }
    let s = sugestao(p, meus), donos = meus;
    // A pessoa mandou do WhatsApp de outra (marido, esposa): tenta pelo nome de quem pagou
    if ((!s || !s.exato) && p.pagador) {
      const outro = dados.lista('clientes').find((c) => String(c.id) !== p.cliente_id && R.chave(c.Title) === R.chave(p.pagador));
      const s2 = outro && sugestao(p, orcamentosDe(outro.id));
      if (s2 && (s2.exato || !s)) { s = { ...s2, de_outro_cliente: outro.Title }; donos = orcamentosDe(outro.id); }
    }
    const repetido = db.prepare(`SELECT id FROM pagamentos WHERE id <> ? AND situacao <> 'ignorado' AND valor = ? AND data = ? AND COALESCE(cliente_id, '') = COALESCE(?, '') LIMIT 1`).get(p.id, p.valor, p.data, p.cliente_id);
    return { sugestao: s, abertos: donos.filter(emAberto), repetido: !!repetido };
  }
  const nomeDe = (id) => { const c = id && dados.lista('clientes').find((x) => String(x.id) === String(id)); return c ? c.Title : null; };
  function novos(clienteId) {
    const l = db.prepare(`SELECT * FROM pagamentos WHERE situacao = 'novo' ${clienteId ? 'AND cliente_id = ?' : ''} ORDER BY data DESC, id DESC`).all(...(clienteId ? [String(clienteId)] : []));
    return l.map((p) => ({ p, c: conferir(p) }))
      .filter((x) => !x.c.resolvido && (x.c.sugestao || distancia(x.p.data, hoje()) <= 7)) // antigo e sem orçamento em aberto: não interessa mais
      .sort((a, b) => (b.c.sugestao && b.c.sugestao.exato ? 1 : 0) - (a.c.sugestao && a.c.sugestao.exato ? 1 : 0));
  }
  const quantos = () => { try { return novos().length; } catch (e) { return 0; } };
  function linha({ p, c }) {
    const s = c.sugestao;
    return { pagamento: p.id, cliente: nomeDe(p.cliente_id) || p.pasta || 'não identificado', valor: reais(p.valor), data: R.br(p.data), ...(p.data_certa ? {} : { data_incerta: 'a data não apareceu no comprovante; usei o dia em que chegou' }),
      banco: p.banco || `não identificado (conta ${p.conta || '?'})`, ...(p.pagador && R.chave(p.pagador) !== R.chave(nomeDe(p.cliente_id) || '') ? { quem_pagou: p.pagador } : {}),
      ...(p.agendado ? { agendamento: `É só um agendamento para ${R.br(p.data)}. Confirme se o dinheiro caiu.` } : {}), ...(c.repetido ? { atencao: 'há outro comprovante com o mesmo valor e a mesma data: pode ser repetido' } : {}),
      sugestao: s ? s.texto : 'o cliente não tem orçamento em aberto', ...(s && s.de_outro_cliente ? { orcamento_de_outro_cliente: s.de_outro_cliente } : {}),
      ...(s ? { como_registrar: { acao: ['perguntar', 'escolher'].includes(s.acao) ? 'depende da resposta' : s.acao, orcamentos: s.orcamentos, ...(s.parcela ? { parcela: s.parcela } : {}), ...(s.vezes ? { vezes_provavel: s.vezes } : {}) } } : {}), orcamentos_em_aberto: c.abertos.map(resumoOrc) };
  }
  function listar({ clienteId, pedidoId } = {}) {
    const l = novos(clienteId), vez = l.slice(0, 15);
    if (pedidoId) for (const x of vez) db.prepare('UPDATE pagamentos SET mostrado = ? WHERE id = ?').run(pedidoId, x.p.id);
    if (!vez.length) return { pagamentos: 'nenhum comprovante esperando registro' };
    return { total: l.length, pagamentos: vez.map(linha), instrucao: 'Diga valor, dia, banco e o que combina, e pergunte se pode registrar (e aprovar o orçamento, se ele aguarda aprovação). Nada foi gravado. Só registre depois da resposta.' };
  }

  // ---------- Registrar ----------
  function montar(o, p, op, banco) {
    const base = { formaPagamento: 'Pix' }, v = p.valor;
    if (op.acao === 'parcela') {
      const ab = pendentes(o); if (!ab.length) return { erro: `O ${o.numero} não tem parcela em aberto.` };
      const q = op.parcela ? ab.find((x) => x.n === op.parcela) : ab.find((x) => igual(Number(x.valor) || 0, v));
      if (!q) return { erro: op.parcela ? `A parcela ${op.parcela} do ${o.numero} não está em aberto.` : `Nenhuma parcela em aberto do ${o.numero} é de ${reais(v)}. Pergunte qual parcela é.` };
      const pg = JSON.parse(JSON.stringify(o.pagamento)); Object.assign(pg.parcelas[q.n - 1], { pago: true, dataPagamento: p.data }); pg.travado = true;
      return { pg, texto: `${q.n}ª parcela de ${pg.parcelas.length} paga` };
    }
    if (!semPagamento(o)) return { erro: `O ${o.numero} já tem pagamento definido. Se for uma parcela, use a ação parcela.` };
    if (op.acao === 'avista_5' || op.acao === 'avista') {
      const cinco = op.acao === 'avista_5', valorPago = cinco ? comDesconto(o) : cent(total(o));
      return { pg: { modalidade: 'avista', desconto5: cinco, valorPago, dataPagamento: p.data, ...base, banco }, texto: `à vista${cinco ? ' com 5% de desconto' : ''}, ${reais(valorPago)}`, esperado: valorPago };
    }
    if (op.acao === 'integral') return { pg: { modalidade: 'avista', desconto5: false, valorPago: v, dataPagamento: p.data, ...base, banco }, texto: `${reais(v)} aceito como pagamento integral (o total era ${reais(total(o))})` };
    // Parcelado: este comprovante é a entrada ou a 1ª parcela
    const vezes = op.vezes; if (!(vezes >= 1 && vezes <= 12)) return { erro: 'Pergunte em quantas vezes (até 12).' };
    if (op.entrada) {
      if (v >= total(o)) return { erro: 'A entrada é maior ou igual ao total do orçamento.' };
      if (!R.dataOk(op.vencimento)) return { erro: 'Pergunte a data de vencimento da 1ª parcela depois da entrada.' };
      const cada = cent((total(o) - v) / vezes);
      return { pg: { modalidade: 'parcelado', temEntrada: true, valorEntrada: v, ...base, banco, vezes, valorParcela: cada, dataVencimento: op.vencimento,
        parcelas: Array.from({ length: vezes }, (_, i) => ({ valor: cada, dataVencimento: maisMeses(op.vencimento, i), pago: false, dataPagamento: null })) }, texto: `entrada de ${reais(v)} e mais ${vezes} parcela(s) de ${reais(cada)}, a primeira em ${R.br(op.vencimento)}` };
    }
    if (vezes < 2) return { erro: 'Parcelado sem entrada precisa de 2 vezes ou mais.' };
    const cada = cent(total(o) / vezes);
    if (!igual(cada, v, QUASE)) return { erro: `Em ${vezes} vezes cada parcela seria de ${reais(cada)}, e o comprovante é de ${reais(v)}. Pergunte se esse valor é uma entrada.` };
    const venc = R.dataOk(op.vencimento) ? op.vencimento : p.data;
    return { pg: { modalidade: 'parcelado', temEntrada: false, valorEntrada: 0, ...base, banco, vezes, valorParcela: cada, dataVencimento: venc, travado: true,
      parcelas: Array.from({ length: vezes }, (_, i) => ({ valor: cada, dataVencimento: maisMeses(venc, i), pago: i === 0, dataPagamento: i === 0 ? p.data : null })) }, texto: `${vezes} parcelas de ${reais(cada)}, a 1ª já paga` };
  }

  let fila = Promise.resolve();
  const umPorVez = (fn) => { const r = fila.then(fn); fila = r.catch(() => {}); return r; };

  const registrar = (id, op, ctx) => umPorVez(async () => {
    const p = st.get(id); if (!p) return { erro: 'Não achei esse pagamento. Use o número que veio na lista.' };
    if (p.situacao !== 'novo') return { erro: p.situacao === 'ignorado' ? 'Esse comprovante foi ignorado.' : 'Esse pagamento já está registrado.' };
    // Trava do código, não do Claude: o usuário tem de ter visto a sugestão e respondido depois.
    if (!p.mostrado || p.mostrado === ctx.pedidoId) { db.prepare('UPDATE pagamentos SET mostrado = ? WHERE id = ?').run(ctx.pedidoId, id); return { ainda_nao: 'Nada foi gravado. Primeiro mostre este pagamento ao usuário, pergunte se pode registrar e espere a resposta.', ...linha({ p, c: conferir(p) }) }; }
    if (op.acao === 'ignorar') { db.prepare(`UPDATE pagamentos SET situacao = 'ignorado', quem = ? WHERE id = ?`).run(ctx.usuario, id); return { ignorado: `${reais(p.valor)} de ${R.br(p.data)}` }; }
    if (p.agendado && p.data > hoje()) return { erro: `É um agendamento para ${R.br(p.data)}. Só dá para registrar depois desse dia.` };
    const banco = op.banco || p.banco; if (!banco && op.acao !== 'parcela') return { erro: `Não identifiquei o banco. Pergunte em qual caiu: ${BANCOS.join(', ')}.` };
    if (!(op.orcamentos || []).length) return { erro: 'Diga de qual orçamento é.' };
    const chaves = [...new Set(op.orcamentos.map((x) => String(x).trim().toUpperCase()))];
    if (chaves.length > 1 && !['avista', 'avista_5'].includes(op.acao)) return { erro: 'Mais de um orçamento por vez só dá quando o valor é a soma deles à vista.' };
    const deChave = (l, k) => l.find((o) => (k.startsWith('ID:') ? String(o.id).toUpperCase() === k.slice(3) : String(o.numero || '').toUpperCase() === k || (R.digitos(k) && Number(R.digitos(o.numero)) === Number(R.digitos(k)))));

    // Tudo é conferido de novo na versão mais nova do arquivo, e grava só se ninguém mexeu no meio.
    const r = await gravador.alterar('orcamentos', (lista) => {
      fim = null; const os = chaves.map((k) => deChave(lista, k)), falta = chaves.filter((k, i) => !os[i]);
      const nao = (erro) => { fim = { erro }; return undefined; };
      if (falta.length) return nao(`Não achei o orçamento ${falta.join(', ')}.`);
      const outro = os.find((o) => String(o.clienteId) !== p.cliente_id);
      if (outro && !op.outro_cliente) return nao(`O ${outro.numero} é de ${outro.clienteNome}, e o comprovante veio de ${nomeDe(p.cliente_id) || 'um cliente não identificado'}. Pergunte se é isso mesmo.`);
      const rej = os.find((o) => o.status === 'Rejeitado'); if (rej) return nao(`O ${rej.numero} foi rejeitado.`);
      const feitos = [];
      for (const o of os) { const m = montar(o, p, op, banco); if (m.erro) return nao(m.erro); feitos.push({ o, ...m }); }
      if (['avista', 'avista_5'].includes(op.acao)) { const soma = cent(feitos.reduce((a, f) => a + f.esperado, 0)); if (!igual(soma, p.valor)) return nao(`O valor não fecha: seriam ${reais(soma)} e o comprovante é de ${reais(p.valor)}. Pergunte se é parcelado ou se aceita como pagamento integral.`); }
      const passos = [];
      for (const { o, pg, texto } of feitos) {
        const antes = { pagamento: o.pagamento || null, status: o.status || null, dataAprovacao: o.dataAprovacao || null, aprovadoPor: o.aprovadoPor || null };
        o.pagamento = pg; const aprovou = aguardaAprovacao(o) && op.aprovar !== false;
        if (aprovou) { o.status = 'Aprovado'; o.dataAprovacao = hoje(); o.aprovadoPor = ctx.usuario; }
        passos.push({ id: String(o.id), numero: o.numero, texto, antes, depois: JSON.stringify(pg), aprovou, copia: JSON.parse(JSON.stringify(o)) });
      }
      return passos;
    });
    if (!r) return fim || { erro: 'Não consegui registrar.' };
    const feito = { orcamentos: r.map(({ copia, texto, ...x }) => x) };
    const salva = () => db.prepare(`UPDATE pagamentos SET situacao = 'registrado', feito = ?, quem = ? WHERE id = ?`).run(JSON.stringify(feito), ctx.usuario, id);
    salva(); const avisos = [], demandas = [];
    for (const [i, x] of r.entries()) if (x.aprovou) {
      try { feito.orcamentos[i].demanda = await criarDemanda(x.copia, ctx.usuario); salva(); demandas.push(feito.orcamentos[i].demanda.numero); }
      catch (e) {
        console.warn('[aria] demanda:', e.message); feito.orcamentos[i].aprovou = false; salva();
        // Orçamento aprovado sem demanda some da rotina: volta a aprovação e avisa. O pagamento fica.
        const voltou = await gravador.alterar('orcamentos', (l) => { const o = l.find((z) => String(z.id) === x.id); if (!o) return undefined; Object.assign(o, { status: x.antes.status || 'Pendente', dataAprovacao: x.antes.dataAprovacao, aprovadoPor: x.antes.aprovadoPor }); return true; }).catch(() => false);
        avisos.push(voltou ? `O pagamento do ${x.numero} foi registrado, mas a aprovação falhou. Aprove pelo Gestão.` : `Atenção: o ${x.numero} ficou aprovado sem demanda. Confira no Gestão.`);
      }
    }
    dados.esquecer();
    return { registrado: r.map((x, i) => ({ orcamento: x.numero, pagamento: x.texto, ...(x.aprovou && feito.orcamentos[i].demanda ? { aprovado: true, demanda_criada: feito.orcamentos[i].demanda.numero } : { aprovado: x.antes.status === 'Aprovado' ? 'já estava' : false }) })),
      cliente: r[0].copia.clienteNome, valor: reais(p.valor), data: R.br(p.data), ...(banco ? { banco } : {}), ...(demandas.length ? { falta: 'delegar a demanda a um operador, no Controle de Demandas' } : {}), ...(avisos.length ? { avisos } : {}), pode_desfazer: `pagamento ${id}`, ainda_na_lista: quantosDepois() };
  });
  let fim = null; // motivo de não ter gravado (preenchido dentro da gravação, que pode rodar mais de uma vez)
  const quantosDepois = () => db.prepare(`SELECT COUNT(*) n FROM pagamentos WHERE situacao = 'novo'`).get().n;

  async function criarDemanda(o, quem) {
    const id = `${agora()}${Math.random().toString(36).slice(2, 8)}`;
    return gravador.alterar('demandas', (l) => {
      const ja = l.find((d) => String(d.id) === id || String(d.orcamentoId) === String(o.id)); if (ja) return { id: String(ja.id), numero: ja.numero };
      const nums = l.map((d) => parseInt(String(d.numero || '').replace('D', ''), 10)).filter((n) => !isNaN(n));
      const numero = `D${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`;
      l.push({ id, numero, orcamentoId: o.id, orcamentoNumero: o.numero || '—', orcamentoData: o.data || hoje(), clienteId: o.clienteId, clienteNome: o.clienteNome, itens: o.itens,
        desconto: o.desconto || 0, total: o.total, status: 'Aguardando Delegação', operador: null, dataCriacao: hoje(), criadoPor: quem, dataDelegacao: null, delegadoPor: null });
      return { id, numero };
    }, { mais: 1 });
  }

  // ---------- Desfazer ----------
  const desfazer = (id, ctx) => umPorVez(async () => {
    const p = id ? st.get(id) : db.prepare(`SELECT * FROM pagamentos WHERE situacao = 'registrado' AND quem = ? ORDER BY id DESC`).get(ctx.usuario);
    if (!p || p.situacao !== 'registrado') return { erro: 'Não há registro de pagamento meu para desfazer.' };
    const f = JSON.parse(p.feito), salva = (s = 'registrado') => db.prepare('UPDATE pagamentos SET situacao = ?, feito = ? WHERE id = ?').run(s, JSON.stringify(f), p.id);
    const atual = new Map(dados.lista('orcamentos').map((o) => [String(o.id), o]));
    const mudou = f.orcamentos.find((x) => !atual.has(x.id) || JSON.stringify(atual.get(x.id).pagamento) !== x.depois);
    if (mudou) return { erro: `O pagamento do ${mudou.numero} foi alterado no Gestão depois. Ajuste por lá.` };
    for (const x of f.orcamentos) if (x.demanda) {
      if (dados.lista('processos').some((q) => String(q.demandaId) === x.demanda.id)) return { erro: `A demanda ${x.demanda.numero} já tem processo aberto. Não dá para desfazer por aqui.` };
      const r = await gravador.alterar('demandas', (l) => { const i = l.findIndex((d) => String(d.id) === x.demanda.id); if (i < 0) return 'ok'; if (l[i].status !== 'Aguardando Delegação') return undefined; l.splice(i, 1); return 'ok'; }, { mais: -1 });
      if (!r) return { erro: `A demanda ${x.demanda.numero} já foi delegada. Desfaça pelo Gestão.` };
      delete x.demanda; salva();
    }
    const r = await gravador.alterar('orcamentos', (l) => {
      for (const x of f.orcamentos) {
        const o = l.find((z) => String(z.id) === x.id); if (!o || JSON.stringify(o.pagamento) !== x.depois) return undefined;
        if (x.antes.pagamento) o.pagamento = x.antes.pagamento; else delete o.pagamento;
        if (x.aprovou) Object.assign(o, { status: x.antes.status || 'Pendente', dataAprovacao: x.antes.dataAprovacao, aprovadoPor: x.antes.aprovadoPor });
      }
      return true;
    });
    if (!r) return { erro: 'O orçamento foi alterado no Gestão agora há pouco. Ajuste por lá.' };
    f.orcamentos = []; salva('novo'); dados.esquecer();
    return { desfeito: `${reais(p.valor)} de ${R.br(p.data)}`, resultado: 'Tirei o pagamento, a aprovação e a demanda que eu tinha criado. O comprovante voltou para a lista.' };
  });

  // ---------- Aviso no sino (Gestão), sem Claude ----------
  async function avisar() {
    const fila = db.prepare(`SELECT * FROM pagamentos WHERE avisar = 1 LIMIT 20`).all(); if (!fila.length) return 0;
    await dados.atualizar();
    const pronto = () => { for (const p of fila) db.prepare('UPDATE pagamentos SET avisar = 0 WHERE id = ?').run(p.id); };
    // Se ele já viu na conversa, não precisa do sino
    const l = fila.filter((p) => p.situacao === 'novo' && !p.mostrado).map((p) => ({ p, c: conferir(p) })).filter((x) => !x.c.resolvido);
    if (!l.length) { pronto(); return 0; }
    const novas = l.flatMap(({ p, c }) => AVISADOS.map((usuario) => ({ id: agora().toString(36) + Math.random().toString(36).slice(2, 7), usuario, tipo: 'pagamento_recebido', titulo: 'Pagamento recebido',
      mensagem: `${nomeDe(p.cliente_id) || p.pagador || 'Cliente não identificado'} enviou ${p.agendado ? 'um agendamento' : 'comprovante'} de ${reais(p.valor)}${p.banco ? ` (${p.banco})` : ''} de ${R.br(p.data)}: ${c.sugestao ? c.sugestao.texto.split(/[.:] (?:diferença|Pergunte)/)[0] : 'não há orçamento em aberto'}. Peça à Aria para registrar.`,
      clienteId: p.cliente_id || null, clienteNome: nomeDe(p.cliente_id) || '', processoId: null, demandaId: null, chaveUnica: `pagamento_${p.hash.slice(0, 20)}_${usuario}`, data: hoje(), criadaEm: new Date(agora()).toISOString(), lida: false, dataLeitura: null })));
    await gravador.alterar('notificacoes', (n) => { const ja = new Set(n.map((x) => x.chaveUnica)); const ins = novas.filter((x) => !ja.has(x.chaveUnica)); if (!ins.length) return undefined; n.push(...ins); return ins.length; }, { mais: novas.length });
    pronto(); return l.length;
  }

  return { anotar, listar, registrar, desfazer, avisar, quantos, novos };
}
module.exports = { criarPagamentos, BANCOS, comDesconto, maisMeses, reais };
