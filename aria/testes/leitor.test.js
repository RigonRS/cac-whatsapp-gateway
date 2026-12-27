// Leitor de verdade (ler.py): foto vira PDF, páginas viram imagem, leitura guardada pelo conteúdo e leitura adiantada.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), Database = require('better-sqlite3');
const { abrirBanco } = require('../banco');
const { criarLeitor } = require('../documentos/leitor');
const py = process.env.ARIA_PYTHON || 'python3';

test('foto → leitura → PDF → imagem; segunda leitura vem do banco; adianta o que chegou', async (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-ler-')); ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jpg = path.join(dir, 'foto.jpg');
  execFileSync(py, ['-c', "import sys;from PIL import Image;Image.new('RGB',(2400,1800),'white').save(sys.argv[1])", jpg]);
  const db = abrirBanco(':memory:'), l = criarLeitor({ db, python: py }), foto = fs.readFileSync(jpg);
  const a = await l.ler(foto); assert.equal(a.leitura.formato, 'foto'); assert.equal(a.leitura.certo, false);
  const pdf = await l.paraPdf(foto); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const im = await l.imagens(pdf); assert.equal(im.length, 1); assert.ok(im[0].base64.length > 100 && Math.max(im[0].largura, im[0].altura) <= 2400);
  l.guardarVisao(a.hash, { tipo: 'identidade' }); const t = Date.now(), b = await l.ler(foto); assert.ok(Date.now() - t < 50); assert.equal(b.visao.tipo, 'identidade');
  const w = path.join(dir, 'wa.db'), x = new Database(w); x.exec('CREATE TABLE messages (ts INTEGER, from_me INTEGER, saved_path TEXT, media_name TEXT, media_url TEXT)');
  const outra = path.join(dir, 'outra.jpg'); execFileSync(py, ['-c', "import sys;from PIL import Image;Image.new('RGB',(300,200),'gray').save(sys.argv[1])", outra]);
  x.prepare('INSERT INTO messages VALUES (?, 0, ?, ?, ?)').run(Math.floor(Date.now() / 1000), 'p', 'outra.jpg', '/media/outra.jpg'); x.close();
  await l.adiantar({ bancoWhats: w, pastaMidia: dir, intervalo: 1e9 })(); assert.equal(db.prepare('SELECT COUNT(*) n FROM leituras').get().n, 2);
  assert.equal((await l.ler(Buffer.from('isto não é um documento'))).leitura.formato, 'outro');
});
