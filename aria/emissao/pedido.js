// ============================================================
// ARIA / EMISSÃO — entende por script pedidos como "faça a emissão do Anexo C e encaminhe para o
// Fulano de Tal". Entendeu tudo: não chama o Claude. Sobrou qualquer pedaço sem entender: devolve
// null e o Claude assume.
// ============================================================
// Troca letra por letra (sem acento, minúscula), mantendo o tamanho: as posições servem nos dois textos.
const plano = (t) => Array.from(t, (c) => { const x = c.normalize('NFD')[0].toLowerCase(); return x.length === c.length ? x : c; }).join('');

const PADROES = [
  ['procuracao', /\bprocuracao\b/g],
  ['anexoC', /\banexo (?:c|ce|se|ser)\b/g],
  ['residencia5', /\bdeclaracao (?:de |da )?residencia(?: d[eao]s?)?(?: ultimos)?(?: (?:5|cinco))?(?: anos)?\b/g],
  ['correcaoCR', /\b(?:formulario|solicitacao)(?: d[eao])?(?: solicitacao)?(?: d[eao])? (?:correcao|retificacao)(?: d[eao])?(?: (?:vencimento|validade))?(?: d[eao])?(?: cr)?\b/g],
  ['semArmaAtirador', /\bdeclaracao (?:de |da )?(?:(?:inexistencia|exclusao)(?: d[eao])? (?:armas?|atirador|atividade)|armas?)(?: (?:em|no|do) acervo)?(?: ?-? ?(?:de |da |para |na )?(?:exclusao )?(?:de |do )?atirador)?\b/g],
  ['dsa', /\bd\.? ?s\.? ?a\b\.?|\bde esse a\b|\bdeclaracao (?:de |da )?seguranca(?: d[eo] acervo)?\b/g],
];

const V1 = '(?:faz(?:er)?|faca|emit(?:a|e|ir)|ger(?:a|e|ar)|prepar(?:a|e|ar)|mont(?:a|e|ar)|cri(?:a|e|ar)|quero|preciso)';
const V2 = '(?:envi(?:a|e|ar)|mand(?:a|e|ar)|encaminh(?:a|e|ar)|pass(?:a|e|ar))';
const WH = '(?:(?:por|pelo|no|via|num) (?:whats ?app|whats|zap)|por mensagem)';
const ISSO = '(?:ele|ela|eles|elas|isso|tudo|(?:o|os|esse|esses) (?:documentos?|pdfs?|arquivos?))';
const LISTA = '(?:a |o |os |as |um |uma )?§(?:(?:,| e|, e| mais)? (?:tambem )?(?:a |o |um |uma |d[ao] )?§)*';
const PARA = '(?:para|pra|pro|ao|aos|à|a)(?: (?:o|a|os|as))?(?: (?:cliente|clientes))?';
const ENVIO = `(?:,? e|,|\\.)?(?: (?:depois|ja|tambem))?(?: me)? ${V2}(?:-[ao]s?)?(?: ${ISSO})?(?: ${WH})?(?: ${PARA} (?<dest>.+?))?(?: ${WH})?`;
const ABRE = '(?:(?:voce )?(?:pode|poderia|consegue|quero que(?: voce)?|preciso que(?: voce)?|eu quero que(?: voce)?) )?(?:me )?';
const DONO = '(?: (?:d[eao]s?|para|pra|pro)(?: (?:o|a))?(?: clientes?)? (?<dono>.+?))?';
const FAZER = new RegExp(`^${ABRE}${V1}(?: (?:para|pra) mim)?(?: (?:a |uma )?(?:emissao|impressao|geracao)(?: d[eao]s?)?)? ${LISTA}${DONO}(?:${ENVIO})?$`);
const MANDAR = new RegExp(`^${ABRE}${V2} ${LISTA}(?: d[eao]s?(?: clientes?)? (?<dono>.+?))?(?: ${WH})?(?: ${PARA} (?<dest>.+?))?(?: ${WH})?$`);

const ESTRANHO = /[;:?!§]|,|\b(?:que|qual|quais|quando|quanto|processos?|orcamentos?|demandas?|depois|também|tambem|certid|se |mas|porque|hoje|amanha|endereco|com o|com a|sem)\b/;
const PRONOME = /^(?:ele|ela|eles|dele|dela|deles|esse|essa|este|esta|mesmo|mesma|cliente|esse cliente|essa cliente|este cliente|o mesmo)$/;
const limpo = (t) => t.trim().replace(/^aria\b[\s,!]*/i, '').replace(/^(?:por favor|ei|oi|ol[aá])[\s,]+/i, '').replace(/[\s.!?]+$/, '').replace(/[\s,]*por favor$/i, '').replace(/\s+/g, ' ');

// Quantos dígitos parecem um telefone brasileiro? Devolve 55 + DDD + número, ou null.
function telefone(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length === 12 && d[0] === '0') d = d.slice(1); else if (d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return /^55[1-9]\d(?:9\d{8}|[2-9]\d{7})$/.test(d) ? d : null;
}

function entender(bruto) {
  const texto = limpo(String(bruto || '').normalize('NFC')); if (texto.length > 260) return null;
  let a = texto, n = plano(texto); const docs = [];
  if (/\bcertid/.test(n)) return null;
  for (const [tipo, re] of PADROES) {
    for (let m; (m = new RegExp(re.source).exec(n));) { if (!docs.some((d) => d.tipo === tipo)) docs.push({ tipo, onde: m.index }); a = a.slice(0, m.index) + '§' + a.slice(m.index + m[0].length); n = n.slice(0, m.index) + '§' + n.slice(m.index + m[0].length); }
  }
  if (!docs.length) return null;
  const m = n.match(FAZER) || n.match(MANDAR); if (!m) return null;
  // Pega o nome no texto original (com acento), pela posição
  const pega = (v) => { if (!v) return null; const i = n.lastIndexOf(v); return a.slice(i, i + v.length).trim(); };
  let dono = pega(m.groups.dono), dest = pega(m.groups.dest);
  for (const x of [dono, dest]) if (x && (ESTRANHO.test(plano(x)) || x.split(' ').length > 9)) return null;
  if (dono && PRONOME.test(plano(dono))) return null;                       // "dele": quem sabe é a conversa
  let para = null;
  if (dest) {
    const d = plano(dest).replace(/^(?:numero|telefone|celular|whats ?app) (?:d[eo] )?/, ''), fone = telefone(dest);
    if (PRONOME.test(d) || /^(?:proprio|propria)/.test(d)) { if (!dono) return null; para = { tipo: 'cliente' }; }
    else if (/^mim$/.test(d)) para = { tipo: 'outro', texto: 'você' };
    else if (fone && !/[a-z]{3}/.test(d)) para = { tipo: 'numero', fone };
    else if (/\d{4}/.test(d)) para = { tipo: 'outro', texto: dest };
    else if (/\b(?:dele|dela|esposa|marido|filh[oa]|pai|mae|irmao|irma|intermediador|advogad[oa]|seu|sua)\b/.test(d)) para = { tipo: 'outro', texto: dest };
    else para = { tipo: 'nome', texto: dest };
  }
  if (!dono && para && para.tipo === 'nome') { dono = para.texto; para = { tipo: 'cliente' }; }
  if (!dono) return null;
  // Os documentos saem na ordem em que foram ditos
  const ordem = docs.map((d) => d.tipo).sort((x, y) => onde(texto, x) - onde(texto, y));
  return { docs: ordem, dono, para };
}
const onde = (texto, tipo) => plano(texto).search(new RegExp(PADROES.find((x) => x[0] === tipo)[1].source));

// Resposta curta à pergunta da Aria (só vale logo depois de ela perguntar).
function resposta(bruto) {
  const n = plano(limpo(String(bruto || '').normalize('NFC'))).replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();
  const f = telefone(n);
  if (f && /^(?:(?:nao |sim )?(?:e |(?:manda|mande|envia|envie|encaminha|encaminhe|use|usa) )?(?:(?:para|pra|pro|no|o|esse|este|numero|outro|whatsapp) )*)?\+?[\d\s()-]+$/.test(n)) return { fone: f };
  if (/^(?:(?:sim|isso|ok|certo|correto|confirmo|confirmado|confirma|pode|perfeito|exato|isso mesmo|esse mesmo|e esse|pode sim|ta certo|esta certo)(?: |$))*(?:(?:pode )?(?:enviar|envia|envie|mandar|manda|mande|encaminhar|encaminha|encaminhe)(?: (?:sim|isso|para ele|para ela|agora|por favor))?)?$/.test(n) && n) return { sim: true };
  if (/^(?:nao|cancela|cancelar|cancele|deixa|deixa pra la|esquece|nao envi[ae]|nao mand[ae]|nao precisa|nao pode)(?: .{0,12})?$/.test(n)) return { nao: true };
  const e = n.match(/^(?:(?:usa|use|e|pode ser|com|no|o) )*(primeiro|segundo|1|2)[°ºo]?(?: endereco)?$/); if (e) return { endereco: /primeiro|1/.test(e[1]) ? 1 : 2 };
  return null;
}
module.exports = { entender, resposta, telefone, plano };
