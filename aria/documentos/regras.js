// ============================================================
// ARIA / DOCUMENTOS — regras puras (não leem nem gravam nada):
// que documento é, até quando vale, de quem é, em qual item do checklist entra,
// em qual processo, demanda ou orçamento, e como se chamam o arquivo e a pasta.
// ============================================================
const PADRAO = require('./checklists-padrao.json'); // cópia do data.js do Gestão; as mudanças feitas na tela vêm de checklists_config

const semAcento = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
// Mesma chave do Gestão (_chkChave), para os nomes dos itens baterem.
const chave = (s) => { const k = String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim(); return k === 'habitualidade' ? 'declaracao de habitualidade' : k; };
const digitos = (s) => String(s || '').replace(/\D/g, '');

// dias = validade contada da emissão. impressa = a data vem escrita no documento. assina = o cliente assina.
const cert = (re) => (k) => /certid|certific|folha corrida|antecedente/.test(k) && re.test(k);
const TIPOS = {
  certidao_federal: { nome: 'Certidão da Justiça Federal', dias: 30, item: (k) => cert(/federal/)(k) && !/policia/.test(k) },
  certidao_estadual: { nome: 'Certidão da Justiça Estadual', dias: 30, item: cert(/estadual|folha corrida/) },
  certidao_militar: { nome: 'Certidão da Justiça Militar', dias: 30, item: cert(/militar/) },
  certidao_eleitoral: { nome: 'Certidão de Crimes Eleitorais', dias: 30, item: cert(/eleitora/) },
  certidao_policia_civil: { nome: 'Certidão da Polícia Civil', dias: 30, item: (k) => /policia civil/.test(k) || /antecedentes criminais$/.test(k) },
  antecedentes_pf: { nome: 'Antecedentes da Polícia Federal', dias: 30, item: (k) => cert(/federal/)(k) }, // decisão do Matheus (27/12/2026): vale como a certidão federal do checklist
  quitacao_eleitoral: { nome: 'Quitação Eleitoral', dias: 30, item: (k) => /quitacao eleitoral/.test(k) },
  psicologica: { nome: 'Avaliação Psicológica', impressa: true, item: (k) => /psicologic/.test(k) },
  teste_tiro: { nome: 'Teste de Tiro', impressa: true, item: (k) => /teste de tiro|capacidade tecnica/.test(k) },
  filiacao: { nome: 'Declaração de Filiação', dias: 60, item: (k) => /filiacao/.test(k) },
  habitualidade: { nome: 'Declaração de Habitualidade', dias: 30, item: (k) => /habitualidade/.test(k) },
  anexo_c: { nome: 'Anexo C', dias: 30, assina: true, item: (k) => /anexo c\b|inexistencia de inquerito/.test(k) },
  dsa: { nome: 'DSA', dias: 30, assina: true, item: (k) => /\bdsa\b|seguranca d[eo] acervo/.test(k) },
  declaracao_residencia: { nome: 'Declaração de Residência', dias: 30, assina: true, item: (k) => /declaracao de (?:nao )?residencia/.test(k) },
  titular_endereco: { nome: 'Declaração do Titular do Endereço', dias: 30, terceiro: true, item: (k) => /titular do endereco/.test(k) },
  procuracao: { nome: 'Procuração', assina: true, item: (k) => /procuracao/.test(k) },
  requerimento: { nome: 'Requerimento', assina: true, item: (k) => /requerimento/.test(k) && !/\bgru\b/.test(k) },
  identidade: { nome: 'Documento de Identificação', impressa: true, opcional: true, item: (k) => /identifica|identidade|\bcnh\b/.test(k) },
  ocupacao: { nome: 'Comprovante de Ocupação', dias: 30, item: (k) => /ocupacao/.test(k) },
  residencia: { nome: 'Comprovante de Residência', dias: 30, item: (k) => (/residencia/.test(k) && !/declaracao/.test(k)) || /comprovante de \d/.test(k) },
  gru_paga: { nome: 'Comprovante de pagamento da GRU', item: (k) => /(?:comprovante|pgto|pagamento).*(?:gru|taxa)|(?:gru|taxa).*(?:pgto|paga)/.test(k) || /^gru\b(?!.*emitida)/.test(k) },
  gru: { nome: 'GRU', item: (k) => /\bgru\b/.test(k) && !/comprovante|pgto|pagamento/.test(k) },
  nota_fiscal: { nome: 'Nota Fiscal da Arma', item: (k) => /nota fiscal/.test(k) },
  craf: { nome: 'CRAF', impressa: true, item: (k) => /^craf\b/.test(k) },
  cr: { nome: 'CR', impressa: true, item: (k) => /^cr\b|certificado de registro$/.test(k) },
  ctf: { nome: 'CTF', impressa: true, item: (k) => /\bctf\b/.test(k) },
  simaf: { nome: 'SIMAF', impressa: true, item: (k) => /\bsimaf\b/.test(k) },
  termo_transferencia: { nome: 'Termo de Transferência', assina: true, item: (k) => /termo de transferencia/.test(k) },
  credenciamento_armeiro: { nome: 'Credenciamento do Armeiro', impressa: true, opcional: true, item: (k) => /armeiro/.test(k) },
  autorizacao_caca: { nome: 'Autorização de Caça', impressa: true, opcional: true, item: (k) => /autorizacao de caca/.test(k) },
  guia: { nome: 'Guia de Tráfego', impressa: true, item: () => false },
  declaracao_sem_arma: { nome: 'Declaração de Inexistência de Arma', dias: 30, assina: true, item: (k) => /inexistencia de arma|nao possuir? arma/.test(k) },
  correcao_cr: { nome: 'Formulário Correção Vencimento CR', assina: true, item: (k) => /formulario.*\bcr\b|(?:correcao|retificacao).*(?:vencimento|validade)/.test(k) },
  segundo_endereco: { nome: 'Declaração de Não Possuir 2° Endereço', dias: 30, assina: true, item: (k) => /declaracao.*(?:2\s*[°ºo]|segundo) endereco/.test(k) },
  // info = serve de consulta, não vai para checklist. desprezar = não serve para nada.
  car: { nome: 'CAR', info: true, item: (k) => /^car\b|cadastro ambiental/.test(k) },
  comprovante_pagamento: { nome: 'Comprovante de Pagamento', info: true, item: () => false },
  boletim_ocorrencia: { nome: 'Boletim de Ocorrência', info: true, item: (k) => /boletim|ocorrencia/.test(k) },
  alvara_judicial: { nome: 'Alvará Judicial', info: true, item: (k) => /alvara judicial/.test(k) },
  certidao_civil: { nome: 'Certidão de Nascimento ou Casamento', info: true, item: (k) => /certidao de (?:nascimento|casamento)/.test(k) },
  nota_fiscal_outra: { nome: 'Nota Fiscal', info: true, item: () => false },
  boleto: { nome: 'Boleto', info: true, item: () => false },
  planilha_treino: { nome: 'Planilha de Treino', info: true, item: () => false },
  print_tela: { nome: 'Print de Tela', info: true, item: () => false },
  codigo_gov: { nome: 'Código gov.br (desprezar)', desprezar: true, item: () => false },
  outro: { nome: 'Outro documento', item: () => false },
};

// ---- Datas (sempre AAAA-MM-DD) ----
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dataOk = (d) => ISO.test(d || '') && !Number.isNaN(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const somarDias = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const hojeISO = (agora = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(agora));
const br = (d) => (dataOk(d) ? d.split('-').reverse().join('/') : '');

// Até quando o documento vale. { validade, falta } — falta = precisa de data e não achei.
function validadeDe(tipo, { emissao, validade }) {
  const t = TIPOS[tipo]; if (!t) return { validade: null };
  if (t.dias) return dataOk(emissao) ? { validade: somarDias(emissao, t.dias) } : { validade: null, falta: 'a data de emissão' };
  if (t.impressa) return dataOk(validade) ? { validade } : { validade: null, ...(t.opcional ? {} : { falta: 'a data de validade' }) };
  return { validade: null };
}

// Junta o que o script leu com o que o Claude viu (quando viu) e com o que o usuário ou o nome do arquivo dizem.
// Texto de verdade (não OCR) tem a última palavra. Data sem certeza não vale: volta em "talvez", para confirmar.
function juntar(l, v, over = {}) {
  const usarScript = l.certo && l.tipo;
  const tipo = over.tipo || (usarScript ? l.tipo : (v ? v.tipo : l.tipo));
  const emissao = over.emissao || (usarScript && l.emissao_certa && l.emissao) || (v && v.emissao) || (l.emissao_certa && l.emissao) || '';
  let validade = (usarScript && l.validade) || (v && v.validade) || l.validade || '';
  if (['psicologica', 'teste_tiro'].includes(tipo) && !(usarScript && l.validade) && dataOk(emissao)) { // exame + 1 ano
    const [a, m, d] = emissao.split('-'); validade = `${Number(a) + 1}-${m}-${m === '02' && d === '29' ? '28' : d}`;
  }
  return { tipo, emissao, validade, talvez: !emissao && l.emissao ? l.emissao : '', nome: v ? v.nome : '', cpfs: [...(l.cpfs || []), ...(v && v.cpf ? [v.cpf] : [])], texto: l.texto || '', ocr: !!l.ocr && !v };
}

// ---- De quem é ----
const PEQUENAS = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
const partes = (nome) => semAcento(nome).toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter((p) => p.length > 1 && !PEQUENAS.has(p));
function distancia(a, b) { // quantas letras mudam (até 2 é erro de leitura)
  if (Math.abs(a.length - b.length) > 2) return 9;
  let ant = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const l = [i];
    for (let j = 1; j <= b.length; j++) l[j] = Math.min(ant[j] + 1, l[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    ant = l;
  }
  return ant[b.length];
}
const parecida = (a, b) => a === b || (a.length >= 5 && distancia(a, b) <= (a.length >= 8 ? 2 : 1));
// Quanto do nome do cliente aparece no texto (0 a 1). Primeiro e último nome são obrigatórios.
function nomeNoTexto(nome, texto) {
  const p = partes(nome); if (p.length < 2) return 0;
  const palavras = [...new Set(partes(texto))];
  const tem = p.map((x) => palavras.some((w) => parecida(x, w)));
  if (!tem[0] || !tem[tem.length - 1]) return Math.min(0.5, tem.filter(Boolean).length / p.length);
  return tem.filter(Boolean).length / p.length;
}
// 'sim' | 'nao' | 'indefinido'
function dono(cliente, { cpfs = [], texto = '', nome = '', ocr = false }) {
  const cpf = digitos(cliente.CPF);
  if (cpf.length === 11 && cpfs.some((c) => digitos(c) === cpf)) return 'sim';
  if (nome) {
    const n = nomeNoTexto(cliente.Title, nome);
    if (n >= 0.75) return 'sim';
    if (partes(nome).length >= 2) return 'nao';
  }
  const n = nomeNoTexto(cliente.Title, texto); if (n >= 0.75) return 'sim';
  if (ocr && n > 0) return 'indefinido'; // foto com letra falhada e parte do nome: não dá para dizer que é de outro
  return cpfs.some((c) => digitos(c).length === 11) && texto.length > 200 ? 'nao' : 'indefinido';
}

// ---- Checklists ----
function checklistsAtuais(config) {
  const c = { ...PADRAO };
  if (config && typeof config === 'object' && !Array.isArray(config)) {
    for (const [t, v] of Object.entries(config)) {
      const p = PADRAO[t], sub = (x) => x && typeof x === 'object' && !Array.isArray(x);
      c[t] = sub(v) && sub(p) ? { ...p, ...v } : v;
    }
  }
  return c;
}
// Lista de itens de um tipo ainda sem processo (na guia, qualquer um dos subtipos).
function listasDoTipo(checklists, tipoProcesso) {
  const b = checklists[tipoProcesso]; if (!b) return [];
  return Array.isArray(b) ? [b] : Object.values(b).filter(Array.isArray);
}
const lerJson = (s, p) => { try { const v = JSON.parse(s || ''); return v ?? p; } catch (e) { return p; } };
const checklistDo = (p) => { const c = lerJson(p.ChecklistJSON, []); return Array.isArray(c) ? c.filter((i) => i && i.nome) : []; };

// Endereço 1 ou 2? Compara o CEP ou a rua + número do comprovante com o cadastro. 0 = não deu para saber.
function qualEndereco(cliente, texto) {
  const t = semAcento(texto).toLowerCase(), cep = t.replace(/(\d)[.\s-]+(?=\d)/g, '$1');
  const bate = (n) => {
    const c = digitos(cliente['CEP' + n]), rua = partes(cliente['Endereco' + n]).filter((x) => !/^(rua|avenida|av|estrada|travessa|rodovia|linha|localidade)$/.test(x)), num = digitos(cliente['Numero' + n]);
    let p = 0;
    if (c.length === 8 && cep.includes(c)) p += c.endsWith('000') ? 1 : 2; // CEP terminado em 000 vale para a cidade toda
    if (rua.length && rua.every((x) => t.includes(x))) p += 2;
    if (num && new RegExp(`\\b${num}\\b`).test(t)) p += 1;
    return p;
  };
  const a = bate(1), b = bate(2);
  if (a === b) return 0;
  return a > b ? (a >= 2 ? 1 : 0) : (b >= 2 ? 2 : 0);
}
const ehEndereco2 = (k) => /\b2\s*[°ºo]|segundo endereco/.test(k);

// Itens da lista que combinam com o tipo do documento. Devolve posições.
function itensDoTipo(tipo, nomes, cliente, texto) {
  const t = TIPOS[tipo]; if (!t) return [];
  let pos = nomes.map((n, i) => (t.item(chave(n)) ? i : -1)).filter((i) => i >= 0);
  if (tipo === 'gru_paga' && pos.length > 1) { const pg = pos.filter((i) => /comprovante|pgto|pagamento/.test(chave(nomes[i]))); if (pg.length) pos = pg; }
  if (tipo === 'antecedentes_pf' && pos.length > 1) { const pf = pos.filter((i) => /policia federal/.test(chave(nomes[i]))); if (pf.length) pos = pf; }
  if (tipo === 'residencia' && pos.length > 1 && pos.some((i) => ehEndereco2(chave(nomes[i])))) {
    let e = qualEndereco(cliente, texto || '');
    if (!e && !String(cliente.Endereco2 || '').trim()) e = 1;
    if (e) pos = pos.filter((i) => ehEndereco2(chave(nomes[i])) === (e === 2));
  }
  return pos;
}

// ---- Para onde vai: processos abertos, depois demandas, depois orçamentos ----
const FECHADOS = ['Deferido', 'Indeferido', 'Desistência Cliente'];
const SEM_PROCESSO = ['SIMAF Adicional'];
const numeroD = (n) => { const m = String(n || '').match(/^\s*([DO])\s*0*(\d+)/i); return m ? `${m[1].toUpperCase()}${m[2].padStart(3, '0')}` : ''; };

function alvosPossiveis({ cliente, processos, demandas, orcamentos, checklists }) {
  const doCli = (id) => String(id) === String(cliente.id);
  const abertos = processos.filter((p) => doCli(p.ClienteId) && !FECHADOS.includes(p.Status));
  const demPor = new Map(demandas.map((d) => [String(d.id), d]));
  const proc = abertos.map((p) => {
    const d = p.demandaId ? demPor.get(String(p.demandaId)) : null;
    return { nivel: 'processo', id: String(p.id), tipo: p.TipoProcesso, numero: numeroD(p.demandaNumero || (d && d.numero)), status: p.Status, itens: checklistDo(p) };
  });
  const todosDoCli = processos.filter((p) => doCli(p.ClienteId));
  const naoAberto = (d, it) => {
    const doItem = todosDoCli.filter((p) => String(p.demandaId || '') === String(d.id) && p.TipoProcesso === it.tipo);
    const feitos = doItem.reduce((n, p) => {
      const dados = lerJson(p.DadosEspecificosJSON, {}) || {}, agrupa = /^Renovação de CRAF/.test(p.TipoProcesso) || p.TipoProcesso === 'Guia de Tráfego';
      return n + (agrupa && Array.isArray(dados.armaIds) ? Math.max(1, dados.armaIds.length) : 1);
    }, 0) + (Array.isArray(it.renovados) ? it.renovados.length : 0);
    return feitos < (Number(it.qtd) || 1);
  };
  const daLista = (nivel, x, num) => {
    const vistos = new Set(), out = [];
    for (const it of x.itens || []) {
      if (!it || !it.tipo || vistos.has(it.tipo) || SEM_PROCESSO.includes(it.tipo) || (nivel === 'demanda' && !naoAberto(x, it))) continue;
      vistos.add(it.tipo);
      for (const l of listasDoTipo(checklists, it.tipo)) out.push({ nivel, id: String(x.id), tipo: it.tipo, numero: num, itens: l.map((nome) => ({ nome, concluido: false })) });
    }
    return out;
  };
  const dem = demandas.filter((d) => doCli(d.clienteId) && !/conclu|cancel/i.test(d.status || '')).flatMap((d) => daLista('demanda', d, numeroD(d.numero)));
  const comDemanda = new Set(demandas.map((d) => String(d.orcamentoId)));
  const orc = orcamentos.filter((o) => doCli(o.clienteId) && (!o.status || o.status === 'Pendente') && !comDemanda.has(String(o.id))).flatMap((o) => daLista('orcamento', o, numeroD(o.numero)));
  return { processo: proc, demanda: dem, orcamento: orc };
}

// { nivel, alvos: [{...alvo, pos}], ambiguos: [{alvo, opcoes}], jaMarcados: [alvo], tambem: [texto] }
function acharDestinos(tipo, possiveis, cliente, texto) {
  const jaMarcados = [];
  for (const nivel of ['processo', 'demanda', 'orcamento']) {
    const alvos = [], ambiguos = [];
    for (const a of possiveis[nivel]) {
      const pos = itensDoTipo(tipo, a.itens.map((i) => i.nome), cliente, texto);
      if (!pos.length) continue;
      const livres = pos.filter((i) => !a.itens[i].concluido);
      if (!livres.length) jaMarcados.push({ ...a, pos: pos[0] });
      else if (livres.length > 1) ambiguos.push({ alvo: a, opcoes: livres });
      else if (nivel === 'processo' || !alvos.some((x) => x.id === a.id && x.tipo === a.tipo)) alvos.push({ ...a, pos: livres[0] });
    }
    if (alvos.length || ambiguos.length) {
      const depois = nivel === 'processo' ? ['demanda', 'orcamento'] : nivel === 'demanda' ? ['orcamento'] : [];
      const tambem = [...new Set(depois.flatMap((n) => possiveis[n]).filter((a) => itensDoTipo(tipo, a.itens.map((i) => i.nome), cliente, texto).length).map((a) => `${a.tipo} (${a.numero})`))];
      return { nivel, alvos, ambiguos, jaMarcados, tambem };
    }
  }
  return { nivel: null, alvos: [], ambiguos: [], jaMarcados, tambem: [] };
}

// ---- Nomes ----
const limparNome = (s) => String(s || '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
function nomeArquivo(pos, item, validade, detalhe) {
  let base = limparNome(item); if (base.length > 90) base = base.slice(0, 90).trim();
  return `${pos + 1} - ${base}${detalhe ? ` - ${limparNome(detalhe)}` : ''}${dataOk(validade) ? ` Val ${validade.split('-').reverse().join('-')}` : ''}.pdf`;
}
// ---- Nome do arquivo em "Recebidos Whatsapp": o script escreve, a Aria (ou uma pessoa) lê ----
// "CNH Val 13-11-2028.jpg", "Conta de Luz - de outra pessoa Val 05-06-2026.pdf", "Comprovante de Pagamento - R$ 334,40 - 21-12-2026.pdf"
const SEM_TIPO = 'Não identificado', NOME_MAX = 90; // o Windows não abre caminhos muito compridos
const OUTRA = 'de outra pessoa', COM_ASS = 'com assinatura digital', SEM_ASS = 'sem assinatura digital';
const ROTULOS = { 'Conta de Luz': 'residencia', 'Conta de Água': 'residencia', 'Conta de Internet': 'residencia', 'Conta de Telefone': 'residencia', IPTU: 'residencia',
  CNH: 'identidade', RG: 'identidade', CIN: 'identidade', 'Carteira Profissional': 'identidade',
  'Carteira de Trabalho': 'ocupacao', Contracheque: 'ocupacao', 'Contrato Social': 'ocupacao', MEI: 'ocupacao', 'Cartão CNPJ': 'ocupacao', 'Benefício do INSS': 'ocupacao', 'Imposto de Renda': 'ocupacao',
  'Relatório de Faturamento': 'ocupacao', 'Nota de Produtor Rural': 'ocupacao', 'Cadastro de Produtor Rural': 'ocupacao',
  'Agendamento de Pagamento': 'comprovante_pagamento', 'Nota Fiscal de Serviço': 'nota_fiscal_outra', 'Certidão de Casamento': 'certidao_civil', 'Certidão de Nascimento': 'certidao_civil',
  'Foto comum (desprezar)': 'codigo_gov' };
const LISTA_ROTULOS = [...Object.entries(TIPOS).filter(([k]) => k !== 'outro').map(([k, t]) => [t.nome, k]), ...Object.entries(ROTULOS)].map(([n, k]) => [chave(limparNome(n)), k]).sort((a, b) => b[0].length - a[0].length);
const dataNoNome = (d) => d.split('-').reverse().join('-');
const separar = (nome) => { const m = String(nome || '').match(/^(.*?)(\.[A-Za-z0-9]{2,5})?$/s); return [m[1], (m[2] || '').toLowerCase()]; };

function nomeRecebido(leitura, cliente, nomeAtual, chegou) {
  const [base, ext] = separar(nomeAtual), l = leitura, t = TIPOS[l.tipo];
  if (!['pdf', 'foto'].includes(l.formato)) return nomeAtual;
  if (!t || l.tipo === 'outro') return chave(base).startsWith(chave(SEM_TIPO)) ? nomeAtual : `${SEM_TIPO} - ${limparNome(base)}`.slice(0, NOME_MAX - ext.length).trim() + ext;
  const j = juntar(l, null), p = [l.rotulo || t.nome]; let fim = '';
  if (l.detalhe) p.push(l.detalhe);
  if (!t.info && !t.desprezar) {
    if (!t.terceiro && cliente && dono(cliente, j) === 'nao') p.push(OUTRA);
    if (t.assina) p.push((l.assinaturas || []).length ? COM_ASS : SEM_ASS);
    const v = validadeDe(l.tipo, j).validade; if (v) fim = ` Val ${dataNoNome(v)}`;
  } else {
    const d = l.tipo === 'comprovante_pagamento' ? (dataOk(l.emissao) ? l.emissao : '') : t.desprezar || l.tipo === 'print_tela' ? chegou : ''; if (dataOk(d)) p.push(dataNoNome(d));
  }
  return limparNome(p.join(' - ')).slice(0, NOME_MAX - fim.length - ext.length).trim() + fim + ext;
}
// O contrário: o que o nome do arquivo diz. null = não está no nosso padrão.
function lerNome(nome) {
  const k = chave(separar(nome)[0]).replace(/^\d+ - /, ''); if (k.startsWith(chave(SEM_TIPO))) return null;
  const r = LISTA_ROTULOS.find(([n]) => k === n || (k.startsWith(n) && /[^a-z0-9]/.test(k[n.length]))); if (!r) return null;
  const v = k.match(/\bval (\d{2})-(\d{2})-(\d{4})/), validade = v ? `${v[3]}-${v[2]}-${v[1]}` : '';
  return { tipo: r[1], validade: dataOk(validade) ? validade : '', outraPessoa: k.includes(OUTRA), assinado: /\bcom assinatura|\bassinad[oa]\b/.test(k) };
}
const nomePasta = (tipo, numero) => limparNome(numero ? `${limparNome(tipo)} - ${numero}` : tipo);
// Pasta que já existe para este tipo e demanda (aceita jeitos parecidos de escrever).
function pastaExistente(pastas, tipo, numero, outrosTipos = []) {
  const n = (s) => chave(limparNome(s)).replace(/[^a-z0-9]+/g, ' ').trim();
  const alvo = n(tipo);
  if (!numero) return pastas.find((p) => n(p.name) === alvo) || null;
  const tem = new RegExp(`(^| )${numero[0].toLowerCase()} ?0*${Number(numero.slice(1))}( |$)`);
  const com = pastas.filter((p) => tem.test(n(p.name)));
  const exata = com.find((p) => n(p.name).includes(alvo)); if (exata) return exata;
  // Uma pasta só com esse número e que não é de outro processo da mesma demanda (ex.: "GTS D034")
  const soltas = com.filter((p) => !outrosTipos.some((t) => t !== tipo && n(p.name).includes(n(t))));
  return com.length === 1 && soltas.length === 1 ? soltas[0] : null;
}

// ---- Regras de status do Gestão (app.js, _statusAutoChecklist) ----
function statusAuto(atual, eraTodos, ficouTodos, marcou) {
  if (marcou && ficouTodos && ['Parado', 'Aguardando Documentos'].includes(atual)) return 'A Protocolar';
  if (marcou && atual === 'Parado') return 'Aguardando Documentos';
  if (!marcou && eraTodos && !ficouTodos && atual === 'A Protocolar') return 'Aguardando Documentos';
  return null;
}

module.exports = { TIPOS, SEM_TIPO, LISTA_ROTULOS, ROTULOS, juntar, nomeRecebido, lerNome, separar, chave, semAcento, digitos, partes, validadeDe, dono, nomeNoTexto, checklistsAtuais, checklistDo, itensDoTipo, qualEndereco, alvosPossiveis, acharDestinos,
  nomeArquivo, nomePasta, pastaExistente, limparNome, statusAuto, numeroD, dataOk, somarDias, hojeISO, br, lerJson, FECHADOS };
