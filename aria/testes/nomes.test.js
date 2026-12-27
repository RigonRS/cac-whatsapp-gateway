const test = require('node:test');
const assert = require('node:assert');
const { criarNomes, som } = require('../nomes');
const { abrirBanco } = require('../banco');
const C = ['João Pedro Donadello', 'Carlos Alberto Schaefer', 'Philippe Wagner', 'Ana Paula Chiaradia', 'Maria Souza Lima', 'Maria Rosa Lima',
  'José Mario Zamban Filho', 'Elizandro Wonsovicz', 'Rafael Guagnini', 'Pedro Alves Nunes'].map((Title, i) => ({ id: i + 1, Title, CPF: `${i}`.repeat(11), Apelido: i === 9 ? 'Pedrão' : undefined }));
const novo = (op) => criarNomes({ db: abrirBanco(':memory:'), clientes: () => C, ...op });

test('mesmo som, escrita diferente', () => {
  for (const [a, b] of [['Donadello', 'Donadelo'], ['Schaefer', 'Xaefer'], ['Wagner', 'Vagner'], ['Guagnini', 'Guanhini'], ['Thiago', 'Tiago'], ['Souza', 'Sousa'], ['Walter', 'Valter']]) assert.equal(som(a), som(b), a);
});
test('certeza quando só pode ser um', () => {
  const n = novo();
  for (const [t, id] of [['joao donadelo', 1], ['João dona delo', 1], ['carlos chefer', 2], ['felipe vagner', 3], ['ana kiaradia', 4], ['o cliente Rafael guanhini', 9], ['pedrão', 10], ['44444444444', 5], ['id:7', 7], ['maria sousa lima', 5]]) {
    const r = n.resolver(t); assert.equal(r.situacao, 'certeza', t); assert.equal(r.id, String(id), t);
  }
});
test('pergunta quando há mais de um ou uma palavra não bate', () => {
  const n = novo();
  assert.equal(n.resolver('maria lima').opcoes.length, 2);
  assert.notEqual(n.resolver('evandro wonsovicz').situacao, 'certeza');
  assert.equal(n.resolver('ricardo teixeira').situacao, 'nada');
  assert.equal(n.resolver('').situacao, 'nada');
  assert.equal(novo({ contexto: (id) => (id === '6' ? 3 : 0) }).resolver('maria lima').opcoes[0].id, '6');
});
test('aprende nome mal ouvido, mas não empate verdadeiro', () => {
  const n = novo();
  assert.equal(n.aprender('maria lima', 5), false);
  assert.equal(n.aprender('uonsou vite', 8), true);
  assert.equal(n.resolver('Uonsou Vite').id, '8');
});
