// ============================================================
// ARIA — ferramentas que o Claude pode usar: consultar, lembrar, abrir telas e organizar documentos.
// Tudo o que ele recebe daqui já vem calculado; ele não soma nem conta nada.
// A lista é fixa e na mesma ordem: assim ela fica no cache e quase não custa.
// ============================================================
const { TIPOS } = require('./documentos/regras');
const { BANCOS } = require('./pagamentos');
const { DOCS } = require('./emissao/textos');
const { ACOES, PAGINAS, abrirPagina, abrirPerfil, noPerfil } = require('./acoes-tela');

const CLIENTE = { type: 'string', description: 'Nome como foi dito (pode estar mal escrito), CPF, ou "id:NN" quando já souber o id.' };
const ASSUNTOS = {
  processos: 'processos_do_cliente', armas: 'armas_do_cliente', documentos: 'documentos_do_cliente',
  ibama: 'dados_ibama_do_cliente', orcamentos: 'orcamentos_do_cliente', pagamentos: 'pagamentos_do_cliente',
  acervo: 'situacao_acervo', cadastro: 'detalhes_cliente',
};
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const txt = (description, extra) => ({ type: 'string', description, ...extra });

const OLHAR = { type: 'boolean', description: 'true = você olha a imagem do documento, o que GASTA CRÉDITO. Só quando o usuário mandar olhar.' };
const DEFINICOES = [
  { name: 'ficha_do_cliente',
    description: 'Busca dados de UM cliente. Peça de uma vez todos os assuntos de que precisar: processos; armas; documentos (CRAF e guias de tráfego, com validade); ibama (CTF e SIMAF); orcamentos; pagamentos (recebido e a receber); acervo (quantas armas ainda cabem em cada acervo); cadastro (CPF, endereço, contato, CR e demais dados).',
    input_schema: obj({ cliente: CLIENTE,
      assuntos: { type: 'array', items: { type: 'string', enum: Object.keys(ASSUNTOS) }, minItems: 1 },
      tipo_documento: txt('Só para "documentos": filtra, ex.: "Guia de Tráfego" ou "CRAF".'),
      so_validos: { type: 'boolean', description: 'Só para "documentos": true traz apenas os dentro da validade.' } }, ['cliente', 'assuntos']) },
  { name: 'detalhar_processo', description: 'Todos os detalhes de um processo, pelo id que veio na lista de processos.',
    input_schema: obj({ processo_id: txt('id do processo') }, ['processo_id']) },
  { name: 'consultar_clientes', description: 'Conta e lista clientes por critérios combinados. Ex.: quantos clientes de uma cidade, aniversariantes do mês, atiradores nível III, CR vencendo.',
    input_schema: obj({ nome: txt('Parte do nome'), cidade: txt('Cidade'), uf: txt('Sigla do estado'), bairro: txt('Bairro'),
      mes_aniversario: txt('Número ou nome do mês'), categoria: txt('Categoria', { enum: ['Caçador', 'Atirador', 'Colecionador'] }),
      nivel_atirador: txt('Nível', { enum: ['I', 'II', 'III'] }), clube: txt('Clube de tiro'), naturalidade: txt('Cidade onde nasceu'),
      profissao: txt('Profissão'), estado_civil: txt('Estado civil'), sexo: txt('Masculino ou Feminino'),
      cr_vence_em_dias: { type: 'integer', description: 'CR vencendo dentro de X dias' } }) },
  { name: 'consultar_processos', description: 'Conta e lista processos do escritório por critérios combinados.',
    input_schema: obj({ status: txt('Ex.: Parado, Aguardando Documentos, A Protocolar, Aguardando Pagamento GRU, Pronto para Análise, Em análise, Restituído, Deferido'),
      tipo: txt('Tipo de processo'), responsavel: txt('Operador'), cliente: CLIENTE,
      prazo_em_dias: { type: 'integer', description: 'Prazo chega dentro de X dias' }, vencidos: { type: 'boolean', description: 'true = prazo já passou' },
      com_protocolo: { type: 'boolean', description: 'true = tem número de protocolo; false = não tem' }, mes: txt('Mês de abertura, AAAA-MM') }) },
  { name: 'consultar_orcamentos', description: 'Conta e lista orçamentos por aprovação, pagamento, cliente ou mês.',
    input_schema: obj({ status: txt('Aprovação', { enum: ['Pendente', 'Aprovado', 'Rejeitado'] }),
      pagamento: txt('Situação do pagamento', { enum: ['em aberto', 'pago', 'parcial', 'atraso'] }), cliente: CLIENTE, mes: txt('AAAA-MM') }) },
  { name: 'relatorio_orcamentos', description: 'Totais gerais dos painéis "Orçamentos em aberto" (aguardando aprovação) e "Valores em aberto" (falta receber).', input_schema: obj({}) },
  { name: 'relatorio_gru_pendentes', description: 'GRU (taxa do governo) ainda não paga: quantos processos, valor total, quais e quando vencem. Informe cliente só se pedirem de um cliente.',
    input_schema: obj({ cliente: CLIENTE }) },
  { name: 'relatorio_validades', description: 'O que vence nos próximos X dias em todos os clientes: CR, CRAF, guia de tráfego, CTF e SIMAF.',
    input_schema: obj({ dias: { type: 'integer', description: 'Padrão 30' }, tipo: txt('Filtra um tipo', { enum: ['cr', 'craf', 'guia', 'ctf', 'simaf'] }) }) },
  { name: 'relatorio_extras', description: 'Extras (comissões) por operador e mês, com a soma pronta.',
    input_schema: obj({ mes: txt('AAAA-MM. Vazio = mês mais recente com dados'), operador: txt('Andrieli, Priscila, Geison, Janaína, Julia ou Matheus') }) },
  { name: 'relatorio_movimentacoes', description: 'Quem fez o quê no sistema e quando, inclusive logins da equipe.',
    input_schema: obj({ usuario: txt('Operador'), dias: { type: 'integer', description: 'Só os últimos X dias' } }) },
  { name: 'relatorio_acessos_portal', description: 'Clientes que entraram no Portal do Cliente ou baixaram documentos.',
    input_schema: obj({ cliente: CLIENTE, tipo: txt('Filtra', { enum: ['login', 'download'] }) }) },
  { name: 'tabela_de_valores', description: 'Preço cobrado e taxa de GRU de cada tipo de processo.', input_schema: obj({ tipo: txt('Tipo de processo') }) },
  { name: 'simular_orcamento', description: 'Calcula quanto fica um orçamento com um ou mais processos, já com as regras de unidade adicional.',
    input_schema: obj({ itens: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Quantidade + tipo. Ex.: ["2 Guia de Tráfego", "1 Alteração de Endereço"]' } }, ['itens']) },
  { name: 'clubes_de_tiro', description: 'Clubes de tiro e quantos clientes cada um tem.', input_schema: obj({ nome: txt('Filtra um clube') }) },
  { name: 'consultar_legislacao', description: 'Procura trechos nos decretos, portarias e instruções normativas sobre armas e CAC.',
    input_schema: obj({ pergunta: txt('Assunto, com as palavras que devem aparecer na norma') }, ['pergunta']) },
  { name: 'abrir_na_tela', description: 'Abre uma página do Gestão, ou o perfil de um cliente, ou aperta um botão do perfil.',
    input_schema: obj({ pagina: txt('Página', { enum: [...new Set(Object.keys(PAGINAS))] }), cliente: CLIENTE,
      botao: txt('Botão do perfil do cliente', { enum: Object.keys(ACOES) }) }) },
  { name: 'lembrar_regra', description: 'Guarda para sempre uma regra ou preferência. Use só quando o usuário pedir para lembrar ou confirmar que vale sempre.',
    input_schema: obj({ regra: txt('A regra, em uma frase clara'), cliente: { ...CLIENTE, description: 'Só se a regra vale para um cliente específico.' } }, ['regra']) },
  { name: 'esquecer_regra', description: 'Apaga uma regra guardada, pelo número dela.', input_schema: obj({ numero: { type: 'integer' } }, ['numero']) },
  { name: 'organizar_documentos', description: 'Confere a última remessa que o cliente mandou pelo WhatsApp e organiza: vê de quem é, validade e assinatura, guarda com o nome certo na pasta do processo e marca o checklist. Usa a leitura que o script já fez, sem custo. O que tiver problema volta em "duvidas" e não é guardado.',
    input_schema: obj({ cliente: CLIENTE, so_conferir: { type: 'boolean', description: 'true = só mostra o que faria, sem guardar nem marcar nada. Use quando pedirem para ver, conferir ou testar.' },
      dias: { type: 'integer', description: 'Só se pedirem documentos mais antigos: quantos dias para trás.' },
      olhar: OLHAR,
      pasta: txt('Só depois de perguntar: nome da pasta escolhida, ou "criar" se autorizaram criar.') }, ['cliente']) },
  { name: 'decidir_documento', description: 'Resolve uma dúvida de organizar_documentos, depois que o usuário respondeu. Informe só o que ele disse.',
    input_schema: obj({ documento: { type: 'integer', description: 'Número que veio na dúvida' }, ignorar: { type: 'boolean', description: 'true = não usar esse arquivo' },
      tipo: txt('Que documento é, se o usuário disse', { enum: Object.keys(TIPOS) }),
      destino: txt('Processo escolhido: o "destino" que veio nas opções, o número da demanda (D066) ou o tipo do processo'),
      item: txt('Nome do item do checklist, como veio nas opções'),
      emissao: txt('Data de emissão informada pelo usuário, AAAA-MM-DD'), validade: txt('Data de validade informada pelo usuário, AAAA-MM-DD'),
      olhar: OLHAR,
      mesmo_assim: { type: 'boolean', description: 'true só se o usuário, sabendo do problema, mandou usar assim mesmo.' } }, ['documento']) },
  { name: 'desfazer_organizacao', description: 'Desfaz a última organização de documentos feita por este usuário: tira as cópias das pastas e desmarca o checklist. Só quando ele pedir.', input_schema: obj({}) },
  { name: 'pagamentos_recebidos', description: 'Comprovantes de clientes que caíram nas contas do escritório e ainda não foram registrados, reconhecidos pelo script sem custo. Cada um vem comparado com os orçamentos em aberto (à vista com 5%, valor cheio, parcela) e com a sugestão do que fazer.',
    input_schema: obj({ cliente: CLIENTE }) },
  { name: 'registrar_pagamento', description: 'Grava o pagamento no orçamento e aprova o orçamento (criando a demanda), DEPOIS que o usuário respondeu que pode. avista_5 = valor à vista com 5% de desconto; avista = valor cheio; integral = o usuário aceitou um valor diferente como pagamento total; parcelado = é a entrada ou a 1ª parcela; parcela = parcela de um orçamento já parcelado; ignorar = não é de orçamento.',
    input_schema: obj({ pagamento: { type: 'integer', description: 'Número do pagamento na lista' },
      acao: txt('O que o usuário autorizou', { enum: ['avista_5', 'avista', 'integral', 'parcelado', 'parcela', 'ignorar'] }),
      orcamentos: { type: 'array', items: { type: 'string' }, description: 'Número do orçamento, ex.: ["O048"]. Mais de um só quando o valor é a soma deles.' },
      vezes: { type: 'integer', description: 'Só parcelado: quantas parcelas (com entrada, quantas além dela)' }, entrada: { type: 'boolean', description: 'Só parcelado: true = este valor é a entrada; false = é a 1ª parcela' },
      vencimento: txt('Só parcelado: vencimento da 1ª parcela, AAAA-MM-DD'), parcela: { type: 'integer', description: 'Só parcela: qual delas, se o usuário disse' },
      banco: txt('Só se o banco não foi identificado e o usuário disse', { enum: BANCOS }), aprovar: { type: 'boolean', description: 'false = o usuário pediu para registrar sem aprovar' },
      outro_cliente: { type: 'boolean', description: 'true só se o usuário confirmou que o pagamento é do orçamento de outro cliente' } }, ['pagamento', 'acao']) },
  { name: 'emitir_documento', description: 'Gera em PDF documentos do cliente e abre um cartão na tela, onde o usuário confere o número do WhatsApp e toca em Enviar. Você não envia. procuracao; anexoC = Anexo C; dsa = Declaração de Segurança do Acervo; residencia5 = residência dos últimos 5 anos; correcaoCR = formulário de correção do vencimento do CR; semArmaAtirador = declaração de inexistência de arma para excluir Atirador. Certidões não.',
    input_schema: obj({ documentos: { type: 'array', items: { type: 'string', enum: Object.keys(DOCS) }, minItems: 1 }, cliente: CLIENTE, para: txt('Só se for para outra pessoa que não o cliente: nome ou número com DDD, como foi dito.') }, ['documentos', 'cliente']) },
  { name: 'desfazer_pagamento', description: 'Desfaz um registro de pagamento feito por aqui: tira o pagamento, a aprovação e a demanda criada. Só quando pedirem.', input_schema: obj({ pagamento: { type: 'integer', description: 'Número do pagamento. Vazio = o último.' } }) },
];

// O que aparece na tela enquanto a ferramenta roda.
const ANDAMENTO = {
  ficha_do_cliente: 'Olhando o cadastro do cliente', detalhar_processo: 'Abrindo o processo', consultar_clientes: 'Procurando nos clientes',
  consultar_processos: 'Procurando nos processos', consultar_orcamentos: 'Procurando nos orçamentos', relatorio_orcamentos: 'Somando os orçamentos',
  relatorio_gru_pendentes: 'Conferindo as GRUs', relatorio_validades: 'Conferindo as validades', relatorio_extras: 'Calculando os extras',
  relatorio_movimentacoes: 'Vendo as movimentações', relatorio_acessos_portal: 'Vendo os acessos do portal', tabela_de_valores: 'Consultando os valores',
  simular_orcamento: 'Calculando o orçamento', clubes_de_tiro: 'Vendo os clubes', consultar_legislacao: 'Procurando na legislação',
  abrir_na_tela: 'Abrindo na tela', lembrar_regra: 'Guardando na memória', esquecer_regra: 'Apagando da memória',
  organizar_documentos: 'Abrindo a pasta do cliente', decidir_documento: 'Conferindo o documento', desfazer_organizacao: 'Desfazendo',
  emitir_documento: 'Preparando o documento',
  pagamentos_recebidos: 'Comparando os pagamentos com os orçamentos', registrar_pagamento: 'Registrando o pagamento', desfazer_pagamento: 'Desfazendo o pagamento',
};

// ---- Confere os campos antes de rodar (o modelo pode errar o formato) ----
function validar(def, args) {
  const s = def.input_schema, a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const out = {};
  for (const r of s.required) if (a[r] === undefined || a[r] === null || a[r] === '') return { erro: `Faltou informar: ${r}.` };
  for (const [k, v] of Object.entries(a)) {
    const p = s.properties[k]; if (!p || v === null || v === '') continue;
    if (p.type === 'array') {
      const l = (Array.isArray(v) ? v : [v]).map(String);
      if (p.items.enum && l.some((x) => !p.items.enum.includes(x))) return { erro: `Valor inválido em ${k}. Opções: ${p.items.enum.join(', ')}.` };
      if (!l.length) return { erro: `Faltou informar: ${k}.` };
      out[k] = l;
    } else if (p.type === 'integer') {
      const n = Number(v); if (!Number.isInteger(n)) return { erro: `${k} precisa ser um número inteiro.` };
      out[k] = n;
    } else if (p.type === 'boolean') out[k] = v === true || v === 'true';
    else {
      if (p.enum && !p.enum.includes(String(v))) return { erro: `Valor inválido em ${k}. Opções: ${p.enum.join(', ')}.` };
      out[k] = String(v);
    }
  }
  return { args: out };
}

// ---- Resultado grande demais encarece e passa de 100 mil tokens: corta as listas ----
const TETO = 16000;
function enxugar(r, teto = TETO) {
  let s = JSON.stringify(r);
  for (let max = 40; s.length > teto && max >= 5; max = Math.floor(max * 0.6)) {
    const corta = (v) => {
      if (Array.isArray(v)) { const l = v.slice(0, max).map(corta); if (v.length > max) l.push(`(mais ${v.length - max} itens não mostrados)`); return l; }
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, corta(x)]));
      return typeof v === 'string' && v.length > 1200 ? v.slice(0, 1200) + '…' : v;
    };
    s = JSON.stringify(corta(r));
  }
  return s.length > teto ? s.slice(0, teto) + '… (cortado)' : s;
}

const LIMITE_ORGANIZAR_MS = 12 * 60 * 1000;

function criarFerramentas({ consultas, nomes, memoria, documentos, pagamentos, emissao }) {
  // Devolve { ok } com o cliente, ou { resposta } quando não dá para ter certeza.
  function achar(texto, ctx) {
    const r = nomes.resolver(texto);
    if (r.situacao === 'certeza') return { c: r.cliente };
    if (r.situacao === 'duvida') {
      ctx.avisar('opcoes', { ouvido: r.ouvido, lista: r.opcoes });
      return { resposta: { duvida: `Não tenho certeza de quem é "${r.ouvido}".`, total_parecidos: r.total,
        opcoes: r.opcoes.map((o) => ({ cliente: `id:${o.id}`, nome: o.nome, cidade: o.cidade })),
        instrucao: 'Pergunte qual deles é, dizendo os nomes. Os botões já estão na tela. Não consulte nenhum até ele escolher.' } };
    }
    return { resposta: { nao_encontrado: r.ouvido, instrucao: 'Diga que não achou esse nome e peça o nome completo ou o CPF.' } };
  }

  async function rodar(nome, a, ctx) {
    if (nome === 'ficha_do_cliente') {
      const { c, resposta } = achar(a.cliente, ctx); if (!c) return resposta;
      const out = { cliente: c.Title, id: `id:${c.id}` };
      const regras = memoria.doCliente(c.id);
      if (regras.length) out.regras_guardadas_deste_cliente = regras;
      const assuntos = [...new Set(a.assuntos)];
      const rs = await Promise.all(assuntos.map((s) => consultas.consultar(ASSUNTOS[s], { cliente: String(c.id),
        ...(s === 'documentos' ? { tipo: a.tipo_documento, apenas_validos: a.so_validos } : {}) })));
      assuntos.forEach((s, i) => { const { cliente, ...resto } = rs[i]; out[s] = resto; });
      return out;
    }
    if (nome === 'abrir_na_tela') {
      let acao;
      if (a.cliente) {
        const { c, resposta } = achar(a.cliente, ctx); if (!c) return resposta;
        acao = a.botao ? noPerfil(c, a.botao) : abrirPerfil(c);
      } else if (a.botao) return { erro: 'Diga de qual cliente.' };
      else acao = abrirPagina(a.pagina);
      if (!acao) return { erro: 'Diga qual página ou qual cliente abrir.' };
      ctx.avisar('acao', acao);
      return { feito: acao.msg };
    }
    if (nome === 'lembrar_regra') {
      let c = null;
      if (a.cliente) { const r = achar(a.cliente, ctx); if (!r.c) return r.resposta; c = r.c; }
      const r = memoria.gravar({ texto: a.regra, clienteId: c && c.id, clienteNome: c && c.Title, autor: ctx.usuario });
      return { guardado: r.texto, numero: r.id, cliente: c ? c.Title : undefined };
    }
    if (nome === 'esquecer_regra') return memoria.apagar(a.numero) ? { apagada: a.numero } : { erro: 'Não existe regra com esse número.' };
    if (nome === 'organizar_documentos') {
      const { c, resposta } = achar(a.cliente, ctx); if (!c) return resposta;
      ctx.demorado(LIMITE_ORGANIZAR_MS);
      const regras = memoria.doCliente(c.id);
      const feito = await documentos.organizar(c, { soConferir: a.so_conferir, olhar: a.olhar, dias: a.dias > 0 ? a.dias : undefined, pasta: a.pasta }, ctx);
      const pg = pagamentos.listar({ clienteId: c.id, pedidoId: ctx.pedidoId });
      return { ...(regras.length ? { regras_guardadas_deste_cliente: regras } : {}), ...feito, ...(pg.total ? { pagamentos_para_registrar: pg } : {}) };
    }
    if (nome === 'decidir_documento') {
      ctx.demorado(LIMITE_ORGANIZAR_MS);
      return documentos.decidir(a.documento, { ignorar: a.ignorar, tipo: a.tipo, destino: a.destino, item: a.item, emissao: a.emissao, validade: a.validade, mesmoAssim: a.mesmo_assim, olhar: a.olhar }, nomes.porId, ctx);
    }
    if (nome === 'desfazer_organizacao') return documentos.desfazer(null, ctx.usuario);
    if (nome === 'pagamentos_recebidos') {
      if (!a.cliente) return pagamentos.listar({ pedidoId: ctx.pedidoId });
      const { c, resposta } = achar(a.cliente, ctx); if (!c) return resposta;
      return { cliente: c.Title, ...pagamentos.listar({ clienteId: c.id, pedidoId: ctx.pedidoId }) };
    }
    if (nome === 'emitir_documento') return { pronta: await emissao.pedidoDoClaude(a, ctx) };
    if (nome === 'registrar_pagamento') return pagamentos.registrar(a.pagamento, a, ctx);
    if (nome === 'desfazer_pagamento') return pagamentos.desfazer(a.pagamento, ctx);
    const args = { ...a };
    if (args.cliente) {
      const { c, resposta } = achar(args.cliente, ctx); if (!c) return resposta;
      // O registro do portal guarda CPF, não o id do cadastro
      args.cliente = nome === 'relatorio_acessos_portal' ? String(c.CPF || c.Title) : String(c.id);
    }
    return consultas.consultar(nome, args);
  }

  async function executar(nome, entrada, ctx) {
    const def = DEFINICOES.find((d) => d.name === nome);
    if (!def) return { texto: JSON.stringify({ erro: `Ferramenta desconhecida: ${nome}` }), erro: true };
    const v = validar(def, entrada);
    if (v.erro) return { texto: JSON.stringify({ erro: v.erro }), erro: true };
    try { const r = await rodar(nome, v.args, ctx); return { texto: enxugar(r), ...(r && r.pronta ? { pronta: r.pronta } : {}) }; }
    catch (e) { return { texto: JSON.stringify({ erro: e.message }), erro: true }; }
  }
  return { executar, achar };
}

module.exports = { DEFINICOES, ANDAMENTO, criarFerramentas, validar, enxugar };
