const test = require('node:test');
const assert = require('node:assert');
const R = require('../documentos/regras');
const PADRAO = require('../documentos/checklists-padrao.json');

const CLI = { id: 1, Title: 'João Pedro da Silva Donadello', CPF: '111.111.111-11', Endereco1: 'Rua Júlio de Castilhos', Numero1: '120', CEP1: '95200-010', Endereco2: 'Estrada Passo do Posto', Numero2: '', CEP2: '95200-000' };

test('validade: 30, 60 dias, data impressa e sem vencimento', () => {
  assert.equal(R.validadeDe('certidao_federal', { emissao: '2026-12-20' }).validade, '2027-01-19');
  assert.equal(R.validadeDe('filiacao', { emissao: '2026-12-20', validade: '2027-12-31' }).validade, '2027-02-18');
  assert.equal(R.validadeDe('psicologica', { validade: '2027-08-14' }).validade, '2027-08-14');
  assert.deepEqual(R.validadeDe('procuracao', {}), { validade: null });
  assert.ok(R.validadeDe('ocupacao', {}).falta); assert.ok(!R.validadeDe('identidade', {}).falta);
  assert.ok(!R.dataOk('2026-02-30'));
});
test('dono: CPF, nome com erro de leitura, outra pessoa e parente com o mesmo sobrenome', () => {
  assert.equal(R.dono(CLI, { cpfs: ['11111111111'] }), 'sim');
  assert.equal(R.dono(CLI, { texto: 'certifico que JOAO PEDRO DA SILVA DONADELO nada consta' }), 'sim');
  assert.equal(R.dono(CLI, { nome: 'Maria Donadello', cpfs: ['22222222222'] }), 'nao');
  assert.equal(R.dono(CLI, { nome: 'Pedro da Silva Donadello' }), 'nao');
  assert.equal(R.dono(CLI, { texto: 'x'.repeat(300), cpfs: ['22222222222'] }), 'nao');
  assert.equal(R.dono(CLI, { texto: 'curto' }), 'indefinido');
});
test('todo item dos checklists do sistema é reconhecido por algum tipo de documento', () => {
  const itens = [...new Set(Object.values(PADRAO).flatMap((v) => (Array.isArray(v) ? v : Object.values(v).flat())))];
  assert.deepEqual(itens.filter((i) => !Object.keys(R.TIPOS).some((t) => R.TIPOS[t].item(R.chave(i)))), []);
  // e nenhum item cai em dois tipos (menos CTF + SIMAF, que pede os dois, a GRU, e a federal, que aceita os antecedentes da PF)
  const dois = itens.map((i) => [i, Object.keys(R.TIPOS).filter((t) => R.TIPOS[t].item(R.chave(i)))]).filter(([i, t]) => t.length > 1 && !/CTF|GRU|Justiça Federal/.test(i));
  assert.deepEqual(dois, []);
});
test('comprovante de residência vai para o endereço certo', () => {
  const l = PADRAO['Renovação de CRAF'];
  const p = (t, c = CLI) => R.itensDoTipo('residencia', l, c, t).map((i) => l[i]);
  assert.deepEqual(p('fatura rua julio de castilhos 120 cep 95200-010 vacaria'), ['Comprovante de Residência 1° Endereço']);
  assert.deepEqual(p('energia estrada passo do posto interior 95.200-000'), ['Comprovante de Residência 2° Endereço']);
  assert.equal(p('conta de luz sem endereço legível').length, 2);
  assert.deepEqual(p('conta de luz', { ...CLI, Endereco2: '' }), ['Comprovante de Residência 1° Endereço']);
});
const chk = (l, feitos = []) => JSON.stringify(l.map((nome) => ({ nome, concluido: feitos.includes(nome) })));
const base = (x) => R.alvosPossiveis({ cliente: CLI, processos: [], demandas: [], orcamentos: [], checklists: R.checklistsAtuais(), ...x });
test('destino: processo, depois demanda, depois orçamento, depois nada', () => {
  const processos = [{ id: 10, ClienteId: 1, TipoProcesso: 'Renovação de CRAF', Status: 'Parado', demandaId: 'd1', demandaNumero: 'D66', ChecklistJSON: chk(PADRAO['Renovação de CRAF']) },
    { id: 11, ClienteId: 1, TipoProcesso: 'Inclusão de Atividade', Status: 'Deferido', ChecklistJSON: chk(PADRAO['Inclusão de Atividade']) },
    { id: 12, ClienteId: 2, TipoProcesso: 'Renovação de CRAF', Status: 'Parado', ChecklistJSON: chk(PADRAO['Renovação de CRAF']) }];
  const demandas = [{ id: 'd1', clienteId: '1', numero: 'D066', status: 'Em andamento', itens: [{ tipo: 'Renovação de CRAF', qtd: 1 }, { tipo: 'Alteração de Endereço', qtd: 1 }] }];
  const orcamentos = [{ id: 'o1', clienteId: 1, numero: 'O048', status: 'Pendente', itens: [{ tipo: 'Guia de Tráfego', qtd: 2 }] }, { id: 'o2', clienteId: 1, numero: 'O049', status: 'Rejeitado', itens: [{ tipo: 'Aquisição de Arma PF', qtd: 1 }] }];
  const pos = base({ processos, demandas, orcamentos });
  const v = (t) => { const r = R.acharDestinos(t, pos, CLI, 'rua julio de castilhos 120'); return [r.nivel, ...r.alvos.map((a) => `${a.tipo} ${a.numero} #${a.pos + 1}`)]; };
  assert.deepEqual(v('psicologica'), ['processo', 'Renovação de CRAF D066 #9']);
  assert.deepEqual(v('dsa'), ['demanda', 'Alteração de Endereço D066 #3']);
  assert.deepEqual(v('identidade'), ['orcamento', 'Guia de Tráfego O048 #1']);
  assert.deepEqual(v('nota_fiscal'), [null]);
  assert.deepEqual(R.acharDestinos('residencia', pos, CLI, 'rua julio de castilhos 120').tambem, ['Alteração de Endereço (D066)']);
});
test('destino: um comprovante serve para vários processos; item já marcado é avisado', () => {
  const p = (id, tipo, feitos) => ({ id, ClienteId: 1, TipoProcesso: tipo, Status: 'Aguardando Documentos', ChecklistJSON: chk(PADRAO[tipo], feitos) });
  const pos = base({ processos: [p(1, 'Aquisição de Arma PF'), p(2, 'Inclusão de Atividade'), p(3, 'Concessão/Renovação de CR', ['Avaliação Psicológica'])] });
  const r = R.acharDestinos('psicologica', pos, CLI, '');
  assert.equal(r.alvos.length, 2); assert.equal(r.jaMarcados.length, 1);
  const t = R.acharDestinos('identidade', base({ processos: [p(5, 'Transferência de Arma SIGMA x SIGMA')] }), CLI, '');
  assert.equal(t.ambiguos[0].opcoes.length, 2); // vendedor ou comprador: pergunta
});
test('checklist personalizado no Gestão muda a numeração', () => {
  const pos = R.alvosPossiveis({ cliente: CLI, processos: [], orcamentos: [], demandas: [{ id: 1, clienteId: 1, numero: 'D001', itens: [{ tipo: 'Renovação de CRAF', qtd: 1 }] }], checklists: R.checklistsAtuais({ 'Renovação de CRAF': ['Avaliação Psicológica', 'Anexo C'] }) });
  assert.equal(R.acharDestinos('psicologica', pos, CLI, '').alvos[0].pos, 0);
});
test('nomes de arquivo e de pasta', () => {
  assert.equal(R.nomeArquivo(8, 'Avaliação Psicológica', '2027-08-14'), '9 - Avaliação Psicológica Val 14-08-2027.pdf');
  assert.equal(R.nomeArquivo(19, 'Procuração', null), '20 - Procuração.pdf');
  assert.equal(R.nomeArquivo(11, 'CTF + SIMAF', '2027-01-02', 'CTF'), '12 - CTF + SIMAF - CTF Val 02-01-2027.pdf');
  assert.equal(R.nomePasta('Concessão/Renovação de CR', 'D066'), 'Concessão-Renovação de CR - D066');
  assert.equal(R.nomePasta('Guia de Tráfego', ''), 'Guia de Tráfego');
  const P = (...n) => n.map((name) => ({ name }));
  assert.equal(R.pastaExistente(P('RENOVACAO DE CRAF D66', 'Outra'), 'Renovação de CRAF', 'D066').name, 'RENOVACAO DE CRAF D66');
  assert.equal(R.pastaExistente(P('GTS D034 - O040'), 'Guia de Tráfego', 'D034').name, 'GTS D034 - O040');
  assert.equal(R.pastaExistente(P('Mudança de Acervo - D034'), 'Guia de Tráfego', 'D034', ['Mudança de Acervo', 'Guia de Tráfego']), null);
  assert.equal(R.pastaExistente(P('Guia de Tráfego - D0341'), 'Guia de Tráfego', 'D034'), null);
  assert.equal(R.pastaExistente(P('Guia de Tráfego - D034'), 'Guia de Tráfego', ''), null);
});
test('status automático igual ao do Gestão', () => {
  assert.equal(R.statusAuto('Parado', false, true, true), 'A Protocolar'); assert.equal(R.statusAuto('Parado', false, false, true), 'Aguardando Documentos');
  assert.equal(R.statusAuto('Em análise', false, true, true), null); assert.equal(R.statusAuto('A Protocolar', true, false, false), 'Aguardando Documentos');
});

test('antecedentes da Polícia Federal valem como a certidão federal do checklist', () => {
  assert.deepEqual(R.itensDoTipo('antecedentes_pf', ['Certidão da Justiça Federal', 'Certidão da Justiça Estadual', 'Certidão Polícia Civil'], {}), [0]);
  assert.deepEqual(R.itensDoTipo('antecedentes_pf', ['Certidão Justiça Federal', 'Antecedentes Polícia Federal'], {}), [1], 'se houver item próprio, vai nele');
});

test('nome do arquivo recebido: o que o script escreve, a Aria lê de volta', () => {
  const c = { Title: 'Fulano de Tal da Silva', CPF: '11111111111' }, l = (x) => ({ formato: 'foto', cpfs: ['11111111111'], texto: '', assinaturas: [], ...x });
  for (const k of Object.keys(R.TIPOS).filter((x) => x !== 'outro')) { const n = R.nomeRecebido(l({ tipo: k }), c, 'image-1.jpg', '2026-12-27'); assert.equal(R.lerNome(n).tipo, k, n); }
  for (const [r, k] of Object.entries(R.ROTULOS)) assert.equal(R.lerNome(`${r}.pdf`).tipo, k);
  assert.equal(R.nomeRecebido(l({ tipo: 'identidade', rotulo: 'CNH', validade: '2028-11-13' }), c, 'a.JPG'), 'CNH Val 13-11-2028.jpg');
  const longo = R.nomeRecebido(l({ tipo: null }), c, 'x'.repeat(200) + '.pdf'); assert.ok(longo.length <= 90 && longo.endsWith('.pdf')); assert.equal(R.lerNome(longo), null);
  assert.equal(R.nomeRecebido(l({ tipo: null }), c, 'Não identificado - a.jpg'), 'Não identificado - a.jpg'); assert.equal(R.lerNome('CNHs da equipe.pdf'), null);
  assert.equal(R.nomeRecebido(l({ tipo: 'ocupacao', rotulo: 'Contracheque', emissao: '2026-12-01', emissao_certa: false }), c, 'a.pdf'), 'Contracheque.pdf', 'data incerta não vai para o nome');
});

test('foto falhada com parte do nome não vira "de outra pessoa"', () => {
  const c = { Title: 'Fabiano Brezolin', CPF: '11111111111' }, x = { cpfs: ['22222222222'], texto: 'republica federativa brezolin '.repeat(12) };
  assert.equal(R.dono(c, { ...x, ocr: true }), 'indefinido'); assert.equal(R.dono(c, x), 'nao'); assert.equal(R.dono(c, { ...x, texto: 'outra gente '.repeat(30), ocr: true }), 'nao');
});

test('rotina do Cowork: todo nome da lista e dos exemplos é entendido pela Aria', () => {
  const t = require('fs').readFileSync(require('path').join(__dirname, '../documentos/rotina-cowork.md'), 'utf8');
  const nomes = t.split('\n').find((x) => x.startsWith('CNH, RG')).split(', '); assert.ok(nomes.length > 50);
  for (const n of nomes) assert.ok(R.lerNome(`${n} Val 01-02-2027 (2).pdf`), n);
  assert.deepEqual(R.lerNome('Conta de Luz - de outra pessoa Val 05-06-2026.pdf'), { tipo: 'residencia', validade: '2026-06-05', outraPessoa: true, assinado: false });
  assert.equal(R.lerNome('Anexo C - assinado Val 20-01-2027.jpg').assinado, true); assert.equal(R.lerNome('DSA - sem assinatura digital.pdf').assinado, false);
});
