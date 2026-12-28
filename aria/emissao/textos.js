// ============================================================
// ARIA / EMISSÃO — texto dos documentos da aba "Emissão Docs" do Gestão, sem gastar crédito.
// O texto é o MESMO do app.js do Gestão (emissao.test.js compara os dois): mudou lá, mude aqui.
// Cada documento vira uma lista de blocos, que o pdf.py desenha.
// As certidões ficam de fora: os sites têm proteção contra robô.
// ============================================================
const D = {
  procuracao: { nome: 'Procuração', artigo: 'a', curto: 'a Procuração', arquivo: 'Procuração', endereco: true },
  anexoC: { nome: 'Anexo C', artigo: 'o', curto: 'o Anexo C', arquivo: 'Anexo C', endereco: true },
  dsa: { nome: 'DSA', artigo: 'a', curto: 'a DSA', arquivo: 'DSA', endereco: true },
  residencia5: { nome: 'Declaração de Residência (5 anos)', artigo: 'a', curto: 'a Declaração de Residência', arquivo: 'Declaração de Residência 5 anos', endereco: true },
  correcaoCR: { nome: 'Formulário de Correção do Vencimento do CR', artigo: 'o', curto: 'o Formulário de Correção do CR', arquivo: 'Formulário de Correção do CR' },
  semArmaAtirador: { nome: 'Declaração de Inexistência de Arma (Exclusão de Atirador)', artigo: 'a', curto: 'a Declaração de Inexistência de Arma', arquivo: 'Declaração de Inexistência de Arma' },
};

const s = (v) => String(v == null ? '' : v).trim();
const esc = (v) => s(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const b = (v) => `<b>${esc(v)}</b>`;
const data = (iso) => { const [a, m, d] = s(iso).split('T')[0].split('-'); return d ? `${d}/${m}/${a}` : ''; };
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const extenso = (iso) => { const [a, m, d] = iso.split('-').map(Number); return `${d} de ${MESES[m - 1]} de ${a}`; };
const cpfFmt = (v) => { const n = s(v).replace(/\D/g, ''); return n.length === 11 ? n.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : s(v); };
const nacional = (n) => (s(n).toLowerCase().includes('brasil') ? 'Brasileiro(a)' : s(n));

const temEnd2 = (c) => !!(s(c.Endereco2) || s(c.Cidade2));
const ende = (c, n) => ({ rua: s(c['Endereco' + n]), num: s(c['Numero' + n]), compl: s(c['Complemento' + n]), bairro: s(c['Bairro' + n]), cidade: s(c['Cidade' + n]), uf: s(c[`UF${n}Endereco`]), cep: s(c['CEP' + n]) });
const resumoEnd = (c, n) => { const e = ende(c, n); return [e.rua, e.num, e.bairro, e.cidade, e.uf, e.cep].filter(Boolean).join(', ') || '(vazio)'; };

const enderecoDoc = (e) => [e.rua, e.num && `n° ${e.num}`, e.compl, e.bairro, e.cidade, e.uf, e.cep && `CEP ${e.cep}`].filter(Boolean).join(', ');
const enderecoResid = (e) => { const cid = [e.cidade, e.uf].filter(Boolean).join('-'); return [e.rua, e.num && `nº ${e.num}`, e.bairro, cid && `cidade de ${cid}`, e.cep && `CEP ${e.cep}`].filter(Boolean).join(', '); };
const rgTxt = (c) => `${esc(c.RG)}${s(c.OrgaoEmissor) ? ' ' + esc(c.OrgaoEmissor) : ''}${s(c.UFDoc) ? '/' + esc(c.UFDoc) : ''}`;
const natural = (c) => `natural de ${esc(c.Naturalidade)}${s(c.UFNaturalidade) ? '/' + esc(c.UFNaturalidade) : ''}, nascido em ${esc(data(c.DataNascimento))}`;
const p = (x, op) => ({ t: 'p', x, ...op });
const localData = (e, hoje) => p(`${esc(e.cidade)}${e.uf ? '/' + esc(e.uf) : ''}, ${extenso(hoje)}`, { al: 'c', antes: 36 });
const pessoa = (c, e) => `Eu, ${b(c.Title)}, ${esc(nacional(c.Nacionalidade))}, ${esc(c.Profissao)}, ${natural(c)}, com endereço em ${esc(enderecoDoc(e))}, portador do RG ${rgTxt(c)} e CPF nº ${esc(c.CPF)}`;

const MONTAR = {
  anexoC: (c, x) => [
    { t: 'titulo', x: 'DECLARAÇÃO DE INEXISTÊNCIA DE INQUÉRITOS POLICIAIS<br/>OU PROCESSOS CRIMINAIS' },
    p(`${pessoa(c, x.end)}, declaro que não existem inquéritos policiais ou processos criminais em meu nome, tanto no estado de domicílio quanto nos demais entes federativos.`),
    localData(x.end, x.hoje), { t: 'assina', linhas: [b(c.Title), 'REQUERENTE'] }],
  dsa: (c, x) => [
    { t: 'titulo', x: 'DECLARAÇÃO DE SEGURANÇA DO ACERVO (DSA) — ENDEREÇO DE ACERVO' },
    p(`${pessoa(c, x.end)}, DECLARO, para os devidos fins <b>JUNTO À POLÍCIA FEDERAL</b> que o local de guarda do meu acervo de ${b((s(c.Categoria) || 'CAC').split(',').map(s).filter(Boolean).join(', ') || 'CAC')} possui cofre ou lugar seguro, com tranca, para armazenamento das armas de fogo desmuniciadas de que sou proprietário, e de que adotarei as medidas necessárias para impedir que menor de dezoito anos de idade ou pessoa civilmente incapaz se apodere de arma de fogo sob minha posse ou de minha propriedade, observado o disposto no art. 13 da Lei nº 10.826, de 2003.`),
    localData(x.end, x.hoje), { t: 'assina', linhas: [b(c.Title), 'REQUERENTE'] }],
  // x.outorgado vem do Gestão publicado (ver procurador.js): os dados do procurador não ficam neste código.
  procuracao: (c, x) => [
    p(`Data de Emissão: ${data(x.hoje)}`, { al: 'd', tam: 10 }),
    { t: 'titulo', x: 'PROCURAÇÃO' },
    p(`<b>Outorgante</b> ${pessoa(c, x.end)}.`),
    p(x.outorgado),
    p('Pelo presente instrumento particular de mandato a parte que assina, denominada outorgante, nomeia e constitui como procurador o outorgado acima qualificado, outorgando-lhe os poderes necessários para representá-lo junto aos seguintes órgãos: Comando da 3ª Região Militar e Polícia Federal-SINARM, em seu Serviço de Fiscalização de Produtos Controlados, para promoção da entrega dos documentos de solicitação de concessão de alteração, apostilamento em Certificado de Registro, da promoção e da entrega da concessão de guia de tráfego dos produtos controlados constantes dos acervos por esse órgão controlado, bem como a retirada dos despachos (e/ou documentos) referentes às concessões elencadas, exclusivamente, sendo vedado seu substabelecimento.'),
    localData(x.end, x.hoje), { t: 'assina', linhas: [b(c.Title)] }],
  residencia5: (c, x) => {
    const per = (i, f) => (i || f ? ` de ${esc(i || '____')} até ${esc(f || '____')}` : '');
    const a = x.anos, itens = [`${esc(enderecoResid(ende(c, 1)))}${per(a.ini1, a.fim1)}`];
    if (temEnd2(c)) itens.push(`${esc(enderecoResid(ende(c, 2)))}${per(a.ini2, a.fim2)}`);
    for (const o of a.adicionais || []) if (s(o.end)) itens.push(`${esc(o.end)}${per(o.i, o.f)}`);
    const cid = [x.end.cidade, x.end.uf].filter(Boolean).join('-');
    return [{ t: 'titulo', x: 'DECLARAÇÃO DE RESIDÊNCIA DOS ÚLTIMOS 5 ANOS' },
      p(`Eu, ${b(c.Title)}, ${esc(nacional(c.Nacionalidade))}, ${esc(s(c.EstadoCivil).toLowerCase())}, ${esc(c.Profissao)}, portador do RG Nº ${rgTxt(c)} e CPF Nº ${esc(c.CPF)}, residente e domiciliado na ${esc(enderecoResid(x.end))}, DECLARO com base na Lei 7.115/83 e reconhecimento no Despacho SEI/PF 142758587, Processo 08211.001855/2025-41, que residi nos últimos 5 (cinco) anos e tenho como domicílio eleitoral, residencial e de atividades profissionais no município de ${esc(cid)}, nos seguintes endereços:`),
      ...itens.map((t, i) => p(`${i + 1}- ${t}.`, { depois: 4.5 })),
      p(`${esc(cid)}, ${extenso(x.hoje)}`, { al: 'c', antes: 36 }), { t: 'assina', linhas: [b(c.Title)], antes: 52 }];
  },
  correcaoCR: (c, x) => {
    const L = (r, v) => ({ rot: r, val: esc(v) }), larga = (r, v) => ({ larga: `<b>${r}</b> ${esc(v)}`.trim() }), sec = (v) => ({ sec: v });
    return [{ t: 'tabela', linhas: [
      { titulo: 'FORMULÁRIO DE SOLICITAÇÃO DE RETIFICAÇÃO DA VALIDADE DO CERTIFICADO DE REGISTRO (CR)' }, sec('1. IDENTIFICAÇÃO DO REQUERENTE'),
      L('Nome completo', c.Title), L('CPF', cpfFmt(c.CPF)), L('E-mail', c.Email), L('Telefone', c.Celular || c.Telefone), sec('2. DADOS DO CERTIFICADO DE REGISTRO'),
      L('Número do CR', c.NumeroCR), larga('Data de emissão do CR:', data(x.datas.emissao)), larga('Validade que consta atualmente no sistema:', data(x.datas.atual)), larga('Validade correta do CR:', data(x.datas.correta)),
      sec('3. ACESSO AO SISTEMA'), larga('O requerente consegue acessar o Portal PF e realizar a solicitação de revalidação do CR?', ''), larga('( ) Sim', ''), larga('(X) Não. Anexar Print do erro no sistema PortalPF.', ''),
      sec('5. DECLARAÇÃO DO REQUERENTE'), larga('Declaro que as informações prestadas neste formulário são verdadeiras e que os documentos apresentados correspondem aos dados do meu Certificado de Registro.', ''),
      larga('Solicito a análise da divergência apontada e, caso constatada inconsistência cadastral, a adoção das providências necessárias à retificação da validade do meu CR no sistema, de modo a possibilitar a regularização de minha situação cadastral.', ''),
      L('Local e data:', `${s(c.Cidade1)}${s(c.Cidade1) ? ', ' : ''}${extenso(x.hoje)}`), { rot: 'Assinatura do requerente:', val: '', alto: 52 }] }];
  },
  semArmaAtirador: (c, x) => {
    const e = ende(c, 1), local = [e.cidade, e.uf].filter(Boolean).join('/');
    const onde = [e.rua, e.num && 'n° ' + e.num, e.compl, e.bairro, local, e.cep && 'CEP ' + e.cep].filter(Boolean).join(', ');
    return [{ t: 'titulo', x: '<u>DECLARAÇÃO DE INEXISTÊNCIA DE ARMA EM ACERVO</u>', tam: 12, depois: 52 },
      p(`Eu, ${b(c.Title)}, CPF ${esc(cpfFmt(c.CPF))}, com endereço na ${esc(onde)}, <b>DECLARO NÃO</b> haver arma de fogo registrada em meu acervo de <b>ATIRADOR DESPORTIVO</b>.`, { recuo: 34 }),
      p(`${esc(local)}${local ? ', ' : ''}${extenso(x.hoje)}`, { al: 'd', antes: 82 }), { t: 'assina', linhas: [esc(c.Title)], antes: 90, largura: 270 }];
  },
};

// O que falta no cadastro para o documento sair completo (mesma conferência do Gestão).
function faltando(tipo, c, n) {
  const e = ende(c, n), g = `${n}° endereço`;
  const rua = [[`rua (${g})`, e.rua], [`número (${g})`, e.num], [`bairro (${g})`, e.bairro], [`cidade (${g})`, e.cidade], [`UF (${g})`, e.uf], [`CEP (${g})`, e.cep]];
  const base = [['nome', c.Title], ['CPF', c.CPF]], doc = [['RG', c.RG], ['órgão emissor do RG', c.OrgaoEmissor], ['UF do RG', c.UFDoc], ['nacionalidade', c.Nacionalidade], ['profissão', c.Profissao]];
  const nasc = [['naturalidade', c.Naturalidade], ['UF da naturalidade', c.UFNaturalidade], ['data de nascimento', c.DataNascimento]];
  const l = { procuracao: [...base, ...doc, ...nasc, ...rua], anexoC: [...base, ...doc, ...nasc, ...rua], dsa: [...base, ...doc, ...nasc, ...rua, ['atividades do CR', c.Categoria]],
    residencia5: [...base, ...doc, ['estado civil', c.EstadoCivil], ...rua], correcaoCR: [...base, ['e-mail', c.Email], ['telefone', c.Celular || c.Telefone], ['número do CR', c.NumeroCR], ['cidade', c.Cidade1]],
    semArmaAtirador: [...base, ['rua (1° endereço)', c.Endereco1], ['cidade (1° endereço)', c.Cidade1]] }[tipo];
  return l.filter(([, v]) => !s(v)).map(([k]) => k);
}
const montar = (tipo, c, x) => MONTAR[tipo](c, { ...x, end: ende(c, x.n || 1) });

module.exports = { DOCS: D, montar, faltando, temEnd2, resumoEnd };
