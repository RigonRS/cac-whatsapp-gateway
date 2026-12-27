# -*- coding: utf-8 -*-
# ============================================================
# LEITOR DE DOCUMENTOS DA ARIA (sem Claude, sem custo).
# Diz o tipo do documento, as datas, os CPFs e quem assinou. Aproveita o extrator do Gestão
# para CRAF, guia, SIMAF, CTF, psicológica, teste de tiro e filiação.
#
# Uso:   python3 ler.py ler arquivo1 [arquivo2 ...]      -> uma linha de JSON por arquivo
#        python3 ler.py pdf entrada saida.pdf            -> foto vira PDF (já desvirada)
#        python3 ler.py imagens entrada pasta [paginas]  -> páginas em JPG, para o Claude ver
# ============================================================
import datetime
import io
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "extrator"))
import pdfplumber  # noqa: E402
import extrair_documentos as X  # noqa: E402
import renomeador as R  # noqa: E402
from PIL import Image, ImageOps  # noqa: E402

Image.MAX_IMAGE_PIXELS = 60_000_000
HOJE = datetime.date.today
MES = "janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro"
NMES = {m: i + 1 for i, m in enumerate(MES.split("|"))}


def data(d, m, a):
    try:
        a = int(a)
        return datetime.date(a + 2000 if a < 100 else a, int(m), int(d))
    except ValueError:
        return None


def datas(tn):
    """Todas as datas do texto (já sem acento): [(posição, data)]."""
    out = [(m.start(), data(*m.groups())) for m in re.finditer(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b", tn)]
    out += [(m.start(), data(m[1], NMES[m[2]], m[3])) for m in re.finditer(r"\b(\d{1,2})[ºo°]?\s*(?:de\s+)?(" + MES + r")\s*(?:de\s+)?(\d{4})\b", tn)]
    return sorted((p, d) for p, d in out if d)


def data_depois(tn, rotulo, alcance=60):
    """Primeira data logo depois de um rótulo (ex.: 'emitida em')."""
    for m in re.finditer(rotulo, tn):
        for p, d in datas(tn[m.end():m.end() + alcance]):
            return d
    return None


# ---------------------------------------------------------------------------
# Tipo do documento. Cada regra olha o texto sem acento e em minúsculas.
# "ini" = começo do documento, onde fica o título.
# ---------------------------------------------------------------------------
PAGOU = (r"comprovante\s+(?:de\s+|do\s+)?(?:pagamento|pix|transa[cg]|transfer|envio|agendamento)|comprovante bb|pix enviado|recibo de pagamento\s+nsu"
         r"|status operacao conclu|operacao efetivada|boletos?\s+cooperativa origem|pagamento (?:pix )?(?:realizado|efetuado) com sucesso")


def tipo_novo(tn, ini):
    """Tipos que têm preferência sobre todos. Recebe o texto numa linha só: em foto, a frase quebra no meio."""
    tem = lambda *ps: all(re.search(p, tn) for p in ps)  # noqa: E731
    no_ini = lambda *ps: all(re.search(p, ini) for p in ps)  # noqa: E731
    # Print ou foto do código do gov.br: não serve para nada depois de usado
    if tem(r"em duas etapas|compart\w* esse codigo|esse codigo com|solicita \S+ (?:seu )?\S* ?codigo|codigo de liberacao de acesso") and not no_ini(r"declara|certid"):
        return "codigo_gov"
    if tem(r"rural no car\b|registro no car\b|cadastro ambiental rural|coordenadas geograficas do centroide|area de servidao administrativa") and not tem(r"simaf|sus scrofa|javali|manejo de fauna"):
        return "car"
    if tem(PAGOU) and tem(r"\d,\d{2}\b") and not no_ini(r"declara|requerimento|laudo|nota fiscal|contracheque|holerite|salario"):
        if tem(r"pague (?:com|via|por) (?:o )?pix") and len(tn) > 1500:
            return None   # conta de luz ou água com o Pix impresso
        return "gru_paga" if tem(r"\bgru\b|recolhimento da uniao|pagtesouro|tesouro nacional|funapol") else "comprovante_pagamento"
    if no_ini(r"inexistencia de arma") or tem(r"nao haver arma de fogo registrada"):
        return "declaracao_sem_arma"
    if tem(r"retificacao da validade do certificado|formulario de solicitacao de (?:retificacao|correcao)"):
        return "correcao_cr"
    if no_ini(r"declaracao de (?:nao possuir )?segundo endereco") or (no_ini(r"declara") and tem(r"nao possu(?:ir|o) segundo endereco")):
        return "segundo_endereco"
    if tem(r"autorizacao (?:de|para) (?:caca|acesso a propriedade)|carta de anuencia|desta autorizacao, au"):
        return "autorizacao_caca"
    if no_ini(r"ocorrencia policial|registro de (?:perda|ocorrencia)|boletim de ocorrencia") or tem(r"solicitacao de registro de ocorrencia|objetos/documentos|endereco do comunicante|quando, onde e como"):
        return "boletim_ocorrencia"
    if no_ini(r"alvara") and tem(r"\bjuiz|vara civel|inventario") and not tem(r"folha corrida"):
        return "alvara_judicial"
    if tem(r"registro civil das pessoas naturais|certidao de (?:nascimento|casamento)|matricula:? \d{6} ?\d{2} ?\d{2} ?\d{4} ?\d"):
        return "certidao_civil"
    return None


def tipo_extra(tn, ini):
    linha = re.sub(r"\s+", " ", tn)
    tem = lambda *ps: all(re.search(p, tn) or re.search(p, linha) for p in ps)  # noqa: E731
    no_ini = lambda *ps: all(re.search(p, ini) for p in ps)  # noqa: E731
    if no_ini(r"\brequerimento d[eo]\b|numero do requerimento") and not no_ini(r"certidao|procuracao"):
        return "requerimento"
    if no_ini(r"\bprocuracao\b") or no_ini(r"\boutorgante"):
        return "procuracao"
    if no_ini(r"titular do endereco|declaracao do proprietario do imovel"):
        return "titular_endereco"
    if no_ini(r"declaracao de filiacao"):
        return None   # o extrator do Gestão cuida (traz clube e número)
    if no_ini(r"declaracao de seguranca d[eo] acervo|\bdsa\b") or (no_ini(r"declara") and tem(r"seguranca d[eo] (?:meu |seu )?acervo|cofre ou lugar seguro")):
        return "dsa"
    if no_ini(r"anexo c\b|declaracao de inexistencia de inquerito") or (no_ini(r"declara") and tem(r"nao (?:estar|estou|responde).{0,80}(?:inquerito|processo criminal)")):
        return "anexo_c"
    if no_ini(r"declaracao de (?:nao )?residencia|declaracao de endereco") or (no_ini(r"declara") and tem(r"(?:residi|residente|residencia).{0,160}ultimos (?:0?5|cinco)")):
        return "declaracao_residencia"
    if no_ini(r"habitualidade") or no_ini(r"anexo e\b"):
        return "habitualidade"
    if no_ini(r"termo de transferencia|transferencia de propriedade"):
        return "termo_transferencia"
    if no_ini(r"\brequerimento\b") and not no_ini(r"certidao"):
        return "requerimento"
    if tem(r"sistema nacional de informacoes criminais"):
        return "antecedentes_pf"   # é da Polícia Federal, não da Justiça Federal
    if tem(r"energia eletrica|[ft]iscal d\w+ ene\w{2,4}a|kwh|danf3e|(?:fornecimento|fatura|conta) de agua|corsan|saneamento|unidade consumidora|roteiro ?de ?leitura|conta de (?:luz|agua|telefone)|carne de pagamento.{0,60}internet") and not tem(r"certidao de|certifica"):
        return "residencia"
    certidao = tem(r"certid|certific[ao]|nada consta|folha corrida|antecedentes")
    if certidao:
        if tem(r"superior tribunal militar|justica militar da uniao|tribunal de justica militar|crimes? militares"):
            return "certidao_militar"
        if tem(r"crimes? eleitora|(?:tribunal superior|justica|tribunal regional) eleitoral"):
            return "quitacao_eleitoral" if tem(r"quite|quitacao") and not tem(r"crimes? eleitora") else "certidao_eleitoral"
        if tem(r"justica federal|tribunal regional federal|conselho da justica federal|secao judiciaria"):
            return "certidao_federal"
        if tem(r"folha corrida|tribunal de justica|poder judiciario|comarca|juizo (?:estadual|de direito)"):
            return "certidao_estadual"
        if tem(r"policia civil|instituto[- ]geral de pericias|antecedentes criminais|secretaria d[ea] (?:estado d[ea] )?seguranca|instituto de identificacao"):
            return "certidao_policia_civil"
    if tem(CNH) and len(tn) < 6000 and not tem(r"apolice|seguradora"):
        return "identidade"
    if tem(r"carteira de identidade|registro geral|cedula de identidade|instituto de identificacao|valida em todo o territorio nacional") and len(tn) < 3500 and not tem(r"conselho (?:regional|federal)|declar[ao]|requer"):
        return "identidade"
    if tem(r"\bgru\b|guia de recolhimento da uniao"):
        return "gru_paga" if tem(r"comprovante|pagamento (?:efetuado|realizado)|autenticacao|pago em|pix") else "gru"
    if tem(r"nota fiscal|danfe|nf-e|nfc-e") and tem(r"pistola|revolver|espingarda|carabina|fuzil|rifle|\barmas?\b") and not tem(PRODUTOR):
        return "nota_fiscal"
    if tem(r"\brge\b|\bceee\b|copel|celesc|coprel|certaja|fatura.{0,40}(?:telefon|internet|servico)|\biptu\b"):
        return "residencia"
    if tem(PRODUTOR) or any(tem(r) for _, r in OCUPACAO):
        return "ocupacao"
    if tem(r"\bdanfe\b|\bdanfse\b|nota fiscal.{0,120}(?:serie|chave|emissao|eletronica)|chave de acesso"):
        return "nota_fiscal_outra"
    if tem(r"recibo do (?:sacado|pagador)|linha digitavel|nosso numero|carne de pagamento|ficha de compensacao"):
        return "boleto"
    if tem(r"planilha|n\S* serie.{0,60}muni", r"caca e tir|clube de tiro|\btiro\b") and len(tn) < 6000:
        return "planilha_treino"
    return None


# Segunda chance, com texto de foto (falhado): só entra quando nem o extrator do Gestão reconheceu.
def tipo_de_foto(tn):
    tem = lambda *ps: all(re.search(p, tn) for p in ps)  # noqa: E731
    if tem(r"capacidade tecnica.{0,40}manuseio"):
        return "teste_tiro"
    if tem(r"cadastro tecnico fed|certificado nao habilita"):
        return "ctf"
    if tem(r"(?:cad\.? ?|no )sinarm|sinarm:? ?\d{4}/|registro (?:federal )?de arma", r"especie|calibre|marca"):
        return "craf"
    if tem(r"certifi[cg]ado de registro") and tem(r"exercito|ministerio da|regiao|produtos controlados|cacador|atirador|colecion"):
        return "cr"
    return None


def eh_print(tn):
    """Tela de celular ou de computador (conversa, e-mail, site): hora no topo ou muitos horários."""
    ini = tn[:70].replace("\n", " ")
    return bool(re.match(r"\W*\d{1,2}:\d{2}\b", ini) or re.search(r"arquivo editar exibir|escidas? |caixa de entrada", tn[:200])
                or len(re.findall(r"\b\d{1,2}:\d{2}\b(?!:)", tn)) >= 3 or re.search(r"portal ?p[ft]\.? ?gov|portalpf", tn))


CNH = (r"carteira nacional(?! d[eo] (?:identidade|saude|vacina))|identidade ?/ ?org\w*\.? ?emissor|carteira nacion\S* de hab|driver ?licen[sc]e|permiso de conducc?i|cat\.? ?hab|registro nacional de carteiras|senatran|denatran"
       r"|assinador serpro|digital nacional de transito|secretaria nacional de transito")
PRODUTOR = r"nota (?:fiscal )?d[eo] produtor|microprodutor|do\(s\) produtor|produtor(?:es)? rura"
# Comprovantes de ocupação, do nome mais específico para o mais geral: (rótulo do arquivo, como reconhecer)
OCUPACAO = [
    ("Carteira de Trabalho", r"carteira de trabalho|ctps digital|contratos? de trabalho"),
    ("Contracheque", r"contracheque|holerite|recibo de pagamento de salario|demonstrativo de pagamento|folha mensal|\bmensalista\b|adiantamento.{0,20}13|salario base"),
    ("Contrato Social", r"contrato social|quadro de socios|alteracao contratual"),
    ("MEI", r"microempreendedor|certificado da condicao"),
    ("Cartão CNPJ", r"cadastro nacional da pessoa juridica|comprovante de inscricao e de situacao cadastral"),
    ("Benefício do INSS", r"beneficio.{0,80}inss|inss.{0,200}beneficio|extrato previdenciario"),
    ("Imposto de Renda", r"imposto de renda|rendimentos"),
    ("Relatório de Faturamento", r"relatorio de faturamento|declaracao de faturamento"),
    ("Comprovante de Ocupação", r"declaracao de (?:ocupacao|trabalho|vinculo)|ocupacao licita|secretaria da fazenda.{0,60}ficha de cadastro|inscricao estadual"),
]
UF_IBGE = {"11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO", "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL",
           "28": "SE", "29": "BA", "31": "MG", "32": "ES", "33": "RJ", "35": "SP", "41": "PR", "42": "SC", "43": "RS", "50": "MS", "51": "MT", "52": "GO", "53": "DF"}


def numero_car(tn):
    """RS-4318200-56AE6D3A...: 7 números do município e 32 letras ou números. None se a foto cortou algum."""
    for m in re.finditer(r"(\d{7})\s*-\s*((?:[0-9a-f][\s.,-]{0,2}){32})(?![0-9a-f])", tn):
        if "protocolo" in tn[max(0, m.start() - 40):m.start()] or m[1][:2] not in UF_IBGE:
            continue
        return f"{UF_IBGE[m[1][:2]]}-{m[1]}-{re.sub(r'[^0-9a-f]', '', m[2]).upper()}"
    return None


# ---------------------------------------------------------------------------
# Comprovante de pagamento: valor, dia, quem pagou e em qual conta do escritório caiu
# ---------------------------------------------------------------------------
MESES3 = "jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez"
CONTA_PF = r"simone\s+b\w*\s+pegoraro|\b\d{3}[., ]?699[., ]?740[-. ]?\d{2}\b|(?<!\d)699[., ]{0,2}740"
CONTA_PJ = r"pegoraro\s*(?:&|e)\s*rigon|\bs[. ]*b[. ]*pegoraro\s+ltda|\bsp assessoria e serv|27[., ]?977[., ]?026|27977026"
PAPEL = (r"(?P<rec>recebedor|destinatario|\bdestino\b|favorecido|beneficiario|quem recebeu|\bpara\b)|(?P<pag>pagador|solicitante|devedor|quem pagou|\borigem\b)")
BANCOS = (("Sicredi", r"sicredi|\b92555150\b|\b748\b"), ("Banco do Brasil", r"\b(?:bco|banco) do brasil\b|\b00000000\b"), ("Cresol", r"cresol"))
# A mesma lista de bancos da forma de pagamento dos orçamentos, no Gestão (BANCOS_ORC)
BANCOS_ORC = ("Sicredi PF", "Sicredi PJ", "Banco do Brasil PJ", "Cresol PJ")


def primeira_data(t):
    ach = []
    for m in re.finditer(r"\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b", t):
        ach.append((m.start(), data(*m.groups())))
    for m in re.finditer(r"\b(\d{1,2})[ /-]?(?:de )?(" + MESES3 + r")[a-z]*\.?[ /-]?(?:de )?(\d{4})\b", t):
        ach.append((m.start(), data(m[1], MESES3.split("|").index(m[2]) + 1, m[3])))
    return next((d for _, d in sorted(ach, key=lambda x: x[0]) if d and 2015 <= d.year <= HOJE().year + 1), None)


def pagamento(tn):
    """Dados do comprovante. "para_nos" = o dinheiro entrou numa conta do escritório (e não saiu dela)."""
    t = re.sub(r"\s+", " ", tn)
    v = next((x for x in re.findall(r"r[$s8]\s*:?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})(?!\d)", t) if not re.fullmatch(r"0+,00", x)), None)
    v = v or next((x for x in re.findall(r"valor[^\d]{0,40}(\d{1,3}(?:\.\d{3})*,\d{2})(?!\d)", t) if x != "0,00"), None)
    agendado = bool(re.search(r"comprovante de agendamento|pagamento agendado|agendado para|agendado com sucesso", t))
    dia = None
    for rot in ((r"agendad[oa] para",) if agendado else ()) + (r"realizad[oa]s? em|transferid[oa] em|efetuad[oa] em|pago em|data d[ao] (?:pagamento|transacao|transferencia|operacao)|data e hora da transacao",):
        for m in re.finditer(rot, t):
            dia = dia or primeira_data(t[m.end():m.end() + 30])
    dia = dia or primeira_data(t)
    papeis = [(m.start(), m.lastgroup) for m in re.finditer(PAPEL, t)]
    da_chave = lambda pos: re.search(r"chave(?: pix)?:?\s*$", t[max(0, pos - 14):pos])  # noqa: E731   # alguns bancos põem a chave no fim
    papel = lambda pos: "chave" if da_chave(pos) else next((g for p, g in reversed(papeis) if p < pos), None)  # noqa: E731
    contas = sorted([(m.start(), "PF") for m in re.finditer(CONTA_PF, t)] + [(m.start(), "PJ") for m in re.finditer(CONTA_PJ, t)])
    dentro = [(p, c) for p, c in contas if papel(p) == "rec"]
    fora = [c for p, c in contas if papel(p) == "pag"]
    out = {"valor": float(v.replace(".", "").replace(",", ".")) if v else None, "data": dia.isoformat() if dia else None, "agendado": agendado,
           "para_nos": bool(dentro) and not fora, "conta": None, "instituicao": None, "banco": None, "pagador": None, "id": None}
    if out["para_nos"]:
        ini = dentro[0][0]
        fim = next((p for p, g in papeis if p > ini and g == "pag"), len(t))
        trecho = t[ini:min(fim, ini + 330)]
        # A chave diz a conta: CPF = PF, CNPJ = PJ. Com chave de celular ou e-mail, vale o documento de quem recebeu.
        chave = next((c for p, c in contas if papel(p) == "chave"), None)
        out["conta"] = chave or dentro[0][1]
        achados = sorted((m.start(), nome) for nome, p in BANCOS for m in [re.search(p, trecho)] if m)
        out["instituicao"] = achados[0][1] if achados else None
        if not achados and not re.search(r"institu|\bbanco\b", trecho) and out["conta"] == "PF":
            out["instituicao"] = "Sicredi"   # a única conta de pessoa física da lista
        b = f"{out['instituicao']} {out['conta']}"
        out["banco"] = b if b in BANCOS_ORC else None
        m = (re.search(r"\borigem nome:?\s*([a-z][a-z .'&-]{5,70})", t) or re.search(r"nome do pagador:?\s*([a-z][a-z .'&-]{5,70})", t) or re.search(r"pagador:?\s+(?:nome:?\s+|de\s+)?([a-z][a-z .'&-]{5,70})", t)
             or re.search(r"solicitante:?\s*([a-z][a-z .'&-]{5,70})", t) or re.search(r"\bde:?\s+([a-z][a-z .'&-]{8,70}?)\s+(?:cpf|cnpj)", t))
        if m:
            nome = re.split(r"\b(?:cpf|cnpj|institu\w*|agencia|cooperativa|conta|banco|chave|valor|nome|id)\b", m[1])[0].strip(" .-&'")
            out["pagador"] = nome.title() if len(nome) >= 6 else None
        m = re.search(r"\b(e\d{8}20\d{10}[a-z0-9]{11})\b", t)
        out["id"] = m[1] if m else None
    return out


def rotular(tipo, tn):
    """(rótulo, detalhe) para o nome do arquivo. O rótulo só vem quando é mais específico que o tipo."""
    com_linhas, tn = tn, re.sub(r"\s+", " ", tn)
    acha = lambda p: re.search(p, tn)  # noqa: E731
    if tipo == "car":
        m = re.search(r"nome do imovel rural:?\s*([^\n]{3,60}?)\s*(?:\n|municipio|$)", com_linhas)
        im = re.sub(r"[^a-z0-9]+", " ", m[1]).strip()[:40].strip().title() if m else ""
        return None, " - ".join(x for x in (numero_car(tn), im) if x) or None
    if tipo in ("comprovante_pagamento", "gru_paga", "boleto"):
        p = pagamento(tn)
        v = f"{p['valor']:,.2f}".replace(",", "#").replace(".", ",").replace("#", ".") if p["valor"] else None
        det = [f"R$ {v}"] if v else []
        if tipo == "comprovante_pagamento" and p["para_nos"]:
            det.append(p["banco"] or f"conta {p['conta']}")
        return ("Agendamento de Pagamento" if tipo == "comprovante_pagamento" and p["agendado"] else None), " - ".join(det) or None
    if tipo == "residencia":
        for r, p in (("Conta de Luz", r"energia|kwh|danf3e|\brge\b|\bceee\b|copel|celesc|coprel|certaja"), ("Conta de Água", r"corsan|\bagua\b|saneamento|esgoto"),
                     ("Conta de Internet", r"internet|fibra|banda larga"), ("Conta de Telefone", r"telefon|celular|\bvivo\b|\bclaro\b"), ("IPTU", r"\biptu\b")):
            if acha(p):
                return r, None
    if tipo == "identidade":
        if acha(CNH):
            return "CNH", None
        if acha(r"conselho (?:regional|federal)|\boab\b"):
            return "Carteira Profissional", None
        return ("CIN" if acha(r"carteira de identidade nacional|registro geral ?[-/] ?cpf") else "RG"), None
    if tipo == "ocupacao":
        return ("Cadastro de Produtor Rural" if acha(r"ficha de cadastro|inscricao estadual.{0,80}produtor") and not acha(r"nota (?:fiscal )?d[eo] produtor") else "Nota de Produtor Rural" if acha(PRODUTOR) else next((r for r, p in OCUPACAO if acha(p)), None)), None
    if tipo == "nota_fiscal_outra" and acha(r"danfse|nfs-?e|nota fiscal de servico"):
        return "Nota Fiscal de Serviço", None
    if tipo == "certidao_civil":
        return ("Certidão de Casamento" if acha(r"certidao de casamento") else "Certidão de Nascimento" if acha(r"certidao de nascimento") else None), None
    if tipo == "titular_endereco" and acha(r"guarda d[eo] acervo"):
        return None, "guarda do acervo"
    return None, None


# Tipos que o texto sozinho não garante: ficam para o usuário confirmar quando algo não bate
FRACOS = {"ocupacao", "identidade", "residencia", "gru", "gru_paga", "nota_fiscal", "antecedentes_pf", "titular_endereco"}
SO_TITULO = {"codigo_gov", "car", "comprovante_pagamento", "declaracao_sem_arma", "correcao_cr", "segundo_endereco", "autorizacao_caca", "boletim_ocorrencia", "alvara_judicial", "titular_endereco", "procuracao", "dsa", "anexo_c", "declaracao_residencia", "habitualidade", "termo_transferencia", "requerimento"}
DO_EXTRATOR = {"craf": "craf", "gt": "guia", "simaf": "simaf", "ctf": "ctf", "ap": "psicologica", "tt": "teste_tiro", "filiacao": "filiacao", "cr": "cr"}
# Rótulos que vêm antes da data de emissão em cada tipo
EMISSAO = r"(?:emitid[oa]|expedid[oa]|data d[aeo] emissao|data de expedicao|dt\.? ?emissao|emissao|certidao gerada|gerad[oa]|consulta realizada)[^\d\n]{0,45}"


def emissao(tipo, tn):
    """(data, certeza). Sem rótulo claro, a certeza é falsa e o Claude confere."""
    hoje = HOJE()
    if tipo == "comprovante_pagamento":   # o dia em que pagou, não o dia em que imprimiu
        d = pagamento(tn)["data"]
        return (datetime.date.fromisoformat(d), True) if d else (None, False)
    ok = lambda d: d and datetime.date(hoje.year - 12, 1, 1) <= d <= hoje + datetime.timedelta(days=1)  # noqa: E731
    d = data_depois(tn, EMISSAO)
    if ok(d):
        return d, True
    # "Vacaria/RS, 3 de dezembro de 2026": a última data por extenso que não seja de lei nem de nascimento
    fim = []
    for m in re.finditer(r"\b(\d{1,2})[ºo°]?\s*de\s+(" + MES + r")\s+de\s+(\d{4})", tn):
        antes = tn[max(0, m.start() - 45):m.start()]
        linha = antes.split("\n")[-1]
        de_lei = re.search(r"decreto|\blei\b|portaria|instrucao|resolucao|nascid|medida provisoria|\bn[ºo°.]", linha) or re.search(r"\d[\d./-]*\s*,?\s*de\s*$", antes)
        if not de_lei:
            fim.append(data(m[1], NMES[m[2]], m[3]))
    fim += [data(*m.groups()) for m in re.finditer(r"(?:^|\n)[a-z .'-]{3,40}(?:/ ?[a-z]{2}|- ?[a-z]{2})?\s*,\s*(\d{2})/(\d{2})/(\d{4})", tn)]
    fim = [x for x in fim if ok(x)]
    if fim:
        return fim[-1], True
    todas = [x for _, x in datas(tn) if ok(x) and (hoje - x).days < 730]
    return (max(todas), False) if todas else (None, False)


# ---------------------------------------------------------------------------
# Assinatura digital: quem assinou e quando, pelo certificado que está dentro do PDF
# ---------------------------------------------------------------------------
def certificados(bruto):
    """Certificados dentro da assinatura. Procura um por um: o gov.br grava num formato que o leitor pronto recusa."""
    from cryptography import x509
    out, i = [], 0
    while True:
        i = bruto.find(b"\x30\x82", i)
        if i < 0:
            return out
        tam = 4 + int.from_bytes(bruto[i + 2:i + 4], "big")
        if bruto[i + 4:i + 6] == b"\x30\x82" and bruto[i + 8:i + 10] == b"\xa0\x03" and i + tam <= len(bruto):
            try:
                out.append(x509.load_der_x509_certificate(bruto[i:i + tam]))
                i += tam
                continue
            except Exception:
                pass
        i += 2


def quem_assinou(bruto):
    """(nome, cpf) do dono do certificado."""
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    certs = certificados(bruto)
    if not certs:
        return "", ""
    emissores = {c.issuer.rfc4514_string() for c in certs if c.issuer != c.subject}
    folha = next((c for c in certs if c.subject.rfc4514_string() not in emissores), certs[0])
    cn = folha.subject.get_attributes_for_oid(NameOID.COMMON_NAME)
    nome = cn[0].value if cn else ""
    cpf = re.search(r":(\d{11})$", nome)
    cpf = cpf[1] if cpf else ""
    if not cpf:   # no padrão brasileiro o CPF vem depois da data de nascimento, num campo próprio
        try:
            for x in folha.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.OtherName):
                m = re.search(rb"\d{8}(\d{11})", x.value) if x.type_id.dotted_string == "2.16.76.1.3.1" else None
                if m:
                    cpf = m[1].decode()
        except Exception:
            pass
    return re.sub(r":\d+$", "", nome).strip(), cpf


def assinaturas(caminho):
    from pdfminer.pdfdocument import PDFDocument
    from pdfminer.pdfparser import PDFParser
    from pdfminer.pdftypes import resolve1
    out = []
    with open(caminho, "rb") as fh:
        doc = PDFDocument(PDFParser(fh))
        vistos = set()
        for xref in doc.xrefs:
            for oid in xref.get_objids():
                if oid in vistos:
                    continue
                vistos.add(oid)
                try:
                    o = doc.getobj(oid)
                except Exception:
                    continue
                if not isinstance(o, dict) or "ByteRange" not in o or "Contents" not in o:
                    continue
                dia, quando = None, resolve1(o.get("M"))
                m = re.search(rb"(\d{4})(\d{2})(\d{2})", quando) if isinstance(quando, bytes) else None
                if m:
                    dia = f"{int(m[1])}-{int(m[2]):02d}-{int(m[3]):02d}"
                try:
                    nome, cpf = quem_assinou(resolve1(o["Contents"]))
                except Exception:
                    nome, cpf = "", ""
                if not nome:
                    n = resolve1(o.get("Name"))
                    nome = n.decode("latin-1", "ignore").strip() if isinstance(n, bytes) else ""
                out.append({"nome": nome, "cpf": cpf, "data": dia})
    return out


# ---------------------------------------------------------------------------
# Imagens e OCR
# ---------------------------------------------------------------------------
def tesseract(img, *extra, prazo=45):
    exe = R.tesseract_cmd()
    if not exe:
        return ""
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "p.png")
        img.save(p)
        cmd = [exe, p, "stdout", *extra]
        td = Path(R.__file__).resolve().parent / "tessdata"
        if td.is_dir():
            cmd += ["--tessdata-dir", str(td)]
        try:
            r = subprocess.run(cmd, capture_output=True, timeout=prazo)
            return r.stdout.decode("utf-8", "ignore")
        except (subprocess.TimeoutExpired, OSError):
            return ""


def abrir_foto(caminho):
    """Foto em pé, sem transparência e em tamanho de documento."""
    im = ImageOps.exif_transpose(Image.open(caminho))
    if im.mode not in ("RGB", "L"):
        fundo = Image.new("RGB", im.size, "white")
        im = im.convert("RGBA")
        fundo.paste(im, mask=im.split()[-1])
        im = fundo
    im.thumbnail((2400, 2400))
    return im


def palavras(t):
    return len(re.findall(r"[A-Za-zÀ-ú]{4,}", t))


# Palavras comuns: foto de cabeça para baixo também "lê" muitas palavras, só que nenhuma existe.
COMUNS = set(("para com nao nome data que por valor cpf cnpj rua numero municipio estado brasil federal registro arma pagamento codigo esse uma dos das nacional documento validade "
              "emissao endereco bairro cidade cep total nascimento filiacao orgao hoje bom dia certificado declaro portador justica policia ministerio republica federativa imovel rural area "
              "nota fiscal vencimento cliente conta agencia banco pix realizado seu sua este esta como mais foi ser tem ate sem sobre entre carteira identidade habilitacao").split())


def boas(t):
    return sum(p in COMUNS for p in re.findall(r"[a-z]{3,}", R.norm(t)))


def ler_imagem(im):
    """(imagem em pé, texto). Gira só quando o que leu não faz sentido."""
    t = tesseract(im, "-l", "por")
    if boas(t) >= 4:
        return im, t
    peq = im.copy()
    peq.thumbnail((1400, 1400))   # descobre o lado certo numa cópia menor; a leitura final é na inteira
    melhor = (boas(t), palavras(t), 0)
    for g in ((180, 90, 270) if palavras(t) >= 15 else (270, 90, 180)):
        tv = tesseract(peq.rotate(g, expand=True), "-l", "por", prazo=15)   # foto comum não pode prender o servidor
        melhor = max(melhor, (boas(tv), palavras(tv), g))
        if melhor[0] >= 6:
            break
    if not melhor[2] or melhor[0] < 2:
        return im, t
    v = im.rotate(melhor[2], expand=True)
    tv = tesseract(v, "-l", "por")
    return (v, tv) if boas(tv) >= boas(t) else (im, t)


def foto_lida(caminho):
    return ler_imagem(abrir_foto(caminho))


def pdf_como_foto(caminho, paginas=2):
    """Digitalização com texto embaralhado: lê a página de novo, como se fosse foto."""
    import pypdfium2
    doc = pypdfium2.PdfDocument(caminho)
    try:
        ims = [doc[i].render(scale=2.5).to_pil().convert("RGB") for i in range(min(paginas, len(doc)))]
    finally:
        doc.close()
    for im in ims:
        im.thumbnail((2400, 2400))
    return "\n".join(ler_imagem(im)[1] for im in ims)


def formato(caminho):
    with open(caminho, "rb") as f:
        b = f.read(1024)
    if b"%PDF" in b:
        return "pdf"
    if b[:2] == b"PK":
        return "word"
    if b[:4] == b"\xd0\xcf\x11\xe0":
        return "word"
    try:
        with Image.open(caminho) as im:
            im.verify()
        return "foto"
    except Exception:
        return "outro"


def ler(caminho):
    s = {"formato": "outro", "paginas": 0, "tipo": None, "certo": False, "emissao": None, "emissao_certa": False,
         "validade": None, "cpfs": [], "texto": "", "ocr": False, "assinaturas": [], "campos": {}, "avisos": [], "rotulo": None, "detalhe": None, "legivel": False}
    try:
        s["formato"] = formato(caminho)
        campos = {}
        if s["formato"] == "pdf":
            try:
                aberto = pdfplumber.open(caminho)
            except Exception:   # PDF protegido ou com defeito: lê como foto
                aberto = None
            if aberto is None:
                s["paginas"], s["ocr"] = 1, True
                texto = pdf_como_foto(caminho)
                tn = R.norm(texto)
                tipo, campos = classificar(texto, tn, None)
            else:
              with aberto as pdf:
                s["paginas"] = len(pdf.pages)
                texto, s["ocr"] = R.texto_do_pdf(pdf)
                if len(re.findall(r"([A-Za-z])\1{3}(?=([A-Za-z])\2{3})", texto)) >= 5:   # letra em negrito gravada 4 vezes
                    texto = re.sub(r"([A-Za-zÀ-ú])\1{3}", r"\1", texto)
                if boas(texto) < 4:
                    outro = pdf_como_foto(caminho)
                    if boas(outro) > boas(texto):
                        texto, s["ocr"] = outro, True
                tn = R.norm(texto)
                tipo, campos = classificar(texto, tn, pdf)
            try:
                s["assinaturas"] = assinaturas(caminho)
            except Exception:
                pass
        elif s["formato"] == "foto":
            s["paginas"], s["ocr"] = 1, True
            _, texto = foto_lida(caminho)
            tn = R.norm(texto)
            tipo, campos = classificar(texto, tn, None)
        else:
            return s
        s["tipo"], s["campos"] = tipo, campos
        s["rotulo"], s["detalhe"] = rotular(tipo, tn) if tipo else (None, None)
        if tipo == "comprovante_pagamento":
            s["pagamento"] = pagamento(tn)
        s["legivel"] = boas(texto) >= 4
        s["cpfs"] = X.cpfs_no_texto(texto)
        s["validade"] = campos.get("validade") or (validade_escrita(tn) if tipo in ("identidade", "cr", "craf", "ctf") else None)
        if campos.get("data_exame"):
            s["emissao"], s["emissao_certa"] = campos["data_exame"], True
        elif campos.get("data_declaracao"):
            s["emissao"], s["emissao_certa"] = campos["data_declaracao"], True
        elif tipo:
            d, certa = emissao(tipo, tn)
            s["emissao"], s["emissao_certa"] = (d.isoformat() if d else None), certa
        if not re.search(r"assinado (?:digital|eletronica)mente|documento assinado", tn):
            pass
        elif not s["assinaturas"]:
            s["carimbo_assinatura"] = True   # o texto fala em assinatura, mas o certificado não está no arquivo
        # Só é "certo" o que veio de texto de verdade: OCR pode trocar números.
        s["certo"] = bool(tipo) and not s["ocr"] and tipo not in FRACOS
        if s["paginas"] > 5 and tipo not in ("guia", "requerimento", "habitualidade"):
            s["certo"] = False   # arquivo comprido costuma ter vários documentos juntos
        s["texto"] = re.sub(r"\s+", " ", tn)[:9000]
    except Exception as e:
        s["avisos"].append(f"erro ao ler: {type(e).__name__}: {e}"[:200])
    return s


def classificar(texto, tn, pdf):
    ini = "\n".join([x for x in tn.split("\n") if x.strip()][:12])
    linha, ini1 = re.sub(r"\s+", " ", tn), re.sub(r"\s+", " ", ini)
    t = tipo_novo(linha, ini1) or tipo_extra(tn, ini)
    if t in SO_TITULO:
        return t, {}
    base = X.tipo_documento(tn, texto)
    # "Guia de tráfego" e "registro de arma" aparecem citados em muitos textos: certidão tem preferência
    if base in DO_EXTRATOR and not (t and (t.startswith("certidao") or t == "residencia") and base in ("gt", "cr")):
        campos = {}
        if pdf is not None and base in X.EXTRATORES:
            try:
                campos = X.EXTRATORES[base](texto, tn, pdf)[0]
            except Exception:
                campos = {}
        elif base == "ap":
            campos = X.extrair_ap(texto, tn, None)[0]
        elif base == "tt":
            campos = X.extrair_tt(texto, tn, None)[0]
        return DO_EXTRATOR[base], {k: v for k, v in campos.items() if isinstance(v, (str, type(None)))}
    f = tipo_de_foto(linha)
    if f and t in (None, "nota_fiscal_outra", "ocupacao", "planilha_treino"):
        return f, {}
    if not t and pdf is None and eh_print(linha):
        return "print_tela", {}
    return t, {}


def validade_escrita(tn):
    """Data depois da palavra "validade". Na CNH a emissão vem ao lado: fica a mais distante."""
    linha = re.sub(r"\s+", " ", tn)
    for m in re.finditer(r"validade|valid[oa] ate", linha):
        ds = [d for _, d in datas(linha[m.end():m.end() + 45]) if 2005 <= d.year <= HOJE().year + 15]
        if ds:
            return max(ds).isoformat()
    return None


def fazer_pdf(entrada, saida):
    im, _ = foto_lida(entrada)
    im.convert("RGB").save(saida, "PDF", resolution=200.0, quality=85)


def imagens(entrada, pasta, paginas=2):
    """Páginas em JPG de até 1500 pontos: legível para o Claude e barato."""
    feitas = []
    if formato(entrada) == "foto":
        ims = [foto_lida(entrada)[0]]
    else:
        import pypdfium2
        doc = pypdfium2.PdfDocument(entrada)
        idx = list(range(len(doc)))
        if len(idx) > paginas:   # a assinatura costuma ficar na última página
            idx = idx[:paginas - 1] + [idx[-1]]
        ims = [doc[i].render(scale=2).to_pil() for i in idx]
    for i, im in enumerate(ims):
        im = im.convert("RGB")
        im.thumbnail((1500, 1500))
        p = os.path.join(pasta, f"p{i}.jpg")
        im.save(p, "JPEG", quality=80)
        feitas.append({"arquivo": p, "largura": im.width, "altura": im.height})
    return feitas


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    modo, resto = sys.argv[1], sys.argv[2:]
    if modo == "ler":
        for c in resto:
            print(json.dumps(ler(c), ensure_ascii=False), flush=True)
    elif modo == "pdf":
        fazer_pdf(resto[0], resto[1])
        print(json.dumps({"ok": True}))
    elif modo == "imagens":
        print(json.dumps(imagens(resto[0], resto[1], int(resto[2]) if len(resto) > 2 else 2)))


if __name__ == "__main__":
    main()
