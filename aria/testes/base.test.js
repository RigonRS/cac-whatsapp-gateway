// Testes da base da Aria. Rodar: node --test aria/testes/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { abrirBanco, mesAtual } = require('../banco');
const { criarGastos, LimiteAtingido } = require('../gastos');
const { criarMemoria } = require('../memoria');
const { criarDados, semSegredos } = require('../dados');
const { criarMidia } = require('../../midia');

const pastaTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aria-teste-'));

test('mês vira à meia-noite de Brasília, não de Londres', () => {
  assert.equal(mesAtual(Date.parse('2027-01-01T02:59:00Z')), '2026-12');
  assert.equal(mesAtual(Date.parse('2027-01-01T03:01:00Z')), '2027-01');
});

test('custo: preço normal, com cache e acima de 100 mil tokens', () => {
  const g = criarGastos({ db: abrirBanco(':memory:'), limite: 10, cambio: 6 });
  const perto = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  perto(g.custoUsd('claude-haiku-5-5', { input_tokens: 1000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, output_tokens: 500 }),
    (1000 * 0.1 + 10000 * 0.01 + 2000 * 0.125 + 500 * 0.5) / 1e6);
  perto(g.custoUsd('claude-haiku-5-5', { input_tokens: 1000, cache_read_input_tokens: 100000, output_tokens: 100 }),
    (1000 * 0.5 + 100000 * 0.05 + 100 * 2.5) / 1e6);
  assert.throws(() => g.custoUsd('modelo-novo', {}), /sem preço/);
});

test('trava: recusa antes de passar do limite, reserva conta e some só quando devolvida', () => {
  const db = abrirBanco(':memory:');
  const g = criarGastos({ db, limite: 0.05, cambio: 6 });
  assert.throws(() => g.reservar(null, 'claude-haiku-5-5', 100, 100), /sem pedido/);
  // 20 mil letras + 4000 de resposta = US$ 0,00325 = R$ 0,0195
  const a = g.reservar('p1', 'claude-haiku-5-5', 20000, 4000);
  const b = g.reservar('p1', 'claude-haiku-5-5', 20000, 4000);
  assert.throws(() => g.reservar('p1', 'claude-haiku-5-5', 20000, 4000), LimiteAtingido);
  g.devolver(b);
  g.confirmar(a, 'claude-haiku-5-5', { input_tokens: 5000, output_tokens: 100 });
  const r = g.resumo('p1');
  assert.ok(Math.abs(r.pedido - (5000 * 0.1 + 100 * 0.5) / 1e6 * 6) < 1e-9);
  assert.ok(r.mes <= r.limite);
});

test('trava: mês novo começa do zero e aviso aos 70%', () => {
  let t = Date.parse('2026-12-31T20:00:00Z');
  const g = criarGastos({ db: abrirBanco(':memory:'), limite: 1, cambio: 1, agora: () => t });
  const r = g.reservar('p', 'claude-sonnet-5-6', 10, 10);
  g.confirmar(r, 'claude-sonnet-5-6', { output_tokens: 72000 });
  assert.equal(g.resumo().aviso, '70');
  t = Date.parse('2027-01-02T12:00:00Z');
  assert.equal(g.resumo().mes, 0);
});

test('memória: geral, por cliente, repetida, editar e apagar', () => {
  const m = criarMemoria({ db: abrirBanco(':memory:') });
  const a = m.gravar({ texto: '  Sempre   chamar de senhor ', autor: 'Matheus' });
  assert.equal(a.texto, 'Sempre chamar de senhor');
  assert.ok(m.gravar({ texto: 'sempre chamar de senhor' }).repetida);
  m.gravar({ texto: 'Prefere e-mail', clienteId: 7, clienteNome: 'Fulano' });
  assert.equal(m.gerais().length, 1);
  assert.equal(m.doCliente('7').length, 1);
  assert.ok(m.editar(a.id, 'Tratar por você'));
  assert.ok(m.apagar(a.id));
  assert.equal(m.gerais().length, 0);
  assert.throws(() => m.gravar({ texto: ' ' }), /vazia/);
});

test('dados: baixa só o que mudou, tira a senha e segue com a cópia se o OneDrive falhar', async () => {
  const etags = new Map(['clientes', 'processos', 'documentos', 'armas', 'orcamentos', 'demandas'].map((n) => [n, '1']));
  let baixados = [], falhar = false, t = 1e6;
  const graph = {
    listarDadosInterno: async () => { if (falhar) throw new Error('fora do ar'); return new Map(etags); },
    lerDadosInterno: async (n) => { baixados.push(n); return n === 'clientes' ? [{ id: 1, Title: 'A', SenhaGOV: 'segredo', x: [{ senha: 'y', ok: 1 }] }] : []; },
  };
  const pasta = pastaTmp();
  const d = criarDados({ graph, pasta, agora: () => t });
  await Promise.all([d.atualizar(), d.atualizar()]);
  assert.equal(baixados.length, 6);
  assert.deepEqual(d.lista('clientes'), [{ id: 1, Title: 'A', x: [{ ok: 1 }] }]);
  assert.ok(!fs.readFileSync(path.join(pasta, 'clientes.json'), 'utf8').includes('segredo'));
  baixados = []; await d.atualizar(); assert.equal(baixados.length, 0);
  t += 20000; etags.set('processos', '2');
  await d.atualizar(); assert.deepEqual(baixados, ['processos']);
  t += 20000; falhar = true;
  await d.atualizar(); assert.equal(d.lista('clientes').length, 1);
  fs.rmSync(pasta, { recursive: true });
  assert.deepEqual(semSegredos({ a: { SenhaGOV: 1, b: 2 } }), { a: { b: 2 } });
});

test('dados: se nunca carregou e o OneDrive falha, avisa em vez de responder vazio', async () => {
  const d = criarDados({ graph: { listarDadosInterno: async () => { throw new Error('fora do ar'); } }, pasta: pastaTmp() });
  await assert.rejects(d.atualizar(), /fora do ar/);
});

test('links de mídia: assinado abre, sem assinatura, adulterado ou vencido não', async (ctx) => {
  const dir = pastaTmp(); fs.mkdirSync(path.join(dir, 'media'));
  fs.writeFileSync(path.join(dir, 'media', 'foto 1.txt'), 'oi');
  let t = Date.now();
  const m = criarMidia({ dataDir: dir, agora: () => t });
  const app = express(); app.use('/media', m.conferir, express.static(path.join(dir, 'media')));
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, r));
  ctx.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const st = async (u) => { const r = await fetch(base + u); await r.text(); return r.status; };
  const link = m.assinarUrl('/media/' + encodeURIComponent('foto 1.txt'));
  assert.equal(await st(link), 200);
  assert.equal(await st('/media/' + encodeURIComponent('foto 1.txt')), 403);
  assert.equal(await st(link.slice(0, -2) + 'xx'), 403);
  assert.equal(await st(link.replace(/e=(\d+)/, (_, e) => `e=${Number(e) + 86400}`)), 403);
  assert.equal(m.assinarMensagem({ mediaUrl: null }).mediaUrl ?? null, null);
  // outro processo com a mesma pasta usa o mesmo segredo
  assert.equal(await st(criarMidia({ dataDir: dir }).assinarUrl('/media/' + encodeURIComponent('foto 1.txt'))), 200);
  t += 3 * 86400000;
  assert.equal(await st(link), 403);
  fs.rmSync(dir, { recursive: true });
});
