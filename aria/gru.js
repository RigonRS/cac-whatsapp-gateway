// ============================================================
// ARIA — "Quais GRUs vencem antes?" respondido por script, sem usar o Claude.
// Vencimento = data do protocolo + 30 dias, a mesma regra da página Pagamentos de GRU do Gestão
// (a conta fica em consultas/consultas.py, vencimentos_gru).
// Sobrou qualquer palavra que não seja desta pergunta (nome de cliente, outro assunto): devolve null
// e o Claude assume.
// ============================================================
const { plano } = require('./emissao/pedido');

const GRU = /\b(?:grus?|gurus?|jews?|crus?|g r u|guias? de recolhimento|taxas?)\b/;
const VENCE = /\b(?:venc\w*|prazos?|atrasad[ao]s?|urgentes?)\b/;
const PAGAR_ANTES = /\bpagar\b.*\b(?:primeir[ao]s?|antes)\b|\b(?:primeir[ao]s?|antes)\b.*\bpagar\b/;
const DEZ = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, doze: 12, quinze: 15, vinte: 20, trinta: 30 };
const SOLTAS = new Set(`a o as os e de da do das dos em no na nos nas ao aos um uma uns umas que qual quais quando quanto quantas quantos tem tenho temos ha existe existem alguma algum algumas alguns
 me mim diga dizer diz mostra mostre mostrar lista liste listar ver veja verifica verifique verificar confere confira conferir consulta consulte consultar leia ler fala fale traga quero preciso saber pode poderia consegue
 vai vao ira irao estao esta sao e ser para pra por pelo pela com conforme pela ordem data datas mais menos antes primeiro primeira primeiros primeiras proximo proxima proximos proximas ultimo ultimas logo cedo ja ainda
 pagar pago paga pagas pagos pagamento pagamentos aberto abertas aberta pendente pendentes falta faltam faltando processo processos cliente clientes todas todos toda todo hoje agora atual atuais nossas nossos nossa minhas
 governo oficial oficiais recolhimento guia guias vencimento vencimentos perto proximidade sequencia lugar devo devemos temos deve devem e se eu voce gente equipe escritorio favor aria oi ola bom boa dia tarde noite`.split(/\s+/));

function entender(bruto) {
  let t = plano(String(bruto || '').normalize('NFC')).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 160 || !GRU.test(t) || !(VENCE.test(t) || PAGAR_ANTES.test(t))) return null;
  if (/\bnao\b/.test(t)) return null;
  const p = { ate: null, vencidas: false };
  const tira = (re, fn) => { const m = t.match(re); if (m) { fn(m); t = t.replace(re, ' '); } };
  tira(/\b(?:n[oa]s? |em |dentro de |ate )?(?:proximos? |proximas? )?(\d{1,3}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|doze|quinze|vinte|trinta) (dias?|semanas?)\b/, (m) => { p.ate = (Number(m[1]) || DEZ[m[1]]) * (m[2][0] === 's' ? 7 : 1); });
  tira(/\b(?:n?ess?[ae]|n?est[ae]|na|da|proxima|n?a proxima) semana\b/, (m) => { p.ate = /proxima/.test(m[0]) ? 14 : 7; });
  tira(/\bamanha\b/, () => { p.ate = 1; });
  tira(/\b(?:vence|vencem|vencendo|vencer) hoje\b/, () => { p.ate = 0; });
  if (/\b(?:vencid[ao]s?|atrasad[ao]s?|venceu|venceram)\b/.test(t)) p.vencidas = true;
  const sobra = t.replace(new RegExp(GRU, 'g'), ' ').replace(new RegExp(VENCE, 'g'), ' ').split(' ').filter((w) => w && !SOLTAS.has(w));
  return sobra.length ? null : p;
}

const reais = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const br = (iso) => iso.split('-').reverse().join('/');
const dias = (n) => `${n} ${n === 1 ? 'dia' : 'dias'}`;
const quando = (d) => (d < 0 ? `vencida há ${dias(-d)}` : d === 0 ? 'vence hoje' : d === 1 ? 'vence amanhã' : `faltam ${dias(d)}`);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const MAX = 30;

function responder(d, p) {
  const todas = d.gru || [], sem = d.sem_data || [];
  if (!todas.length && !sem.length) return 'Não há nenhuma GRU pendente. Tudo em dia.';
  const vencidas = todas.filter((x) => x.dias < 0), aVencer = todas.filter((x) => x.dias >= 0);
  let lista = todas, fala = [];
  const uma = (x) => `a de ${x.cliente}, ${x.tipo}`;
  if (p.vencidas) {
    lista = vencidas;
    fala.push(vencidas.length ? `${vencidas.length === 1 ? 'Há uma GRU vencida' : `Há ${vencidas.length} GRUs vencidas`}, ${reais(vencidas.reduce((s, x) => s + x.taxa, 0))} no total. ${vencidas.length === 1 ? 'É' : 'A mais antiga é'} ${uma(vencidas[0])}, vencida há ${dias(-vencidas[0].dias)}.` : 'Nenhuma GRU está vencida.');
    if (!vencidas.length && aVencer.length) fala.push(`A próxima a vencer é ${uma(aVencer[0])}, no dia ${br(aVencer[0].vence)}.`);
  } else {
    if (p.ate != null) lista = todas.filter((x) => x.dias <= p.ate);
    const prox = lista.filter((x) => x.dias >= 0), per = p.ate === 0 ? 'hoje' : p.ate === 1 ? 'até amanhã' : `nos próximos ${dias(p.ate)}`;
    if (vencidas.length) fala.push(`${vencidas.length === 1 ? 'Uma GRU já venceu' : `${vencidas.length} GRUs já venceram`}: ${vencidas.length === 1 ? '' : 'a mais antiga é '}${uma(vencidas[0])}, há ${dias(-vencidas[0].dias)}.`);
    if (p.ate != null) fala.push(prox.length ? `${prox.length === 1 ? 'Uma vence' : `${prox.length} vencem`} ${per}. A primeira é ${uma(prox[0])}, ${prox[0].dias === 0 ? 'hoje' : `no dia ${br(prox[0].vence)}`}.` : `Nenhuma vence ${per}.${aVencer.length ? ` A próxima é ${uma(aVencer[0])}, no dia ${br(aVencer[0].vence)}.` : ''}`);
    else if (prox.length) fala.push(`A GRU que vence ${vencidas.length ? 'em seguida' : 'primeiro'} é ${uma(prox[0])}, ${prox[0].dias === 0 ? 'hoje' : prox[0].dias === 1 ? 'amanhã' : `no dia ${br(prox[0].vence)}, daqui a ${dias(prox[0].dias)}`}.`);
    if (p.ate == null) fala.push(`São ${plural(todas.length + sem.length, 'pendente', 'pendentes')} ao todo.`.replace('São 1 ', 'É 1 '));
  }
  if (sem.length && !p.vencidas) fala.push(`${plural(sem.length, 'está', 'estão')} sem a data do protocolo, e não dá para saber quando ${sem.length === 1 ? 'vence' : 'vencem'}.`);
  const linhas = lista.slice(0, MAX).map((x) => `- ${br(x.vence)} (${quando(x.dias)}): ${x.cliente}, ${x.tipo}, ${reais(x.taxa)}${x.protocolo ? `, protocolo ${x.protocolo}` : ''}`);
  if (lista.length > MAX) linhas.push(`- e mais ${lista.length - MAX}, na página Pagamentos de GRU`);
  if (!p.vencidas) linhas.push(...sem.slice(0, 10).map((x) => `- sem data de protocolo: ${x.cliente}, ${x.tipo}, ${reais(x.taxa)}`), ...(sem.length > 10 ? [`- e mais ${sem.length - 10} sem data de protocolo`] : []));
  return fala.join(' ') + (linhas.length ? `\n---\n${linhas.join('\n')}` : '');
}
module.exports = { entender, responder };
