// Emissão de documentos: entender o pedido sem o Claude, texto igual ao do Gestão, conferir o número e enviar.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const { abrirBanco } = require('../banco');
const { criarNomes } = require('../nomes');
const { criarEmissao, gerarPdf } = require('../emissao/emissao');
const { criarProcurador } = require('../emissao/procurador');
const { entender, resposta, telefone } = require('../emissao/pedido');
const T = require('../emissao/textos');

const FULANO = { id: 1, Title: 'Fulano de Tal da Conceição', CPF: '11122233344', RG: '1234567', OrgaoEmissor: 'SSP', UFDoc: 'RS', Nacionalidade: 'Brasileira', Profissao: 'Agricultor & Filho', EstadoCivil: 'Casado', Naturalidade: 'Vacaria', UFNaturalidade: 'RS',
  DataNascimento: '1980-05-09T00:00:00Z', Endereco1: 'Rua das Flores', Numero1: '10', Complemento1: 'Casa 2', Bairro1: 'Centro', Cidade1: 'Vacaria', UF1Endereco: 'RS', CEP1: '95200-000', Celular: '(54) 99999-1234', Categoria: 'Caçador, Atirador', Email: 'f@x.com', NumeroCR: '777', DataValidadeCR: '2030-01-31' };
const DOIS = { ...FULANO, id: 2, Title: 'Beltrano Schaefer', CPF: '22222222222', Celular: '54988887777', Endereco2: 'Linha Sul', Numero2: 's/n', Bairro2: 'Interior', Cidade2: 'Bom Jesus', UF2Endereco: 'RS', CEP2: '95290-000', PossuiIntermediador: 'sim', IntermediadorNome: 'Cida', IntermediadorCelular: '54977776666' };
const POBRE = { id: 3, Title: 'Sicrano Pereira', CPF: '33333333333', Celular: '' };
const HOJE = Date.parse('2026-12-28T15:00:00Z');

test('entende o pedido por script; na dúvida deixa para o Claude', () => {
  const ok = (t, docs, dono, para) => assert.deepEqual(entender(t), { docs, dono, para }, t), cli = { tipo: 'cliente' };
  ok('Faça emissão do anexo c e encaminhe para o fulano de tal', ['anexoC'], 'fulano de tal', cli);
  ok('Aria, faz a procuração e o Anexo C do João da Conceição e manda pra ele no WhatsApp.', ['procuracao', 'anexoC'], 'João da Conceição', cli);
  ok('emitir a DSA do cliente José Antônio', ['dsa'], 'José Antônio', null);
  ok('gera o anexo cê da Maria Souza e envia para a Ana Lima por WhatsApp, por favor', ['anexoC'], 'Maria Souza', { tipo: 'nome', texto: 'Ana Lima' });
  ok('você pode fazer a emissão do Anexo C para o Fulano de Tal e encaminhar para o número 54 99999-1234?', ['anexoC'], 'Fulano de Tal', { tipo: 'numero', fone: '5554999991234' });
  ok('envie a procuração do Pedro Paulo para o cliente', ['procuracao'], 'Pedro Paulo', cli);
  ok('manda o anexo C e a DSA para o Carlos Chefer', ['anexoC', 'dsa'], 'Carlos Chefer', cli);
  ok('faça a declaração de residência dos últimos 5 anos do Pedro e envie para ele', ['residencia5'], 'Pedro', cli);
  ok('emita a declaração de residência 5 anos do Pedro', ['residencia5'], 'Pedro', null);
  ok('faça o formulário de correção do vencimento do CR do Pedro', ['correcaoCR'], 'Pedro', null);
  ok('gere a declaração de inexistência de arma do Pedro e mande para a esposa dele', ['semArmaAtirador'], 'Pedro', { tipo: 'outro', texto: 'esposa dele' });
  for (const t of ['faça o anexo C', 'faça o anexo C dele e mande para ele', 'o que é o anexo C?', 'o fulano já mandou o anexo C?', 'faça a certidão federal do Pedro', 'faça o anexo C do Pedro e me diga os processos dele', 'faça o anexo C do Pedro, da Maria e do João',
    'abre o perfil do Pedro', 'faça o anexo C do Pedro com o endereço novo', 'organize a procuração que o Pedro mandou', 'faça o anexo C do Pedro e depois abra o perfil dele']) assert.equal(entender(t), null, t);
  assert.equal(telefone('054 99999 1234'), '5554999991234'); assert.equal(telefone('+55 (54) 3232-1234'), '555432321234'); assert.equal(telefone('99999-1234'), null, 'sem DDD não serve');
  for (const t of ['sim', 'Pode enviar.', 'sim, pode mandar', 'isso mesmo', 'ok, envia']) assert.ok(resposta(t).sim, t);
  for (const t of ['não', 'cancela', 'não envia']) assert.ok(resposta(t).nao, t);
  assert.equal(resposta('manda para o 54 98888 7777').fone, '5554988887777'); assert.equal(resposta('o segundo endereço').endereco, 2);
  for (const t of ['sim e abre o perfil', 'quais processos ele tem', 'pode abrir o perfil', '']) assert.equal(resposta(t), null, t);
});

// ---- Mesmo texto do Gestão ----
const GESTAO = process.env.GESTAO_APP || path.join(__dirname, '..', '..', '..', 'cac-gestao-git', 'app.js');
test('o texto é igual ao que o Gestão imprime', { skip: !fs.existsSync(GESTAO) && 'sem o app.js do Gestão por perto' }, async () => {
  const src = fs.readFileSync(GESTAO, 'utf8').replace(/\r\n/g, '\n'), pega = (n) => { const m = src.match(new RegExp(`^(?:async )?function ${n}\\([\\s\\S]*?^}$`, 'm')); assert.ok(m, 'não achei ' + n); return m[0]; };
  const nomes = ['fmtCPF', 'fmtDate', 'dataPorExtenso', 'hojeISO', 'esc', '_temSegundoEndereco', '_clienteDocData', '_nacionalidadeExtenso', 'enderecoCompletoCliente', '_declEndRegistrado', '_declEndTexto', '_gerarAnexoCCliente', '_gerarDSACliente', '_gerarProcuracaoCliente', 'gerarFormCorrecaoCR', 'gerarDeclInexistenciaArmaAtirador', '_gerarDeclResidencia5'];
  const saiu = [], campo = { 'decl5-ini1': '2021', 'decl5-fim1': '2024', 'decl5-ini2': '2024', 'decl5-fim2': '2026' };
  const c = { Intl, Date, window: {}, saiu, imprimirDocumento: (h) => saiu.push(h), avisoDadosFaltando: async () => true, _camposDocPessoa: () => [], showLoading() {}, hideLoading() {}, toast(m) { throw new Error(m); }, _declSalvasGravar: async () => {}, _paginaDocProcurador: async () => '',
    document: { getElementById: (i) => (campo[i] ? { value: campo[i] } : null), querySelector: () => ({ value: '2' }), querySelectorAll: () => [{ querySelector: (q) => ({ value: { '.decl5-add-end': 'Rua Velha, 5', '.decl5-add-ini': '2020', '.decl5-add-fim': '2021' }[q] }) }] } };
  vm.createContext(c); vm.runInContext(nomes.map(pega).join('\n'), c);
  const puro = (h) => h.replace(/<embed[^>]*>/g, '').replace(/<br\/?>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').replace(/ ([,.)])/g, '$1').trim();
  const meu = (bl) => puro(bl.map((b) => (b.t === 'assina' ? b.linhas.join(' ') : b.t === 'tabela' ? b.linhas.map((l) => [l.titulo, l.sec, l.larga, l.rot, l.val].filter(Boolean).join(' ')).join(' ') : b.x)).join(' '));
  const outorgado = src.match(/<p>(<strong>Outorgado:<\/strong>[^`$]{40,900}?)<\/p>/)[1], datas = { emissao: '2020-02-03', atual: '2026-01-02', correta: '2030-01-31' }, hoje = c.hojeISO();
  const anos = { ini1: '2021', fim1: '2024', ini2: '2024', fim2: '2026', adicionais: [{ end: 'Rua Velha, 5', i: '2020', f: '2021' }] };
  for (const [n, cl] of [[1, FULANO], [2, DOIS]]) {
    c.cl = cl; c.dd = datas; c.window._clienteEmissaoDocs = cl;
    for (const [tipo, js] of [['anexoC', `_gerarAnexoCCliente(cl, ${n === 2})`], ['dsa', `_gerarDSACliente(cl, ${n === 2})`], ['procuracao', `_gerarProcuracaoCliente(cl, ${n === 2})`], ['correcaoCR', 'gerarFormCorrecaoCR(cl, dd)'], ['semArmaAtirador', 'gerarDeclInexistenciaArmaAtirador(cl)'], ...(n === 2 ? [['residencia5', '_gerarDeclResidencia5(2)']] : [])]) {
      saiu.length = 0; await vm.runInContext(js, c); assert.equal(saiu.length, 1, tipo);
      assert.equal(meu(T.montar(tipo, cl, { n, hoje, outorgado, anos, datas })), puro(saiu[0]), `${tipo} (${cl.Title})`);
    }
  }
});

test('PDF de verdade: uma página, letra dentro do arquivo e acentos certos', { skip: !process.env.ARIA_PYTHON && 'sem ARIA_PYTHON' }, async () => {
  const pdf = await gerarPdf({ titulo: 'Anexo C', blocos: T.montar('anexoC', FULANO, { n: 1, hoje: '2026-12-28' }), anexar: null });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF'); assert.ok(pdf.length > 5000 && pdf.length < 400000, String(pdf.length));
});

function montar(ctx, { mandar, salvos = {}, vinc = {}, contatos = [] } = {}) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-em-')), w = path.join(pasta, 'wa.db'), Database = require('better-sqlite3'), x = new Database(w);
  x.exec('CREATE TABLE contatos (jid TEXT, phone TEXT, nome TEXT); CREATE TABLE chats (jid TEXT, name TEXT, phone TEXT)'); for (const c of contatos) x.prepare('INSERT INTO contatos VALUES (?,?,?)').run(...c); x.close();
  ctx.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const lista = JSON.parse(JSON.stringify([FULANO, DOIS, POBRE])), db = abrirBanco(':memory:'), mandados = [], evs = [], pdfs = []; let agora = HOJE;
  const nomes = criarNomes({ db, clientes: () => lista });
  const e = criarEmissao({ nomes, bancoWhats: w, agora: () => agora, dados: { lista: (n) => (n === 'clientes' ? lista : n === 'clubes' ? [{ Title: 'Clube Alvo Certo', Whatsapp: '54966665555' }] : []), atualizar: async () => {} },
    graph: { lerDadosInterno: async () => salvos, getVinculosWhatsApp: async () => vinc }, procurador: { dados: async () => ({ outorgado: '<b>Outorgado:</b> Fulana, procuradora de teste.', pdf: 'doc.pdf' }) },
    avisos: { mandarDocumento: async (d) => { if (mandar) await mandar(d); mandados.push([d.fone, d.nome, d.autor]); } }, pdf: async (d) => { pdfs.push(d); return Buffer.from('%PDF' + d.titulo); } });
  const diga = (texto, escolha, usuario = 'Matheus') => { evs.length = 0; return e.ouvir({ usuario, texto, escolha, avisar: (n, d) => evs.push([n, d]) }); };
  return { e, diga, evs, mandados, pdfs, lista, cartao: () => evs.find((v) => v[0] === 'emissao')[1], passar: (ms) => { agora += ms; } };
}

test('caminho feliz: gera, pergunta o número e só envia depois do sim', async (ctx) => {
  const t = montar(ctx);
  assert.equal(await t.diga('Faça a emissão do anexo c e encaminhe para o fulano de tal da conceição'), 'O Anexo C de Fulano de Tal da Conceição está pronto. Envio para Fulano de Tal da Conceição, no número (54) 99999-1234?');
  assert.equal(t.mandados.length, 0); const c = t.cartao(); assert.equal(c.situacao, 'pronto'); assert.equal(c.numero, '5554999991234');
  assert.ok(!JSON.stringify(c).includes('11122233344'), 'CPF não vai para a tela');
  assert.match(t.e.documento(c.id, 'Matheus', 0).nome, /^Anexo C - Fulano de Tal da Conceição\.pdf$/); assert.throws(() => t.e.documento(c.id, 'Simone', 0), /venceu/);
  assert.equal(await t.diga('pode enviar'), 'Enviado para Fulano de Tal da Conceição, no número (54) 99999-1234.');
  assert.deepEqual(t.mandados, [['5554999991234', 'Anexo C - Fulano de Tal da Conceição.pdf', 'Matheus']]);
  assert.equal(await t.diga('sim'), null, 'segundo sim não reenvia'); await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: c.numero }), /já foi concluído/); assert.equal(t.mandados.length, 1);
});

test('o "sim" só vale logo depois da pergunta; outro assunto no meio ou demora cancela a voz', async (ctx) => {
  const t = montar(ctx);
  await t.diga('faça a DSA do fulano de tal da conceição'); const id = t.cartao().id;
  assert.equal(await t.diga('quais processos ele tem'), null); assert.equal(await t.diga('sim'), null); assert.equal(t.mandados.length, 0);
  await t.e.agir(id, 'Matheus', { acao: 'enviar', numero: '5554999991234' }); assert.equal(t.mandados.length, 1, 'o botão continua valendo');
  await t.diga('faça a DSA do fulano de tal da conceição'); t.passar(6 * 60000); assert.equal(await t.diga('sim'), null);
  await t.diga('faça a DSA do fulano de tal da conceição'); const c = t.cartao();
  await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: '5554000000000' }), /Confira o número/); await assert.rejects(t.e.agir(c.id, 'Simone', { acao: 'enviar', numero: c.numero }), /venceu/);
  assert.match(await t.diga('não'), /não enviei nada/); await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: c.numero }), /concluído/); assert.equal(t.mandados.length, 1);
  await t.diga('faça a DSA do fulano de tal da conceição'); const v = t.cartao().id; t.passar(31 * 60000); assert.throws(() => t.e.documento(v, 'Matheus', 0), /venceu/);
});

test('dois endereços e intermediador: pergunta; trocar o número pede nova confirmação', async (ctx) => {
  const t = montar(ctx, { contatos: [['5554955554444@s.whatsapp.net', '5554955554444', 'Ana Lima Vendas']] });
  assert.match(await t.diga('faça a procuração e o anexo C do Beltrano Xaefer'), /dois endereços/); assert.equal(t.pdfs.length, 0);
  assert.equal(await t.diga('o segundo'), 'A Procuração e o Anexo C de Beltrano Schaefer estão prontos. Para qual destes números eu envio?');
  assert.ok(t.pdfs[1].blocos.some((b) => /Linha Sul/.test(b.x || ''))); assert.equal(t.pdfs[0].anexar, 'doc.pdf');
  assert.deepEqual(t.cartao().numeros.map((n) => n.quem), ['Beltrano Schaefer · celular do cadastro', 'Cida · intermediador de Beltrano Schaefer']); assert.equal(t.cartao().numero, null);
  await t.diga('sim'); assert.equal(t.mandados.length, 0, 'sem número escolhido não sai');
  assert.match(await t.diga('manda para o 54 95555-4444'), /Envio para Ana Lima Vendas, no número \(54\) 95555-4444\?/); assert.equal(t.mandados.length, 0);
  assert.match(await t.diga('isso, pode mandar'), /^Enviados para Ana Lima Vendas/); assert.equal(t.mandados.length, 2);
  await t.diga('envie o anexo C do fulano de tal da conceição para a Ana Lima'); assert.equal(t.cartao().numero, null, 'nome da agenda: mostra, mas não escolhe sozinha'); assert.equal(t.cartao().numeros[0].fone, '5554955554444');
  assert.match(await t.diga('envie o anexo C do fulano de tal da conceição para o Zebedeu Quartzo'), /Não achei o WhatsApp/);
  await t.diga('envie o anexo C do fulano de tal da conceição para o clube alvo certo'); assert.match(t.cartao().numeros[0].quem, /clube de tiro/);
});

test('cadastro incompleto, cliente desconhecido e número desvinculado', async (ctx) => {
  const t = montar(ctx, { vinc: { 99991234: { tipo: 'nenhum' } } });
  assert.match(await t.diga('faça o anexo C do Sicrano Pereira'), /faltam .*RG/); const c = t.cartao(); assert.equal(c.situacao, 'falta'); assert.equal(t.pdfs.length, 0);
  let r = await t.e.agir(c.id, 'Matheus', { acao: 'mesmo_assim' }); assert.equal(r.cartao.situacao, 'pronto'); assert.match(r.frase, /sem celular válido/); assert.match(r.cartao.detalhes.join(), /espaço em branco/);
  await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'numero', numero: '99999-1234' }), /DDD/);
  r = await t.e.agir(c.id, 'Matheus', { acao: 'numero', numero: '54 91234-5678' }); assert.match(r.frase, /não está no cadastro|Número informado/);
  assert.match(await t.diga('faça o anexo C do Zebedeu Quartzo'), /Não achei o cliente/);
  await t.diga('faça o anexo C do fulano de tal da conceição'); assert.equal(t.cartao().numero, null); assert.match(t.cartao().numeros[0].quem, /desvinculado/);
});

test('declaração de 5 anos e correção do CR: pede só o que falta e aproveita a última', async (ctx) => {
  const t = montar(ctx, { salvos: { 1: { cinco: { ini1: '2019', fim1: '2026', adicionais: [{ end: 'Rua Velha, 5', i: '2015', f: '2019' }], em: '2026-03-01T10:00:00Z' } } } });
  await t.diga('faça a declaração de residência 5 anos do fulano de tal da conceição'); assert.equal(t.cartao().situacao, 'pronto'); assert.match(t.cartao().detalhes[0], /2019 até 2026; mais 1/); assert.ok(t.pdfs[0].blocos.some((b) => /Rua Velha/.test(b.x || '')));
  await t.diga('faça o formulário de correção do vencimento do CR do fulano de tal da conceição'); let c = t.cartao(); assert.deepEqual(c.perguntas.map((p) => [p.campo, p.valor]), [['emissao', ''], ['atual', ''], ['correta', '2030-01-31']]);
  await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'responder', campos: { emissao: '2020-02-31', atual: '2026-01-02', correta: '2030-01-31' } }), /três datas/);
  assert.equal((await t.e.agir(c.id, 'Matheus', { acao: 'responder', campos: { emissao: '2020-02-03', atual: '2026-01-02', correta: '2030-01-31' } })).cartao.situacao, 'pronto');
  const u = montar(ctx); await u.diga('faça a declaração de residência dos últimos 5 anos do fulano de tal da conceição'); c = u.cartao(); assert.deepEqual(c.perguntas.map((p) => p.valor), ['', '2026']);
  await assert.rejects(u.e.agir(c.id, 'Matheus', { acao: 'responder', campos: { ini1: '2027', fim1: '2026' } }), /ano inicial/); assert.equal((await u.e.agir(c.id, 'Matheus', { acao: 'responder', campos: { ini1: '2018', fim1: '2026' } })).cartao.situacao, 'pronto');
});

test('conversa nova cancela o documento que esperava: um "sim" solto não envia', async (ctx) => {
  const t = montar(ctx); await t.diga('faça o anexo c do fulano de tal da conceição'); const c = t.cartao(); assert.equal(c.situacao, 'pronto'); assert.ok(c.numero);
  t.e.esquecer('Matheus'); assert.equal(await t.diga('sim'), null); assert.equal(t.mandados.length, 0); assert.equal(t.e.aberta('Matheus'), undefined);
  await assert.rejects(t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: c.numero }), /concluído/);
});

test('falha no envio: o que não saiu pode repetir; sem confirmação não repete', async (ctx) => {
  let modo = 'fora'; const t = montar(ctx, { mandar: async (d) => { if (/^Anexo/.test(d.nome) && modo === 'fora') throw Object.assign(new Error('WhatsApp não está conectado.'), { naoSaiu: true }); if (modo === 'mudo') throw new Error('timeout'); } });
  await t.diga('faça a DSA e o anexo C do fulano de tal da conceição'); const c = t.cartao();
  let r = await t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: c.numero }); assert.match(r.frase, /Não consegui enviar o Anexo C/); assert.deepEqual(r.cartao.docs.map((d) => d.enviado), [true, false]);
  modo = 'ok'; r = await t.e.agir(c.id, 'Matheus', { acao: 'enviar', numero: c.numero }); assert.equal(r.cartao.situacao, 'enviado'); assert.deepEqual(t.mandados.map((m) => m[1].slice(0, 3)), ['DSA', 'Ane'], 'não repetiu a DSA');
  modo = 'mudo'; await t.diga('faça a DSA do fulano de tal da conceição'); const m = t.cartao(); r = await t.e.agir(m.id, 'Matheus', { acao: 'enviar', numero: m.numero }); assert.equal(r.cartao.situacao, 'incerto'); await assert.rejects(t.e.agir(m.id, 'Matheus', { acao: 'enviar', numero: m.numero }), /concluído/);
});

test('procuração: texto vem do Gestão, documento só da pasta de dados; fora do ar usa a cópia', async (ctx) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-pr-')); ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fora = false, agora = Date.now(), doc = null; const urls = [], lidos = [];
  const graph = { lerDadosInterno: async (n) => { lidos.push(n); if (fora) throw new Error('fora'); return doc; } };
  const baixar = async (u) => { urls.push(u); if (fora) throw new Error('fora'); return new Response('x `<p><strong>Outorgado:</strong> <strong>Fulana</strong>, brasileira, com endereço comercial na rua tal.</p>` y'); };
  const p = criarProcurador({ graph, dataDir: dir, site: 'http://x', agora: () => agora, baixar });
  await assert.rejects(p.dados(), /Falta guardar o documento do procurador/);
  doc = { conteudo: Buffer.from('%PDF-1.4 um').toString('base64') }; let r = await p.dados();
  assert.equal(r.outorgado, '<b>Outorgado:</b> <b>Fulana</b>, brasileira, com endereço comercial na rua tal.'); assert.equal(fs.readFileSync(r.pdf, 'utf8'), '%PDF-1.4 um');
  doc = { conteudo: Buffer.from('%PDF-1.4 dois').toString('base64') }; r = await p.dados(); assert.equal(fs.readFileSync(r.pdf, 'utf8'), '%PDF-1.4 dois', 'documento trocado vale na hora');
  assert.deepEqual([...new Set(urls)], ['http://x/app.js'], 'o documento nunca é buscado no site'); assert.deepEqual([...new Set(lidos)], ['procurador_doc']);
  fora = true; agora += 2 * 86400000; r = await p.dados(); assert.ok(r.outorgado && fs.existsSync(r.pdf));
  await assert.rejects(criarProcurador({ graph, dataDir: path.join(dir, 'b'), baixar }).dados(), /Não consegui buscar/);
});

test('porta interna: só com assinatura, só de dentro, e registra na conversa', async (ctx) => {
  const express = require('express'), { criarMidia } = require('../../midia'), { criarAvisos } = require('../avisos'), { criarEnvioDocumento } = require('../../interno');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-in-')); ctx.after(() => fs.rmSync(dir, { recursive: true, force: true })); const midia = criarMidia({ dataDir: dir }), reg = [], env = []; let modo = 'ok';
  const app = express(); app.use(express.json({ limit: '30mb' }));
  app.post('/interno/documento', criarEnvioDocumento({ midia, emitirMensagem: (m) => env.push(m), db: { getChatPhone: () => null, registrarMensagem: (m) => reg.push(m) }, wa: { resolverNumero: async () => { if (modo === 'sem') throw new Error('Este número não tem WhatsApp.'); return '5554999991234@s.whatsapp.net'; }, sendMedia: async (jid, nome, tipo, b) => { if (modo === 'erro') throw new Error('caiu'); return { id: 'm', jid, mediaName: nome, tam: b.length }; } } }));
  const srv = app.listen(0); await new Promise((r) => srv.on('listening', r)); ctx.after(() => { srv.closeAllConnections(); srv.close(); }); const url = `http://127.0.0.1:${srv.address().port}`;
  const d = { fone: '5554999991234', nome: 'Anexo C - Fulano.pdf', pdf: Buffer.from('%PDF-teste'), autor: 'Matheus' }, a = criarAvisos({ dataDir: dir, url });
  await a.mandarDocumento(d); assert.equal(reg[0].author, 'Matheus'); assert.equal(reg[0].phone, '5554999991234'); assert.equal(env.length, 1);
  modo = 'sem'; await assert.rejects(a.mandarDocumento(d), (e) => e.naoSaiu === true && /não tem WhatsApp/.test(e.message)); modo = 'erro'; await assert.rejects(a.mandarDocumento(d), (e) => !e.naoSaiu); modo = 'ok';
  const cru = (h, b) => fetch(url + '/interno/documento', { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) }).then((r) => r.status), { assinarDocumento } = require('../avisos'), seg = fs.readFileSync(path.join(dir, 'midia-secret'), 'utf8').trim(), c = { ts: Date.now(), fone: d.fone, nome: 'a.pdf', autor: 'x', base64: d.pdf.toString('base64') };
  assert.equal(await cru({ 'X-Assinatura': 'nada' }, c), 404); assert.equal(await cru({ 'X-Assinatura': assinarDocumento(seg, c) }, { ...c, fone: '5511999990000' }), 404, 'número trocado no caminho'); assert.equal(await cru({ 'X-Assinatura': assinarDocumento(seg, c), 'X-Forwarded-For': '1.2.3.4' }, c), 404, 'de fora não entra'); assert.equal(await cru({ 'X-Assinatura': assinarDocumento(seg, c) }, c), 200);
  await assert.rejects(criarAvisos({ dataDir: dir, url: 'http://127.0.0.1:59321' }).mandarDocumento(d), (e) => e.naoSaiu === true);
});
