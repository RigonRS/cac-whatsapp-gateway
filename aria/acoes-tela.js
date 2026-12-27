// ============================================================
// ARIA — ações na tela do Gestão (abrir página, abrir perfil, apertar botão do perfil).
// O servidor só diz o que fazer; quem executa é o aria.js, que tem a própria lista branca.
// ============================================================
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const PAGINAS = {
  dashboard: 'dashboard', inicio: 'dashboard', 'pagina inicial': 'dashboard', painel: 'dashboard',
  clientes: 'clientes', clubes: 'clubes', 'clubes de tiro': 'clubes',
  processos: 'processos', 'consulta de processos': 'consulta-processos', 'meus processos': 'meus-processos',
  demandas: 'minhas-demandas', 'minhas demandas': 'minhas-demandas', 'controle de demandas': 'controle-demandas',
  anotacoes: 'anotacoes', 'minhas anotacoes': 'anotacoes', whatsapp: 'whatsapp', validades: 'validades',
  pagamentos: 'pagamentos', recebidos: 'recebidos', gru: 'pagamentos-gru', 'pagamentos de gru': 'pagamentos-gru',
  valores: 'valores-processos', 'valores dos processos': 'valores-processos',
  extras: 'pagamentos-extras', 'pagamentos de extras': 'pagamentos-extras',
  prazos: 'prazos-processos', 'prazos de processos': 'prazos-processos', orcamentos: 'orcamentos',
  movimentacoes: 'registro-movimentacoes', 'registro de movimentacoes': 'registro-movimentacoes',
  'acessos do portal': 'acessos-portal', 'registro de acessos': 'acessos-portal', configuracoes: 'configuracoes', 'renovacao de crafs': 'renovacao-crafs',
};
// Como cada página é chamada na fala e na tela.
const NOMES = {
  dashboard: 'a página inicial', clientes: 'os clientes', clubes: 'os clubes de tiro', processos: 'os processos',
  'consulta-processos': 'a consulta de processos', 'meus-processos': 'os seus processos', 'minhas-demandas': 'as suas demandas',
  'controle-demandas': 'o controle de demandas', anotacoes: 'as anotações', whatsapp: 'o WhatsApp', validades: 'as validades',
  pagamentos: 'os pagamentos', recebidos: 'os recebidos', 'pagamentos-gru': 'os pagamentos de GRU', 'valores-processos': 'os valores dos processos',
  'pagamentos-extras': 'os pagamentos de extras', 'prazos-processos': 'os prazos dos processos', orcamentos: 'os orçamentos',
  'registro-movimentacoes': 'o registro de movimentações', 'acessos-portal': 'os acessos do portal', configuracoes: 'as configurações', 'renovacao-crafs': 'a renovação de CRAFs',
};
const ACOES = {
  imprimir_dados: ['imprimirDadosCliente', ['id'], 'Imprimindo os dados de'],
  imprimir_armas: ['imprimirArmasCliente', ['id'], 'Imprimindo as armas de'],
  acessar_portal: ['acessarPortalCliente', ['cpf', 'nasc'], 'Abrindo o portal de'],
  novo_orcamento: ['novoOrcamentoComVerificacao', ['id'], 'Abrindo um novo orçamento para'],
  bloquear_portal: ['abrirModalBloquearPortal', ['id'], 'Confirme na tela o bloqueio do portal de'],
  inativar_cliente: ['inativarCliente', ['id'], 'Confirme na tela a inativação de'],
};

function abrirPagina(pagina) {
  const alvo = norm(pagina).replace(/^(?:a |o |as |os )?(?:pagina |tela |aba )?(?:de |do |da |dos |das )?/, '');
  const rota = PAGINAS[alvo] || PAGINAS[norm(pagina)];
  if (!rota) return null;
  return { tipo: 'navegar', rota, params: {}, msg: `Abrindo ${NOMES[rota]}.` };
}
const abrirPerfil = (c) => ({ tipo: 'navegar', rota: 'clientes/perfil', params: { id: String(c.id) }, msg: `Abrindo o perfil de ${c.Title}.` });
function noPerfil(c, acao) {
  const a = ACOES[acao]; if (!a) return null;
  const v = { id: String(c.id), cpf: c.CPF || '', nasc: String(c.DataNascimento || '').split('T')[0] };
  return { tipo: 'chamar', fn: a[0], args: a[1].map((k) => v[k]), msg: `${a[2]} ${c.Title}.` };
}

// Pedidos simples que não precisam do Claude (sem custo e na hora). null = não é um atalho.
function atalho(texto) {
  const t = String(texto || '').trim().replace(/^aria[\s,!]+/i, '').replace(/[.!?]+$/, '').replace(/\s*(?:,\s*)?por favor$/i, '');
  const verbo = /^(?:abr[aei]r?|mostr[ae]r?|v[aá]i?(?: para)?|ir para|ir)\s+/i;
  if (!verbo.test(t)) return null;
  const resto = t.replace(verbo, '').trim();
  const p = resto.match(/^(?:o |a )?(?:perfil|cadastro)\s+d[aeo]s?\s+(.{3,80})$/i);
  // "e", vírgula ou número de tarefas a mais: deixa para o Claude entender
  if (p) return /[,;]|\s(?:e|depois|também)\s+(?:me|abr|mostr|imprim|ver|faz|diz|cria|veja)/i.test(p[1]) ? null : { tipo: 'perfil', nome: p[1] };
  const acao = abrirPagina(resto);
  return acao ? { tipo: 'pagina', acao } : null;
}

module.exports = { PAGINAS, ACOES, abrirPagina, abrirPerfil, noPerfil, atalho };
