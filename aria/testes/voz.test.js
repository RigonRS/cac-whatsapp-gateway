const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const { criarFrases, criarVoz } = require('../voz');
const { abrirBanco } = require('../banco');

const falar = (texto, tam = 7) => {
  const out = []; const f = criarFrases((t) => out.push(t));
  for (let i = 0; i < texto.length; i += tam) f.texto(texto.slice(i, i + tam));
  f.fim(); return out;
};
test('frases: separa sem quebrar valores, abreviações e datas', () => {
  assert.deepEqual(falar('São 28 processos com GRU pendente, no total de R$ 1.404,00. O Sr. João tem três. Quer a lista?'),
    ['São 28 processos com GRU pendente, no total de R$ 1.404,00.', 'O Sr. João tem três. Quer a lista?']);
});
test('frases: resposta longa vira poucos áudios, sem perder texto', () => {
  const t = Array.from({ length: 12 }, (_, i) => `Esta é a frase número ${i + 1} da resposta.`).join(' ');
  const r = falar(t); assert.equal(r.join(' '), t); assert.ok(r.length <= 5, `vieram ${r.length}`);
});
test('frases: o que vem depois de --- fica só na tela', () => {
  assert.deepEqual(falar('O **João** tem duas armas.\n---\n- Glock\n- Taurus', 1), ['O João tem duas armas.']);
  assert.deepEqual(falar('Pronto\n---\nx', 100), ['Pronto']);
});
test('frases: primeira frase comprida começa na vírgula', () => {
  const r = falar('O cliente Fulano de Tal da Silva tem quatro processos abertos, dois deles parados desde novembro e os outros em análise.');
  assert.equal(r.length, 2); assert.ok(r[0].endsWith('abertos,'));
});
test('voz de verdade: primeiro som rápido e id desconhecido recusado', { skip: !process.env.TESTAR_VOZ }, async (ctx) => {
  const v = criarVoz({ db: abrirBanco(':memory:'), azure: { chave: '', regiao: '' } });
  const app = express(); app.get('/v/:id', (q, s) => v.entregar(q.params.id, s));
  const srv = http.createServer(app); await new Promise((r) => srv.listen(0, r));
  ctx.after(() => { v.desligar(); srv.closeAllConnections(); srv.close(); });
  const u = `http://127.0.0.1:${srv.address().port}/v/`;
  v.ligar(); await new Promise((r) => setTimeout(r, 1500));
  for (const t of ['O João tem duas armas no acervo.', 'São vinte e oito processos com a taxa pendente, somando mil quatrocentos e quatro reais.', 'Quer que eu abra o perfil dele?']) {
    const t0 = Date.now(); const id = v.criar(t);
    const r = await fetch(u + id); assert.equal(r.status, 200);
    let p = 0, n = 0; for await (const c of r.body) { if (!p) p = Date.now() - t0; n += c.length; }
    console.log(`   primeiro som ${p} ms, completo ${Date.now() - t0} ms, ${n} bytes`); assert.ok(n > 5000);
  }
  assert.equal((await fetch(u + 'inventado')).status, 404);
});
