// Leitor de verdade (ler.py): foto vira PDF, páginas viram imagem, leitura guardada pelo conteúdo e leitura adiantada.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { abrirBanco } = require('../banco');
const { criarLeitor } = require('../documentos/leitor');
const py = process.env.ARIA_PYTHON || 'python3';

test('foto → leitura → PDF → imagem; segunda leitura vem do banco', async (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-ler-')); ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jpg = path.join(dir, 'foto.jpg');
  execFileSync(py, ['-c', "import sys;from PIL import Image;Image.new('RGB',(2400,1800),'white').save(sys.argv[1])", jpg]);
  const db = abrirBanco(':memory:'), l = criarLeitor({ db, python: py }), foto = fs.readFileSync(jpg);
  const a = await l.ler(foto); assert.equal(a.leitura.formato, 'foto'); assert.equal(a.leitura.certo, false);
  const pdf = await l.paraPdf(foto); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const im = await l.imagens(pdf); assert.equal(im.length, 1); assert.ok(im[0].base64.length > 100 && Math.max(im[0].largura, im[0].altura) <= 2400);
  l.guardarVisao(a.hash, { tipo: 'identidade' }); const t = Date.now(), b = await l.ler(foto); assert.ok(Date.now() - t < 50); assert.equal(b.visao.tipo, 'identidade');
  assert.equal(l.jaLido(a.hash).visao.tipo, 'identidade'); assert.equal(l.jaLido('nada'), null);
  assert.equal((await l.ler(Buffer.from('isto não é um documento'))).leitura.formato, 'outro');
});

test('comprovante de pagamento: conta que recebeu, PF ou PJ, quem pagou e o dia certo em cada banco', () => {
  // Textos no formato de cada banco, com pagadores inventados.
  const T = [
    ['comprovante de pagamento pix valor: r$ 594,70 realizado em: 30/10/2026 - 17:13:34 solicitante: ana de tal cooperativa e conta origem: 0268/1-7 nome do destinatario: sp assessoria e servicos contabeis cnpj do destinatario: 27.977.026/0001-40 instituicao do destinatario: coop sicredi alt serra rs/sc nome do pagador: ana de tal cpf do pagador: ***.111.111-** emitido em: 02/11/2026', 'Sicredi PJ', 594.7, '2026-10-30', 'Ana De Tal'],
    ['comprovante bb r$ 167,20 09/12/2026 as 17:13:22 pix enviado recebedor simone barp pegoraro cpf ***.699.740-** instituicao 92555150 coop sicredi alt serra rs/ chave pix 00069974000 pagador beto de tal * cpf ***.222.222-** instituicao 00000000 bco do brasil s.a.', 'Sicredi PF', 167.2, '2026-12-09', 'Beto De Tal'],
    ['comprovante de pix r$ 334,40 realizado em 21/12/2026 as 16:45:07 de carla de tal cpf: ***.333.333-** instituicao: itau unibanco s.a para simone barp pegoraro cpf: ***699740** instituicao: sicredi altos da serra rs chave pix: 00069974000', 'Sicredi PF', 334.4, '2026-12-21', 'Carla De Tal'],
    ['comprovante de transferencia 13 dez 2026 - 17:20:41 valor r$ 334,40 tipo de transferencia pix destino nome pegoraro & rigon ltda cnpj 27.977.026/0001-40 instituicao banco do brasil origem nome davi de tal instituicao nu pagamentos', 'Banco do Brasil PJ', 334.4, '2026-12-13', 'Davi De Tal'],
    ['caixa comprovante de pix pix enviado 21/10/2026, 12:45:00 valor r$ 1.896,00 recebedor nome pegoraro & rigon ltda cnpj 27.977.026/0001-40 instituicao cresol pagador nome eva de tal cpf *** instituicao caixa economica federal chave pix 27.977.026/0001-40', 'Cresol PJ', 1896, '2026-10-21', 'Eva De Tal'],
    ['comprovante de pagamento pix valor: r$ 400,00 realizado em: 24/10/2026 solicitante: simone barp pegoraro nome do destinatario: fulano de tal cpf do destinatario: ***.444.444-** nome do pagador: s b pegoraro ltda cnpj do pagador: 27.977.026/0001-40', null, 400, '2026-10-24', null],
  ];
  const cod = "import sys,json;sys.dont_write_bytecode=True;sys.path.insert(0,sys.argv[1]);import ler;sys.stdout.reconfigure(encoding='utf-8');print(json.dumps([dict(ler.pagamento(t),nome=ler.rotular('comprovante_pagamento',t)[1]) for t in json.loads(sys.argv[2])]))";
  const r = JSON.parse(execFileSync(py, ['-c', cod, path.join(__dirname, '..', 'documentos'), JSON.stringify(T.map((x) => x[0]))]).toString());
  r.forEach((p, i) => { const [, banco, valor, data, pagador] = T[i]; assert.deepEqual([p.banco, p.valor, p.data, p.pagador, p.para_nos], [banco, valor, data, pagador, !!banco], T[i][0].slice(0, 60)); });
  assert.equal(r[4].nome, 'R$ 1.896,00 - Cresol PJ'); assert.equal(r[5].nome, 'R$ 400,00');
});
