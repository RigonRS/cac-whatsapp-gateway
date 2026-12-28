// Organização de documentos do começo ao fim, com pastas, leitura e Claude de mentira.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { abrirBanco } = require('../banco');
const { criarDados } = require('../dados');
const { criarGravador } = require('../documentos/gravar');
const { criarDocumentos } = require('../documentos/documentos');
const { criarArrumador } = require('../documentos/arrumar');
const { criarOlhar } = require('../documentos/olhar');
const { criarGastos } = require('../gastos');
const R = require('../documentos/regras');
const { falsoOneDrive } = require('./falso-onedrive');

const H = R.hojeISO(), dia = (n) => R.somarDias(H, n), val = (d) => d.split('-').reverse().join('-');
const FULANO = { id: 1, Title: 'Fulano de Tal da Silva', CPF: '11111111111', Endereco1: 'Rua das Flores', Numero1: '10', CEP1: '99700-123' };
const chk = (...n) => JSON.stringify(n.map((x) => (typeof x === 'string' ? { nome: x, concluido: false } : x)));
const proc = (id, tipo, itens, extra) => ({ id, ClienteId: 1, TipoProcesso: tipo, Status: 'Aguardando Documentos', ChecklistJSON: chk(...itens), HistoricoStatus: '[]', ...extra });

// O "conteúdo" do arquivo de mentira já é a leitura do script (e a visão do Claude, se precisar).
const base = { formato: 'texto', paginas: 1, certo: true, emissao: '', emissao_certa: true, validade: '', cpfs: ['11111111111'], texto: 'Fulano de Tal da Silva', assinaturas: [] };
const doc = (tipo, x = {}, visao) => JSON.stringify({ l: { ...base, tipo, ...x }, visao, sal: x.sal });
const PSI = (d = 100) => doc('psicologica', { validade: dia(d), emissao: dia(d - 365) });
const TIPO = 'Inclusão de Atividade';
const V = { tipo: 'outro', nome: 'Fulano de Tal da Silva', cpf: '', emissao: '', validade: '', assinatura: 'nenhuma', assinante: '', legivel: true, varios: false, confianca: 'alta', observacao: '' };

function montar(ctx, d) {
  const g = falsoOneDrive({ clientes: [FULANO], processos: [], demandas: [], orcamentos: [], documentos: [], armas: [], ...d });
  g.pasta(FULANO.Title);
  const db = abrirBanco(':memory:'), pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-doc-'));
  ctx.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const dados = criarDados({ graph: g, pasta }), visoes = new Map(), lidos = new Map(), olhados = [];
  const leitor = { LEGIVEL: /\.(pdf|jpe?g|png|heic|docx?)$/i,
    ler: async (b) => { const x = JSON.parse(b), hash = crypto.createHash('sha256').update(b).digest('hex'); lidos.set(hash, x.l); return { hash, leitura: x.l, visao: visoes.get(hash) || null }; },
    VERSAO: 't', jaLido: (h) => (lidos.has(h) ? { hash: h, leitura: lidos.get(h), visao: visoes.get(h) || null } : null),
    guardarVisao: (h, v) => visoes.set(h, v), imagens: async (b) => [{ base64: '', largura: 10, altura: 10, visao: JSON.parse(b).visao }], paraPdf: async (b) => Buffer.concat([Buffer.from('PDF'), b]) };
  const olhar = { olhar: async ({ imagens, pedidoId }) => { assert.ok(pedidoId); olhados.push(1); return imagens[0].visao ? { visao: { ...V, ...imagens[0].visao } } : { motivo: 'o Claude não conseguiu ler' }; } };
  const gravador = criarGravador({ db, graph: g, pausa: 1 });
  const arrumador = criarArrumador({ db, graph: g, dados, leitor, pausa: 0 });
  const nova = () => criarDocumentos({ db, graph: g, dados, leitor, olhar, gravador, arrumador });
  const docs = nova(), evs = [], ctl = new AbortController();
  const c = { usuario: 'Matheus', pedidoId: 'p1', sinal: ctl.signal, avisar: (e, x) => evs.push([e, x]) };
  return { g, db, dados, arrumador, docs, evs, c, ctl, olhados, nova,
    organizar: async (op = {}) => { await dados.atualizar(); return docs.organizar(FULANO, op, c); },
    decidir: async (n, op) => { dados.esquecer(); await dados.atualizar(); return docs.decidir(n, op, () => FULANO, c); },
    proc: (id) => g.ler('processos').find((p) => p.id === id), itens: (id) => JSON.parse(g.ler('processos').find((p) => p.id === id).ChecklistJSON).filter((i) => i.concluido).map((i) => i.nome),
    pastas: () => g.arvore(g.pasta(FULANO.Title).id).filter((x) => !x.startsWith('Recebidos')) };
}

test('processo aberto: pasta, nome com posição e validade, checklist, status e desfazer', async (ctx) => {
  const t = montar(ctx, { demandas: [{ id: 7, numero: 'D066', clienteId: 1, itens: [{ tipo: 'Renovação de CRAF', qtd: 1 }] }],
    processos: [proc(10, 'Renovação de CRAF', ['Avaliação Psicológica', 'Certidão Federal'], { demandaId: 7, demandaNumero: 'D066' }), { id: 99, ClienteId: 2, TipoProcesso: 'X', Status: 'Parado', ChecklistJSON: '[]' }] });
  t.g.receber(FULANO.Title, 'doc1.pdf', PSI()); t.g.receber(FULANO.Title, 'doc2.pdf', doc('certidao_federal', { emissao: dia(-3) }));
  const r = await t.organizar();
  assert.equal(r.organizados.length, 2); assert.equal(t.olhados.length, 0, 'script resolveu: nada de Claude');
  assert.deepEqual(t.pastas(), ['Renovação de CRAF - D066', `Renovação de CRAF - D066/1 - Avaliação Psicológica Val ${val(dia(100))}.pdf`, `Renovação de CRAF - D066/2 - Certidão Federal Val ${val(dia(27))}.pdf`]);
  assert.equal(t.proc(10).Status, 'A Protocolar'); assert.equal(r.checklist_marcado[0].status_novo, 'A Protocolar');
  const h = JSON.parse(t.proc(10).HistoricoStatus); assert.equal(h.at(-1).usuario, 'Aria (pedido de Matheus)');
  assert.equal(t.g.arvore().filter((x) => /Recebidos Whatsapp\/doc/.test(x)).length, 2, 'originais continuam');
  const ev = t.evs.find((e) => e[0] === 'organizacao')[1]; assert.equal(ev.pastas[0].nome, 'Renovação de CRAF - D066');
  assert.equal((await t.organizar()).resultado, 'Nenhum documento novo para conferir.');
  const z = await t.docs.desfazer(ev.acao, 'Matheus');
  assert.equal(z.retirados, 2); assert.deepEqual(t.pastas(), []); assert.deepEqual(t.itens(10), []); assert.equal(t.proc(10).Status, 'Aguardando Documentos');
  assert.match((await t.docs.desfazer(ev.acao, 'Matheus')).erro, /já foi desfeita/);
  // desfeito não volta a ser organizado sozinho
  const r2 = await t.organizar(); assert.equal(r2.organizados, 'nenhum'); assert.equal(r2.duvidas.length, 2);
  const d = await t.decidir(r2.duvidas[0].documento, { destino: 'D066' }); assert.equal(d.organizados.length, 1);
});

test('só conferir: não grava, não cria, não registra', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica'])] });
  t.g.receber(FULANO.Title, 'a.pdf', PSI()); const antes = JSON.stringify([...t.g.json]);
  const r = await t.organizar({ soConferir: true });
  assert.equal(r.prontos_para_organizar.length, 1); assert.deepEqual(t.pastas(), []); assert.equal(JSON.stringify([...t.g.json]), antes);
  assert.equal(t.db.prepare('SELECT COUNT(*) n FROM acoes').get().n, 0); assert.equal((await t.organizar()).organizados.length, 1);
});

test('dúvidas: vencido, de outra pessoa, sem assinatura, assinado por outro, word, desconhecido, repetido, foto comum', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'Certidão Federal', 'Anexo C', 'DSA', 'Comprovante de Ocupação'])] });
  const rec = (n, c) => t.g.receber(FULANO.Title, n, c);
  rec('venc.pdf', PSI(-2)); rec('outro.pdf', doc('certidao_federal', { emissao: dia(-1), cpfs: ['22222222222'], texto: 'Certidão em nome de Beltrano Souza Pereira. '.repeat(9) }));
  rec('semass.pdf', doc('anexo_c', { emissao: dia(-1) }, { tipo: 'anexo_c', emissao: dia(-1) }));
  rec('assoutro.pdf', doc('dsa', { emissao: dia(-1), assinaturas: [{ nome: 'BELTRANO SOUZA PEREIRA', cpf: '22222222222', data: dia(-1) }] }));
  rec('x.docx', JSON.stringify({ l: { ...base, formato: 'word', certo: false, tipo: null } }));
  rec('nada.pdf', JSON.stringify({ l: { ...base, certo: false, tipo: null } })); rec('foto.jpg', JSON.stringify({ l: { ...base, formato: 'foto', certo: false, tipo: null }, visao: { tipo: 'nao_documento' } }));
  rec('venc copia.pdf', PSI(-2));
  const r = await t.organizar(), p = Object.fromEntries(r.duvidas.map((d) => [d.arquivo.replace(' copia', ''), d.problema]));
  assert.match(p['venc.pdf'], /venceu em/); assert.match(p['outro.pdf'], /outra pessoa/); assert.match(p['semass.pdf'], /não tem assinatura digital/); assert.match(p['assoutro.pdf'], /assinado por BELTRANO/);
  assert.match(p['x.docx'], /Word/); assert.deepEqual(r.nao_identificados.map((d) => d.arquivo).sort(), ['Não identificado - foto.jpg', 'nada.pdf']); assert.equal(t.olhados.length, 0, 'nunca gasta sem pedirem'); assert.equal(r.arquivos_repetidos, 1);
  assert.deepEqual(t.pastas(), []); assert.deepEqual(t.itens(10), []);
  // decisão: sem "mesmo assim" não passa; com, passa e guarda
  const id = r.duvidas.find((d) => /venc/.test(d.arquivo)).documento;
  assert.ok((await t.decidir(id, {})).nao_organizado); const ok = await t.decidir(id, { mesmoAssim: true });
  assert.match(ok.usado_mesmo_assim, /venceu/); assert.deepEqual(t.itens(10), ['Avaliação Psicológica']);
  const w = r.duvidas.find((d) => d.arquivo === 'x.docx').documento; assert.ok((await t.decidir(w, { mesmoAssim: true, tipo: 'ocupacao' })).nao_organizado, 'Word nunca vira .pdf');
  const n = r.nao_identificados.find((d) => d.arquivo === 'nada.pdf').documento; assert.equal((await t.decidir(n, { ignorar: true })).ignorado, 'nada.pdf');
  assert.equal((await t.organizar()).nao_identificados.length, 1);
  const o = await t.organizar({ olhar: true }); assert.ok(t.olhados.length >= 1); assert.equal(o.desprezados, 1, 'mandou olhar: era foto comum');
});

test('foto de CNH: só com ordem o Claude olha, vira PDF; serve para vários processos', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Documento de Identificação', 'X']), proc(11, 'Apostilamento', ['Requerimento', 'Documento de Identificação'])] });
  t.g.receber(FULANO.Title, 'IMG.jpg', JSON.stringify({ l: { ...base, formato: 'foto', certo: false, tipo: null, texto: '', cpfs: [] }, visao: { tipo: 'identidade', validade: '2031-05-20' } }));
  assert.equal((await t.organizar()).nao_identificados.length, 1); assert.equal(t.olhados.length, 0);
  const r = await t.organizar({ olhar: true }); assert.equal(t.olhados.length, 1); assert.equal(r.organizados[0].virou.length, 2);
  assert.ok(t.pastas().includes('Apostilamento/2 - Documento de Identificação Val 20-05-2031.pdf')); assert.deepEqual(t.itens(10), ['Documento de Identificação']); assert.deepEqual(t.itens(11), ['Documento de Identificação']);
  const arq = [...t.g.itens.values()].find((i) => i.name.startsWith('1 - Documento')); assert.equal(arq.buf.subarray(0, 3).toString(), 'PDF');
});

test('CRAF: de outra arma vira dúvida; dois processos vira dúvida; várias armas não dá baixa', async (ctx) => {
  const P = (id, tipo, armas) => proc(id, tipo, ['CRAF'], { DadosEspecificosJSON: JSON.stringify({ armaIds: armas }) }), txt = (s) => ({ validade: dia(500), texto: `Fulano de Tal da Silva CRAF número de série ${s} `.repeat(4) });
  const armas = [{ id: 5, NumeroSerie: 'ABC1234' }, { id: 6, NumeroSerie: 'XYZ9876' }];
  let t = montar(ctx, { armas, processos: [P(10, 'Guia de Tráfego', ['5|Atirador'])] }); t.g.receber(FULANO.Title, 'c.pdf', doc('craf', txt('XYZ9876')));
  assert.match((await t.organizar()).duvidas[0].problema, /número de série/);
  t = montar(ctx, { armas, processos: [P(10, 'Guia de Tráfego', [5]), P(11, 'Apostilamento', [6])] }); t.g.receber(FULANO.Title, 'c.pdf', doc('craf', txt('XYZ9876')));
  const r = await t.organizar(); assert.match(r.duvidas[0].problema, /mais de um processo/); assert.equal(r.duvidas[0].opcoes.length, 2);
  await t.decidir(r.duvidas[0].documento, { destino: r.duvidas[0].opcoes[1].destino }); assert.deepEqual(t.itens(11), ['CRAF']); assert.deepEqual(t.itens(10), []);
  t = montar(ctx, { armas, processos: [P(10, 'Guia de Tráfego', [5, 6])] }); t.g.receber(FULANO.Title, 'c.pdf', doc('craf', txt('ABC1234')));
  const m = await t.organizar(); assert.equal(m.organizados.length, 1); assert.match(m.avisos.join(), /2 armas/); assert.deepEqual(t.itens(10), []);
});

test('orçamento → aprovado → processo aberto: pasta troca O por D e o checklist é marcado depois', async (ctx) => {

  const t = montar(ctx, { orcamentos: [{ id: 48, numero: 'O048', clienteId: 1, status: 'Pendente', itens: [{ tipo: TIPO, qtd: 1 }] }], processos: [{ id: 99, ClienteId: 2, Status: 'Parado', ChecklistJSON: '[]' }] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); const r = await t.organizar();
  
  assert.match(r.avisos[0], /O048.*não foi aprovado/); assert.ok(t.pastas().includes('Inclusão de Atividade - O048')); assert.equal(await t.docs.acompanhar(), 0);
  t.g.salvar('orcamentos', [{ ...t.g.ler('orcamentos')[0], status: 'Aprovado' }]); t.g.salvar('demandas', [{ id: 7, numero: 'D071', orcamentoId: 48, clienteId: 1, itens: [{ tipo: TIPO, qtd: 1 }] }]);
  t.dados.esquecer(); await t.docs.acompanhar(); assert.ok(t.pastas().includes('Inclusão de Atividade - D071'), t.pastas().join());
  const nomeItem = t.db.prepare('SELECT item FROM entregas').get().item, original = require('../documentos/checklists-padrao.json'), listas = [original[TIPO]].flatMap((x) => (Array.isArray(x) ? [x] : Object.values(x))).find((l) => l.some((i) => R.chave(i) === nomeItem));
  t.g.salvar('processos', [...t.g.ler('processos'), proc(10, TIPO, listas, { demandaId: 7, demandaNumero: 'D071', Status: 'Parado' })]);
  t.dados.esquecer(); assert.equal(await t.docs.acompanhar(), 1); assert.equal(t.itens(10).length, 1); assert.equal(t.proc(10).Status, 'Aguardando Documentos');
  await t.docs.desfazer(1, 'Matheus'); assert.deepEqual(t.itens(10), []); assert.deepEqual(t.pastas(), []);
});

test('demanda sem processo aberto avisa; sem nada em aberto pergunta', async (ctx) => {
  let t = montar(ctx, { demandas: [{ id: 7, numero: 'D066', clienteId: 1, itens: [{ tipo: TIPO, qtd: 1 }] }] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); assert.match((await t.organizar()).avisos[0], /D066 ainda não teve o processo/);
  t = montar(ctx, {}); t.g.receber(FULANO.Title, 'psi.pdf', PSI()); const r = await t.organizar();
  assert.equal(r.recebidos_que_nenhum_checklist_pede.length, 1); assert.equal(r.duvidas, undefined); assert.deepEqual(t.pastas(), []);
  // o processo abre depois: aí o documento serve
  t.g.salvar('processos', [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica'])]); t.dados.esquecer(); assert.equal((await t.organizar()).organizados.length, 1);
});

test('CTF + SIMAF no mesmo item: só dá baixa quando os dois chegam', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['CTF + SIMAF', 'X'])] });
  t.g.receber(FULANO.Title, 'ctf.pdf', doc('ctf', { validade: dia(60) })); await t.organizar(); assert.deepEqual(t.itens(10), []);
  t.g.receber(FULANO.Title, 'simaf.pdf', doc('simaf', { validade: dia(60) })); await t.organizar(); assert.deepEqual(t.itens(10), ['CTF + SIMAF']);
  assert.equal(t.pastas().filter((x) => /CTF \+ SIMAF - (CTF|SIMAF)/.test(x)).length, 2);
});

test('gravação ao mesmo tempo: a mudança do colega não se perde', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'X']), proc(11, 'Outro', ['Y'], { ClienteId: 2 })] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI());
  t.g.antesDeGravar = () => t.g.salvar('processos', t.g.ler('processos').map((p) => (p.id === 11 ? { ...p, Status: 'Deferido' } : p)));
  await t.organizar(); assert.ok(t.g.conflitos >= 1); assert.equal(t.proc(11).Status, 'Deferido'); assert.deepEqual(t.itens(10), ['Avaliação Psicológica']);
});

test('gravação falhou: avisa, guarda os arquivos e tenta de novo sozinha', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'X'])] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); t.g.falhaGravacao = true;
  const r = await t.organizar(); assert.match(r.erro_checklist, /não foi marcado/); assert.deepEqual(t.itens(10), []);
  t.g.falhaGravacao = false; t.dados.esquecer(); await t.docs.acompanhar(); assert.deepEqual(t.itens(10), ['Avaliação Psicológica']);
  await t.docs.desfazer(null, 'Matheus'); assert.deepEqual(t.itens(10), []);
});

test('desfazer não apaga o que alguém alterou nem pasta com outros arquivos', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'Certidão Federal'])] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); t.g.receber(FULANO.Title, 'f.pdf', doc('certidao_federal', { emissao: H })); await t.organizar();
  const a = [...t.g.itens.values()].find((i) => i.name.startsWith('1 -')); a.cTag = 'mudou'; a.size += 5;
  const z = await t.docs.desfazer(null, 'Matheus'); assert.equal(z.retirados, 1); assert.equal(z.mantidos.length, 1); assert.equal(t.pastas().length, 2);
  assert.match((await t.docs.desfazer(null, 'Simone')).erro, /Não há/);
});

test('pasta mãe: parecida pergunta, escolha fica lembrada, sem pasta pede para criar', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'X'])] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); t.g.pasta('Fulano de Tal Silva Souza'); t.g.pasta('Fulano da Silva'); t.g.pasta('Fulano de Tal da Silva Filho');
  const r = await t.organizar(); assert.ok(r.precisa_escolher_pasta); assert.ok(!r.precisa_escolher_pasta.pastas.some((p) => /Filho/.test(p))); assert.deepEqual(t.pastas(), []);
  assert.equal((await t.organizar({ pasta: FULANO.Title })).organizados.length, 1); assert.equal((await t.organizar()).resultado, 'Nenhum documento novo para conferir.');
  const s = montar(ctx, {}); s.g.itens.delete(s.g.pasta(FULANO.Title).id); const p = await s.organizar(); assert.equal(p.precisa_escolher_pasta.pode_criar, true);
  s.g.pasta('Outro Cliente Qualquer'); const s2 = s.nova(); await s2.organizar(FULANO, { pasta: 'criar' }, s.c); assert.ok(s.g.arvore().includes(FULANO.Title));
});

test('antigos ficam de fora, pasta já existente é reaproveitada e nada é substituído', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica', 'X'], { demandaNumero: 'D034' })] });
  t.g.receber(FULANO.Title, 'velho.pdf', PSI(300), 60); t.g.receber(FULANO.Title, 'psi.pdf', PSI());
  const p = t.g.pasta(FULANO.Title, 'GTS D034 - O040'), nome = `1 - Avaliação Psicológica Val ${val(dia(100))}.pdf`; t.g.novo(p.id, nome, { file: {}, buf: Buffer.from('da equipe') });
  const r = await t.organizar(); assert.equal(r.arquivos_anteriores_nao_vistos, 1);
  assert.deepEqual(t.pastas(), ['GTS D034 - O040', `GTS D034 - O040/${nome.replace('.pdf', ' (2).pdf')}`, `GTS D034 - O040/${nome}`].sort());
  assert.equal((await t.organizar({ dias: 90 })).duvidas[0].problema, 'esse item já está marcado no checklist');
});

test('cancelar no meio para sem guardar nada', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Avaliação Psicológica'])] });
  t.g.receber(FULANO.Title, 'psi.pdf', PSI()); await t.dados.atualizar(); t.ctl.abort();
  await assert.rejects(t.organizar(), { name: 'AbortError' }); assert.deepEqual(t.pastas(), []);
});

test('gravador: descobre o modo, recusa arquivo vazio e não guarda resultado de falha de internet', async () => {
  const db = abrirBanco(':memory:'), g = falsoOneDrive({ processos: [{ id: 1 }], vazio: [] }), gr = criarGravador({ db, graph: g, pausa: 1 });
  assert.equal(await gr.descobrirModo(), 'direto'); assert.ok(!g.json.has('teste_aria')); await assert.rejects(gr.alterar('vazio', () => 1), /vazio/);
  await assert.rejects(gr.alterar('processos', (l) => { l.pop(); return 1; }), /quantidade|vazio/); assert.equal(g.ler('processos').length, 1);
  await Promise.all(Array.from({ length: 8 }, (_, i) => gr.alterar('processos', (l) => { l[0]['k' + i] = 1; return 1; }))); assert.equal(Object.keys(g.ler('processos')[0]).length, 9);
  g.respeitaVersao = false; const db2 = abrirBanco(':memory:'); assert.equal(await criarGravador({ db: db2, graph: g }).descobrirModo(), 'nenhum');
  const gr3 = criarGravador({ db: abrirBanco(':memory:'), graph: { ...g, gravarSeIgual: async () => { throw new Error('fetch failed'); } } }); assert.equal(await gr3.descobrirModo(), 'nenhum'); assert.equal(gr3.ler('gravacao_modo'), undefined);
});

test('olhar: Haiku seguro basta; em dúvida chama o Sonnet; limite e resposta cortada não valem', async () => {
  const db = abrirBanco(':memory:'), chamadas = []; let fila = [];
  const api = { messages: { create: async (c) => { chamadas.push(c); const r = fila.shift(); return { stop_reason: r.parou || 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...V, ...r }) }], usage: { input_tokens: 1500, output_tokens: 200 } }; } } };
  const o = criarOlhar({ api, gastos: criarGastos({ db }) }), img = [{ base64: 'x', largura: 1000, altura: 1400 }], ir = (l = {}) => o.olhar({ imagens: img, leitura: l, pedidoId: 'p' });
  fila = [{ tipo: 'identidade', emissao: '2026-02-31' }]; let r = await ir(); assert.equal(r.visao.tipo, 'identidade'); assert.equal(r.visao.emissao, '', 'data impossível é descartada'); assert.equal(chamadas.length, 1);
  assert.ok(!chamadas[0].tools); assert.equal(chamadas[0].model, 'claude-haiku-5-5');
  fila = [{ tipo: 'identidade', confianca: 'media' }, { tipo: 'residencia' }]; r = await ir(); assert.equal(r.visao.tipo, 'residencia'); assert.equal(chamadas[2].model, 'claude-sonnet-5-6');
  fila = [{ tipo: 'dsa' }, { tipo: 'anexo_c' }]; assert.equal((await ir({ tipo: 'anexo_c' })).visao.modelo, 'claude-sonnet-5-6');
  fila = [{ parou: 'max_tokens' }, { parou: 'refusal' }]; assert.ok((await ir()).motivo);
  const pobre = criarOlhar({ api, gastos: criarGastos({ db: abrirBanco(':memory:'), limite: 0.001 }) }), n = chamadas.length;
  assert.match((await pobre.olhar({ imagens: img, leitura: {}, pedidoId: 'p' })).motivo, /limite/); assert.equal(chamadas.length, n);
  await assert.rejects(async () => { const x = await o.olhar({ imagens: img, leitura: {} }); if (x.motivo) throw new Error(x.motivo); });
});

test('só a última remessa: CAR, Pix e conta de outra pessoa são informação; código do gov.br é desprezado; nada gasta', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Exclusão de Atividade', ['Documento de Identificação'])] }), rec = (n, c, d) => t.g.receber(FULANO.Title, n, c, d);
  const F = { formato: 'pdf' }, foto = { formato: 'foto', certo: false, ocr: true };
  rec('velha.pdf', doc('identidade', { ...F, certo: false }), 27);
  rec('RS-1.pdf', doc('car', { ...F, detalhe: 'RS-4318200-AB - Fazenda Do Cedro', cpfs: ['33333333333'] }));
  rec('sicredi_1.pdf', doc('comprovante_pagamento', { ...F, detalhe: 'R$ 334,40', emissao: '2026-12-21', emissao_certa: false }));
  rec('26_13.07.pdf', doc('residencia', { ...F, certo: false, rotulo: 'Conta de Luz', emissao: dia(-90), cpfs: ['22222222222'], texto: 'leandro de tal '.repeat(30) }));
  rec('image-1.jpg', doc('codigo_gov', { ...foto, sal: 1 })); rec('image-2.jpg', doc('codigo_gov', { ...foto, sal: 2 }));
  const r = await t.organizar();
  assert.equal(r.arquivos_anteriores_nao_vistos, 1); assert.equal(r.desprezados, 2); assert.equal(r.duvidas, undefined); assert.equal(t.olhados.length, 0);
  assert.deepEqual(r.recebidos_que_nenhum_checklist_pede.map((x) => x.arquivo).sort(), ['CAR - RS-4318200-AB - Fazenda Do Cedro.pdf', 'Comprovante de Pagamento - R$ 334,40 - 21-12-2026.pdf', `Conta de Luz - de outra pessoa Val ${val(dia(-60))}.pdf`]);
  const nomes = t.g.arvore().filter((x) => /gov\.br/.test(x)); assert.equal(nomes.length, 2); assert.match(nomes.join(), / \(2\)\.jpg/);
  assert.ok(t.g.arvore().some((x) => /velha\.pdf$/.test(x)), 'o antigo não foi tocado');
});

test('arrumar: madrugada renomeia tudo, uma vez só; nome trocado por uma pessoa vale; dá para voltar', async (ctx) => {
  const t = montar(ctx, { processos: [proc(10, 'Guia de Tráfego', ['Documento de Identificação', 'Anexo C'])] }), foto = { formato: 'foto', certo: false, ocr: true };
  t.g.receber(FULANO.Title, 'IMG_1.jpg', JSON.stringify({ l: { ...base, ...foto, tipo: null, texto: '', cpfs: [] } }), 40);
  t.g.receber(FULANO.Title, 'anexo.pdf', doc('anexo_c', { formato: 'pdf', emissao: dia(-1), assinaturas: [{ nome: 'FULANO DE TAL DA SILVA', cpf: '11111111111', data: H }] }));
  t.g.receber('Pessoa Sem Cadastro', 'x.pdf', doc('car', { formato: 'pdf' }));
  assert.equal(await t.arrumador.varrer({ aQualquerHora: true }), 3); assert.equal(await t.arrumador.varrer({ aQualquerHora: true }), 0, 'não relê');
  const rec = () => t.g.arvore().filter((x) => /Recebidos Whatsapp\//.test(x)).map((x) => x.split('/').pop());
  assert.deepEqual(rec().sort(), [`Anexo C - com assinatura digital Val ${val(dia(29))}.pdf`, 'CAR.pdf', 'Não identificado - IMG_1.jpg']);
  // alguém (ou a rotina do Claude Cowork) identificou e renomeou
  const i = [...t.g.itens.values()].find((x) => /IMG_1/.test(x.name)); i.name = 'CNH Val 20-05-2031.jpg';
  const r = await t.organizar({ dias: 90 }); assert.equal(r.organizados.length, 2); assert.equal(t.olhados.length, 0); assert.ok(t.pastas().includes('Guia de Tráfego/1 - Documento de Identificação Val 20-05-2031.pdf'));
  assert.equal(await t.arrumador.voltar(), 2); assert.deepEqual(rec().sort(), ['CNH Val 20-05-2031.jpg', 'anexo.pdf', 'x.pdf'].sort());
});

test('arrumar: andamento conta as pastas, avança por madrugada, separa o que deu defeito e não trava com arquivo repetido', async (ctx) => {
  const t = montar(ctx, {}), a = t.arrumador, p = () => a.progresso(), igual = doc('car', { formato: 'pdf' });
  t.g.receber(FULANO.Title, 'a.pdf', igual); t.g.receber(FULANO.Title, 'b.pdf', igual); t.g.receber(FULANO.Title, 'audio.ogg', 'x'); t.g.receber('Outra Pessoa', 'ruim.pdf', 'isto não é um documento');
  assert.deepEqual([p().contando, p().total], [true, 0]);
  const listar = t.g.listarPastasClientes; t.g.listarPastasClientes = async () => { throw new Error('fora do ar'); };
  await assert.rejects(a.contar()); assert.equal(p().contando, true); t.g.listarPastasClientes = listar;
  const nPastas = (await listar()).length; assert.equal(await a.contar(), nPastas); assert.equal(await a.contar(), 0, 'conta uma vez só');
  assert.deepEqual([p().contando, p().pastas, p().pastas_total, p().total, p().feitos, p().falta], [false, nPastas, nPastas, 3, 0, 3], 'áudio não entra');
  assert.equal(await a.varrer({ aQualquerHora: true }), 2);
  assert.deepEqual([p().feitos, p().falta, p().erros, p().renomeados, p().trabalhando], [2, 1, 1, 2, false]); assert.ok(p().ultimo);
  assert.ok(!/Fulano|Outra|pdf/.test(JSON.stringify(p())), 'só números');
  // leitor novo: os dois arquivos iguais, que estavam sem nome, precisam ser relidos (o segundo ficava esquecido)
  t.db.prepare("UPDATE arrumados SET versao = 'velha', nome = 'Não identificado - ' || nome_original").run();
  for (const i of t.g.itens.values()) { const x = t.db.prepare('SELECT nome FROM arrumados WHERE item_id = ?').get(i.id); if (x) i.name = x.nome; }
  assert.equal(await a.varrer({ aQualquerHora: true }), 2); assert.deepEqual([p().falta, p().nao_identificados], [1, 0]);
});

test('arrumar: o que chega pelo WhatsApp ganha nome na hora; falha de internet tenta de novo', async (ctx) => {
  const t = montar(ctx, {}), Database = require('better-sqlite3'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-wa-')), w = path.join(dir, 'wa.db');
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const x = new Database(w); x.exec('CREATE TABLE messages (ts INTEGER, from_me INTEGER, saved_path TEXT)'); const s = Math.floor(Date.now() / 1000);
  x.prepare('INSERT INTO messages VALUES (?, 0, ?)').run(s, `PRISCILA/CR'S/${FULANO.Title}/Recebidos Whatsapp/a.pdf`); x.close();
  t.g.receber(FULANO.Title, 'a.pdf', doc('car', { formato: 'pdf' })); const mae = t.g.pastaMaeCliente; t.g.pastaMaeCliente = async () => { throw new Error('fora do ar'); };
  await assert.rejects(t.arrumador.chegou(w)); t.g.pastaMaeCliente = mae;
  assert.equal(await t.arrumador.chegou(w), 1); assert.ok(t.g.arvore().some((n) => n.endsWith('/CAR.pdf'))); assert.equal(await t.arrumador.chegou(w), 0);
});
