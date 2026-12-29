# -*- coding: utf-8 -*-
"""
Lê PDFs de comprovação de habitualidade (ANEXO E do Decreto 11.615/2023) emitidos
pelos sistemas dos clubes (ex.: Voope Clubes, Shooting House) e devolve os registros.

Uso: python extrair_habitualidade.py arquivo1.pdf [arquivo2.pdf ...]
Saída (JSON): [{ "arquivo", "ehHabitualidade", "cpf", "nome", "clube", "emissao", "registros": [...] }]
Cada registro: { data (AAAA-MM-DD), hora, sigma, qtd, calibre, uso, evento, tipo ('treino'|'competicao'),
                 ambito ('treino'|'clube'|'estadual'|'nacional'|'internacional'), modalidade, especie }
O mesmo clube emite dois modelos: um separado por calibre (sem a espécie) e outro com a espécie
("ARMA CURTA") e sem o calibre, em que a hora vem na linha de baixo. Evento sem número de SIGMA
também é devolvido, com sigma "" (a PF não aceita: quem importa precisa ver).
"""
import json
import re
import sys
import unicodedata

import pdfplumber

RE_DATAHORA = re.compile(r"(\d{2})/(\d{2})/(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)")
RE_LINHA = re.compile(r"^\s*\d{1,3}\s+(?:([^\W\d][^\d]*?)\s+)?(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?(?:\s+(.*))?$")
RE_SO_HORA = re.compile(r"^\s*(\d{2}:\d{2}(?::\d{2})?)\s*$")
RE_ESPECIE = re.compile(r"\bARMAS?\b|CURTA|LONGA|REVOLVER|PISTOLA|ESPINGARDA|CARABINA|FUZIL|RIFLE")
SEM_NUMERO = re.compile(r"^(?:[-–—.*/]+|0+|N/?[AC]|S/?N|NAO|SEM)$", re.I)
NAO_CALIBRE = ("CALIBRE DE USO", "REGISTRO DE HABITUALIDADE", "LIVRO/SISTEMA", "SISTEMA:", "ORDEM", "DADOS DA", "TIPO DE EVENTO")


def up(s):
    s = unicodedata.normalize("NFD", str(s or ""))
    return "".join(c for c in s if unicodedata.category(c) != "Mn").upper()


def limpa(s):
    return re.sub(r"\s+", " ", str(s or "")).strip()


def classifica(evento):
    e = up(evento)
    comp = bool(re.search(r"COMPETI|CAMPEONATO|ETAPA|PROVA|TORNEIO|\bCOPA\b|RANKING|SELETIVA", e)) and not e.startswith("TREINO")
    inicio = re.match(r"\s*(INTERNACIONAL|NACIONAL|ESTADUAL|DISTRITAL|REGIONAL)\b", e)
    if not comp:
        ambito = "treino"
    elif inicio:
        ambito = {"INTERNACIONAL": "internacional", "NACIONAL": "nacional"}.get(inicio.group(1), "estadual")
    elif "INTERNACIONAL" in e:
        ambito = "internacional"
    elif "NACIONAL" in e or "BRASILEIRO" in e or "CBTE" in e or "CBTP" in e:
        ambito = "nacional"
    elif re.search(r"ESTADUAL|DISTRITAL|REGIONAL|GAUCHO|ESTADO|FGCT|FEDERACAO", e):
        ambito = "estadual"
    else:
        ambito = "clube"
    mod = ""
    for chave, nome in (("REVOLVER", "Revólver"), ("PISTOLA", "Pistola"), ("ESPINGARDA", "Espingarda"), ("TRAP", "Espingarda"),
                        ("SKEET", "Espingarda"), ("PRATO", "Espingarda"), ("FUZIL", "Carabina/Fuzil"), ("CARABINA", "Carabina/Fuzil")):
        if chave in e:
            mod = nome
            break
    return ("competicao" if comp else "treino"), ambito, mod


def eh_sigma(c):
    """Número de SIGMA: 4 dígitos ou mais. Menos que isso é a quantidade de munição."""
    c = limpa(c)
    return bool(re.fullmatch(r"\d[\d./-]{3,}", c)) and len(re.sub(r"\D", "", c)) >= 4 and not SEM_NUMERO.match(c)


def separa(resto):
    """'834995 5 TREINAMENTO' -> (sigma, qtd, evento). Sem SIGMA: '15 TREINAMENTO' -> ('', '15', 'TREINAMENTO')."""
    partes = limpa(resto).split(" ")
    sigma = ""
    if partes and eh_sigma(partes[0]):
        sigma = partes.pop(0)
    elif len(partes) > 1 and SEM_NUMERO.match(partes[0]) and re.fullmatch(r"\d{1,4}", partes[1]):
        partes.pop(0)
    elif len(partes) > 2 and re.fullmatch(r"\d{1,3}", partes[0]) and re.fullmatch(r"\d{1,4}", partes[1]) and re.match(r"TREIN|PROVA|COMPE|CAMPE|TORNE|COPA", up(partes[2])):
        partes.pop(0)  # número curto na coluna do SIGMA ("52 10 TREINAMENTO"): não é um SIGMA
    qtd = partes.pop(0) if partes and re.fullmatch(r"\d{1,4}", partes[0]) else "0"
    return sigma, qtd, " ".join(partes)


def registro(d, m, a, hora, sigma, qtd, calibre, uso, evento, especie=""):
    tipo, ambito, mod = classifica(evento)
    return {"data": f"{a}-{m}-{d}", "hora": hora[:5], "sigma": sigma, "qtd": int(qtd) if str(qtd).isdigit() else 0,
            "calibre": limpa(calibre), "uso": uso, "evento": limpa(evento), "tipo": tipo, "ambito": ambito, "modalidade": mod, "especie": limpa(especie).upper()}


def ler_tabelas(pagina, estado):
    """Layout em tabela (ex.: Shooting House). Devolve a lista de registros ou None se não houver tabela de registros."""
    regs = []
    achou = False
    for tab in pagina.extract_tables() or []:
        for linha in tab:
            cel = [limpa(c) for c in linha]
            preench = [c for c in cel if c]
            if not preench:
                continue
            u0 = up(preench[0])
            if "CALIBRE DE USO RESTRITO" in u0:
                estado["uso"] = "restrito"
            elif "CALIBRE DE USO PERMITIDO" in u0:
                estado["uso"] = "permitido"
            idx = next((i for i, c in enumerate(cel) if RE_DATAHORA.search(c)), None)
            if idx is None:
                topo = [up(c) for c in cel]
                if any("SIGMA" in c for c in topo) and len(preench) > 2:  # cabeçalho: guarda em que coluna fica cada coisa
                    estado["cols"] = {"n": len(cel), "sigma": next(i for i, c in enumerate(topo) if "SIGMA" in c),
                                      "qtd": next((i for i, c in enumerate(topo) if "QTD" in c or "QUANT" in c or "MUNI" in c), None)}
                if len(preench) == 1 and len(preench[0]) <= 30 and not any(u0.startswith(x) for x in NAO_CALIBRE):
                    estado["calibre"] = preench[0]
                continue
            achou = True
            mdh = RE_DATAHORA.search(cel[idx])
            resto = [c for c in cel[idx + 1:] if c != ""]
            cols = estado.get("cols")
            if cols and cols["n"] == len(cel) and cols["sigma"] > idx:
                bruto = cel[cols["sigma"]]
                sigma = bruto if re.search(r"\d", bruto) and not SEM_NUMERO.match(bruto) else ""
                depois = [c for c in cel[cols["sigma"] + 1:] if c != ""]
            else:
                sigma = next((c for c in resto if eh_sigma(c)), "")
                depois = resto[resto.index(sigma) + 1:] if sigma else resto
            qtd = next((c for c in depois if re.fullmatch(r"\d{1,4}", c)), "0")
            evento = depois[-1] if depois and not re.fullmatch(r"\d{1,4}", depois[-1]) else ""
            especie = next((c for c in cel[:idx] if RE_ESPECIE.search(up(c))), "")
            regs.append(registro(mdh.group(1), mdh.group(2), mdh.group(3), mdh.group(4), sigma, qtd, estado["calibre"], estado["uso"], evento, especie))
    return regs if achou else None


def ler_texto(texto, estado):
    """Layout em texto corrido (ex.: Voope Clubes): 'ATENÇÃO — CALIBRE .38 SPL' e uma linha por registro."""
    regs = []
    linhas = texto.split("\n")
    for n, linha in enumerate(linhas):
        u = up(linha)
        if "CALIBRE DE USO RESTRITO" in u:
            estado["uso"] = "restrito"
        elif "CALIBRE DE USO PERMITIDO" in u:
            estado["uso"] = "permitido"
        mc = re.search(r"CALIBRE\s+(?!DE USO)(.+)$", linha, re.I)
        if mc and ("ATEN" in u or u.strip().startswith("CALIBRE")):
            estado["calibre"] = limpa(mc.group(1))
            continue
        m = RE_LINHA.match(linha)
        if m and (not m.group(1) or RE_ESPECIE.search(up(m.group(1)))):
            hora = m.group(5) or ""
            if not hora:  # modelo com a espécie: a hora fica sozinha na linha de baixo
                h = next((RE_SO_HORA.match(x) for x in linhas[n + 1:n + 3] if RE_SO_HORA.match(x)), None)
                hora = h.group(1) if h else ""
            sigma, qtd, evento = separa(m.group(6) or "")
            if not hora and not evento and qtd == "0":
                continue  # não é linha de evento (ex.: uma data solta)
            regs.append(registro(m.group(2), m.group(3), m.group(4), hora, sigma, qtd, estado["calibre"], estado["uso"], evento, m.group(1) or ""))
    return regs


def cabecalho(texto):
    t = texto
    info = {"cpf": "", "nome": "", "clube": "", "emissao": ""}
    i = up(t).find("DADOS DO ATIRADOR")
    trecho = t[i:] if i >= 0 else t
    m = re.search(r"Nome:\s*(.+?)\s+CPF:\s*([\d\.\-/]+)", trecho)
    if m:
        info["nome"], info["cpf"] = limpa(m.group(1)), m.group(2)
    m = re.search(r"Nome:\s*(.+?)\s+CNPJ", t)
    if m:
        info["clube"] = limpa(m.group(1))
    m = re.search(r"Data de Emiss[aã]o:\s*(\d{2})/(\d{2})/(\d{4})", t, re.I)
    if m:
        info["emissao"] = f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
    return info


def processar(caminho):
    out = {"arquivo": caminho, "ehHabitualidade": False, "cpf": "", "nome": "", "clube": "", "emissao": "", "registros": []}
    try:
        with pdfplumber.open(caminho) as pdf:
            textos = [p.extract_text() or "" for p in pdf.pages]
            completo = "\n".join(textos)
            u = up(completo)
            if "HABITUALIDADE" not in u or "SIGMA" not in u:
                return out
            out["ehHabitualidade"] = True
            out.update(cabecalho(completo))
            estado = {"calibre": "", "uso": "permitido"}
            for pagina, texto in zip(pdf.pages, textos):
                regs = ler_tabelas(pagina, estado)
                if regs is None:
                    regs = ler_texto(texto, estado)
                out["registros"].extend(regs)
    except Exception as e:  # PDF ilegível: devolve vazio com o aviso
        out["erro"] = str(e)
    return out


if __name__ == "__main__":
    resultado = [processar(c) for c in sys.argv[1:]]
    sys.stdout.write(json.dumps(resultado, ensure_ascii=True))
