// Do comprovante lido até o orçamento pago e aprovado, com dados inventados.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { abrirBanco } = require('../banco');
const { criarDados } = require('../dados');
const { criarGravador } = require('../documentos/gravar');
const { criarPagamentos, comDesconto, maisMeses, reais } = require('../pagamentos');
const R = require('../documentos/regras');
const { falsoOneDrive } = require('./falso-onedrive');

const H = R.hojeISO(), dia = (n) => R.somarDias(H, n);
const CLI = [{ id: 1, Title: 'Fulano de Tal' }, { id: 2, Title: 'Beltrana de Souza' }];
const orc = (id, total, x = {}) => ({ id: `o${id}`, numero: `O${String(id).padStart(3, '0')}`, clienteId: 1, clienteNome: 'Fulano de Tal', data: dia(-5), itens: [{ tipo: 'Guia de Tráfego', qtd: 1, valor: total }], total, status: 'Pendente', dataAprovacao: null, aprovadoPor: null, ...x });
const DEM = [{ id: 'd1', numero: 'D066', orcamentoId: 'zz', status: 'Concluída' }];

function montar(ctx, orcamentos, d = {}) {
  const g = falsoOneDrive({ clientes: CLI, processos: [], demandas: DEM, orcamentos, documentos: [], armas: [], notificacoes: [{ id: 'n', usuario: 'Priscila', chaveUnica: 'x' }], ...d });
  const db = abrirBanco(':memory:'), pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-pg-')); ctx.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const dados = criarDados({ graph: g, pasta }), pg = criarPagamentos({ db, dados, gravador: criarGravador({ db, graph: g, pausa: 1 }) }); let n = 0, ped = 0;
  const t = { g, db, pg, dados,
    chega: (valor, x = {}, cli = CLI[0], chegou = H) => { n++; return pg.anotar({ cliente: cli, item: { id: `i${n}`, name: `c${n}.pdf` }, hash: x.hash || `hash${n}`, chegou, leitura: { tipo: 'comprovante_pagamento', pagamento: { valor, data: H, para_nos: true, banco: 'Sicredi PJ', conta: 'PJ', pagador: 'Fulano De Tal', id: null, agendado: false, ...x } } }); },
    ver: async (c) => { dados.esquecer(); await dados.atualizar(); return pg.listar({ clienteId: c, pedidoId: `p${++ped}` }); },
    faz: async (id, op, quem = 'Matheus') => { dados.esquecer(); await dados.atualizar(); return pg.registrar(id, op, { usuario: quem, pedidoId: `p${++ped}` }); },
    desfaz: async (id) => { dados.esquecer(); await dados.atualizar(); return pg.desfazer(id, { usuario: 'Matheus' }); },
    orc: (k) => g.ler('orcamentos').find((o) => o.id === `o${k}`) };
  return t;
}

test('contas iguais às do Gestão', () => {
  assert.equal(comDesconto({ total: 352 }), 334.4); assert.equal(comDesconto({ total: 300, creditoHaver: 100 }), 280);
  assert.equal(maisMeses('2026-10-31', 1), '2026-11-30'); assert.equal(maisMeses('2026-11-30', 3), '2027-02-28'); assert.equal(reais(1669.5), 'R$ 1.669,50');
});

test('à vista com 5%: sugere, só grava depois da resposta, aprova, cria a demanda e desfaz', async (ctx) => {
  const t = montar(ctx, [orc(48, 352), orc(49, 900)]), antes = t.g.ler('orcamentos'), id = t.chega(334.4);
  assert.match((await t.faz(id, { acao: 'avista_5', orcamentos: ['O048'] })).ainda_nao, /Nada foi gravado/); assert.deepEqual(t.g.ler('orcamentos'), antes, 'sem mostrar antes, não grava');
  const l = await t.ver(); assert.equal(l.total, 1); assert.match(l.pagamentos[0].sugestao, /bate com o O048 à vista com 5%/); assert.equal(l.pagamentos[0].banco, 'Sicredi PJ');
  const r = await t.faz(id, { acao: 'avista_5', orcamentos: ['O048'] });
  assert.deepEqual(r.registrado, [{ orcamento: 'O048', pagamento: 'à vista com 5% de desconto, R$ 334,40', aprovado: true, demanda_criada: 'D067' }]);
  assert.deepEqual(t.orc(48).pagamento, { modalidade: 'avista', desconto5: true, valorPago: 334.4, dataPagamento: H, formaPagamento: 'Pix', banco: 'Sicredi PJ' });
  assert.equal(t.orc(48).status, 'Aprovado'); assert.equal(t.orc(48).aprovadoPor, 'Matheus'); assert.equal(t.orc(48).dataAprovacao, H); assert.deepEqual(t.orc(49), antes[1]);
  const d = t.g.ler('demandas').at(-1); assert.deepEqual([d.numero, d.orcamentoId, d.orcamentoNumero, d.status, d.total, d.operador], ['D067', 'o48', 'O048', 'Aguardando Delegação', 352, null]);
  assert.equal((await t.ver()).total, undefined); assert.match((await t.faz(id, { acao: 'avista_5', orcamentos: ['O048'] })).erro, /já está registrado/);
  assert.ok((await t.desfaz()).desfeito); assert.deepEqual(t.g.ler('orcamentos'), antes); assert.deepEqual(t.g.ler('demandas'), DEM); assert.equal((await t.ver()).total, 1, 'voltou para a lista');
});

test('valor que não fecha: pergunta; aceita como integral, entrada ou 1ª parcela', async (ctx) => {
  const t = montar(ctx, [orc(1, 1000)]); let id = t.chega(400);
  const l = await t.ver(); assert.match(l.pagamentos[0].sugestao, /não fecha.*parcelado.*integral/); assert.equal(l.pagamentos[0].como_registrar.acao, 'depende da resposta');
  assert.match((await t.faz(id, { acao: 'avista_5', orcamentos: ['O001'] })).erro, /não fecha: seriam R\$ 950,00/); assert.equal(t.orc(1).status, 'Pendente');
  assert.match((await t.faz(id, { acao: 'parcelado', orcamentos: ['O001'], vezes: 2 })).erro, /500,00/); assert.match((await t.faz(id, { acao: 'parcelado', entrada: true, orcamentos: ['O001'], vezes: 2 })).erro, /vencimento/);
  await t.faz(id, { acao: 'parcelado', entrada: true, orcamentos: ['O001'], vezes: 2, vencimento: dia(30) });
  assert.deepEqual([t.orc(1).pagamento.valorEntrada, t.orc(1).pagamento.valorParcela, t.orc(1).pagamento.parcelas.map((p) => p.pago)], [400, 300, [false, false]]);
  await t.desfaz(id); await t.ver(); await t.faz(id, { acao: 'integral', orcamentos: ['O001'] });
  assert.deepEqual([t.orc(1).pagamento.modalidade, t.orc(1).pagamento.valorPago, t.orc(1).pagamento.desconto5, t.orc(1).status], ['avista', 400, false, 'Aprovado']);
  const t2 = montar(ctx, [orc(1, 1000)]); id = t2.chega(500);
  assert.match((await t2.ver()).pagamentos[0].sugestao, /1ª de 2 parcelas/); await t2.faz(id, { acao: 'parcelado', orcamentos: ['O001'], vezes: 2 });
  assert.deepEqual(t2.orc(1).pagamento.parcelas, [{ valor: 500, dataVencimento: H, pago: true, dataPagamento: H }, { valor: 500, dataVencimento: maisMeses(H, 1), pago: false, dataPagamento: null }]);
  // a 2ª parcela chega: reconhece e dá baixa, sem mexer na aprovação
  const id2 = t2.chega(500, { data: dia(1) }); assert.match((await t2.ver()).pagamentos[0].sugestao, /2ª parcela/);
  assert.equal((await t2.faz(id2, { acao: 'parcela', orcamentos: ['O001'] })).registrado[0].aprovado, 'já estava'); assert.ok(t2.orc(1).pagamento.parcelas.every((p) => p.pago)); assert.equal(t2.g.ler('demandas').length, 2);
  await t2.desfaz(id2); assert.equal(t2.orc(1).pagamento.parcelas[1].pago, false); assert.equal(t2.orc(1).status, 'Aprovado');
});

test('soma de dois orçamentos, valor arredondado, dois iguais e pagamento de outra pessoa', async (ctx) => {
  let t = montar(ctx, [orc(1, 200), orc(2, 400)]), id = t.chega(570);
  assert.match((await t.ver()).pagamentos[0].sugestao, /soma de O001 e O002/); const r = await t.faz(id, { acao: 'avista_5', orcamentos: ['O001', 'O002'] });
  assert.deepEqual(r.registrado.map((x) => x.demanda_criada), ['D067', 'D068']); assert.equal(t.orc(2).pagamento.valorPago, 380); await t.desfaz(id); assert.equal(t.g.ler('demandas').length, 1);
  t = montar(ctx, [orc(1, 352)]); t.chega(334); assert.match((await t.ver()).pagamentos[0].sugestao, /quase.*0,40.*Pergunte/);
  t = montar(ctx, [orc(1, 352), orc(2, 352)]); t.chega(334.4); assert.match((await t.ver()).pagamentos[0].sugestao, /mais de um orçamento: O001, O002/);
  t = montar(ctx, [orc(7, 352, { clienteId: 2, clienteNome: 'Beltrana de Souza' })]); id = t.chega(334.4, { pagador: 'Beltrana De Souza' });
  const p = (await t.ver()).pagamentos[0]; assert.equal(p.orcamento_de_outro_cliente, 'Beltrana de Souza');
  assert.match((await t.faz(id, { acao: 'avista_5', orcamentos: ['O007'] })).erro, /é de Beltrana/); assert.ok((await t.faz(id, { acao: 'avista_5', orcamentos: ['O007'], outro_cliente: true })).registrado);
});

test('o que não entra: gasto nosso, repetido, antigo, já lançado à mão, rejeitado e agendamento', async (ctx) => {
  const pago = orc(3, 100, { status: 'Aprovado', pagamento: { modalidade: 'avista', desconto5: true, valorPago: 95, dataPagamento: dia(-1), formaPagamento: 'Pix', banco: 'Sicredi PF' } });
  const t = montar(ctx, [orc(1, 352), pago, orc(4, 800, { status: 'Rejeitado' })]);
  assert.equal(t.chega(50, { para_nos: false }), null); assert.ok(t.chega(334.4, { hash: 'h', id: 'e1' })); assert.equal(t.chega(334.4, { hash: 'h' }), null); assert.equal(t.chega(334.4, { id: 'e1' }), null);
  assert.equal(t.chega(10, { data: dia(-90) }), null); t.chega(95); const ag = t.chega(760, { agendado: true, data: dia(2) }); t.chega(33, { data: dia(-20) });
  const l = await t.ver(); assert.deepEqual(l.pagamentos.map((p) => p.valor), ['R$ 334,40', 'R$ 760,00', 'R$ 33,00']); assert.match(l.pagamentos[1].agendamento, /agendamento/); assert.ok(!/O004/.test(JSON.stringify(l)));
  assert.match((await t.faz(ag, { acao: 'integral', orcamentos: ['O001'] })).erro, /agendamento/); assert.ok((await t.faz(ag, { acao: 'ignorar' })).ignorado); assert.equal((await t.ver()).total, 2);
  const sb = t.chega(200, { banco: null }); await t.ver(); assert.match((await t.faz(sb, { acao: 'integral', orcamentos: ['O001'] })).erro, /Pergunte em qual caiu/);
});

test('ninguém perde nada: gravação no meio é reaplicada; demanda que falha devolve a aprovação; mexeu depois, não desfaz', async (ctx) => {
  const t = montar(ctx, [orc(1, 352)]), id = t.chega(334.4); await t.ver();
  const gravar = t.g.gravarSeIgual; let vez = 0;
  t.g.gravarSeIgual = async (k, v, ver, m) => { if (k === 'orcamentos' && !vez++) t.g.salvar('orcamentos', [...t.g.ler('orcamentos'), orc(2, 50)]); if (k === 'demandas') throw new Error('fora do ar'); return gravar(k, v, ver, m); };
  const r = await t.faz(id, { acao: 'avista_5', orcamentos: ['O001'] });
  assert.match(r.avisos[0], /aprovação falhou/); assert.equal(r.registrado[0].aprovado, false); assert.equal(t.orc(1).status, 'Pendente'); assert.equal(t.orc(1).pagamento.valorPago, 334.4); assert.ok(t.orc(2), 'o orçamento criado por outra pessoa continua');
  t.g.salvar('orcamentos', t.g.ler('orcamentos').map((o) => (o.id === 'o1' ? { ...o, pagamento: { ...o.pagamento, banco: 'Cresol PJ' } } : o)));
  assert.match((await t.desfaz(id)).erro, /alterado no Gestão/); assert.equal(t.orc(1).pagamento.banco, 'Cresol PJ');
  // demanda já delegada também não volta
  const u = montar(ctx, [orc(1, 352)]), k = u.chega(334.4); await u.ver(); await u.faz(k, { acao: 'avista_5', orcamentos: ['O001'] });
  u.g.salvar('demandas', u.g.ler('demandas').map((d) => ({ ...d, status: 'Em andamento' }))); assert.match((await u.desfaz(k)).erro, /delegada/); assert.equal(u.orc(1).status, 'Aprovado');
});

test('sino: avisa Matheus e Simone uma vez, só do que acabou de chegar', async (ctx) => {
  const t = montar(ctx, [orc(1, 352)]); t.chega(334.4); t.chega(77, {}, CLI[0], dia(-10));
  assert.equal(await t.pg.avisar(), 1); assert.equal(await t.pg.avisar(), 0);
  const n = t.g.ler('notificacoes').slice(1); assert.deepEqual(n.map((x) => x.usuario), ['Matheus', 'Simone']); assert.match(n[0].mensagem, /Fulano de Tal enviou comprovante de R\$ 334,40 \(Sicredi PJ\).*bate com o O001/); assert.equal(n[0].lida, false); assert.equal(n[0].clienteId, '1');
});
