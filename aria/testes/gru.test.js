// "Quais GRUs vencem antes?" — por script, sem o Claude. Dados inventados.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { entender, responder } = require('../gru');
const { criarConsultas } = require('../consultas');

test('entende as perguntas de vencimento de GRU; o resto fica com o Claude', () => {
  for (const f of ['Quais taxas de GRU irão vencer antes?', 'Aria, quais GRUs vencem primeiro?', 'quais as próximas gru a vencer', 'Qual guru vence antes', 'me mostra as GRUs pendentes por ordem de vencimento', 'qual GRU devo pagar primeiro?', 'quais taxas estão perto de vencer'])
    assert.deepEqual(entender(f), { ate: null, vencidas: false }, f);
  assert.equal(entender('Tem alguma GRU vencida?').vencidas, true); assert.equal(entender('tem GRU atrasada').vencidas, true);
  assert.equal(entender('quais GRUs vencem nos próximos 10 dias?').ate, 10); assert.equal(entender('GRUs que vencem em duas semanas').ate, 14);
  assert.equal(entender('quais GRU vencem essa semana').ate, 7); assert.equal(entender('qual GRU vence hoje?').ate, 0); assert.equal(entender('tem GRU vencendo amanhã').ate, 1);
  for (const f of ['Quais GRUs estão pendentes?', 'quando vence a GRU do João da Silva?', 'quais guias de tráfego vencem primeiro', 'qual o valor da taxa de renovação de CRAF', 'quais CRAFs vencem antes', 'GRU do Fulano vence quando e mande no whatsapp dele', 'quais GRUs não vencem este mês', ''])
    assert.equal(entender(f), null, f);
});

const X = (cliente, dias, extra) => ({ cliente, tipo: 'Renovação de CRAF', taxa: 88, protocolo: '1', vence: '2027-01-05', dias, ...extra });
test('resposta: vencidas, período, sem data e nada pendente', () => {
  const d = { gru: [X('Ana', -3, { vence: '2026-12-26' }), X('Beto', 4), X('Caio', 20, { vence: '2027-01-18', protocolo: null })], sem_data: [X('Dani', null, { vence: null })] };
  let [fala, tela] = responder(d, { ate: null, vencidas: false }).split('\n---\n');
  assert.match(fala, /^Uma GRU já venceu: a de Ana, Renovação de CRAF, há 3 dias\. A GRU que vence em seguida é a de Beto, .*no dia 05\/01\/2027, daqui a 4 dias\. São 4 pendentes ao todo\. 1 está sem a data do protocolo/);
  assert.equal(tela.split('\n').length, 4); assert.match(tela, /^- 26\/12\/2026 \(vencida há 3 dias\): Ana, Renovação de CRAF, R\$ 88,00, protocolo 1\n- 05\/01\/2027 \(faltam 4 dias\): Beto/); assert.match(tela, /sem data de protocolo: Dani/);
  [fala, tela] = responder(d, { ate: 10, vencidas: false }).split('\n---\n'); assert.match(fala, /Uma vence nos próximos 10 dias/); assert.doesNotMatch(tela, /Caio/);
  assert.match(responder(d, { ate: 0, vencidas: false }), /Nenhuma vence hoje\. A próxima é a de Beto/);
  assert.match(responder(d, { ate: null, vencidas: true }), /^Há uma GRU vencida, R\$ 88,00 no total\. É a de Ana/); assert.match(responder({ gru: [X('Beto', 1)], sem_data: [] }, { ate: null, vencidas: true }), /Nenhuma GRU está vencida\. A próxima/);
  assert.match(responder({ gru: [X('Beto', 1)], sem_data: [] }, { ate: null, vencidas: false }), /é a de Beto, Renovação de CRAF, amanhã\. É 1 pendente/);
  assert.equal(responder({ gru: [], sem_data: [] }, {}), 'Não há nenhuma GRU pendente. Tudo em dia.');
});

test('conta no Python: protocolo + 30 dias, na ordem, com a regra da página', { skip: !process.env.ARIA_PYTHON && 'sem ARIA_PYTHON' }, async (ctx) => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-gru-')), dia = (n) => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const P = (id, n, x) => ({ id, ClienteId: 1, ClienteNome: 'C' + id, TipoProcesso: 'Guia de Tráfego', Status: 'Em análise', DataProtocoloSistema: n == null ? '' : dia(n) + 'T00:00:00Z', NumeroProtocolo: 'p' + id, ...x });
  const arq = { clientes: [{ id: 1, Title: 'C' }], armas: [], documentos: [], orcamentos: [], demandas: [], taxas_padrao: { 'Guia de Tráfego': 20 },
    processos: [P(1, -5), P(2, -40), P(3, -28, { DadosEspecificosJSON: '{"armaIds":["1","2"]}' }), P(4, null), P(5, -35, { GruPaga: true }), P(6, -35, { Status: 'Deferido' }), P(7, -35, { Status: 'A Protocolar', NumeroProtocolo: '' })] };
  for (const [n, v] of Object.entries(arq)) fs.writeFileSync(path.join(pasta, n + '.json'), JSON.stringify(v));
  const c = criarConsultas({ pastaDados: pasta }); ctx.after(() => { c.desligar(); fs.rmSync(pasta, { recursive: true, force: true }); });
  const r = await c.consultar('vencimentos_gru', {});
  assert.deepEqual(r.gru.map((x) => [x.cliente, x.dias, x.taxa]), [['C2', -10, 20], ['C3', 2, 40], ['C1', 25, 20]]); assert.equal(r.gru[2].vence, dia(25)); assert.deepEqual(r.sem_data.map((x) => x.cliente), ['C4']);
});
