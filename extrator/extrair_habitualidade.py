# -*- coding: utf-8 -*-
"""
Lê PDFs de comprovação de habitualidade (ANEXO E do Decreto 11.615/2023) emitidos
pelos sistemas dos clubes (ex.: Voope Clubes, Shooting House) e devolve os registros.

Uso: python extrair_habitualidade.py arquivo1.pdf [arquivo2.pdf ...]
Saída (JSON): [{ "arquivo", "ehHabitualidade", "cpf", "nome", "clube", "emissao", "registros": [...] }]
Cada registro: { data (AAAA-MM-DD), hora, sigma, qtd, calibre, uso, evento, tipo ('treino'|'competicao'),
                 ambito ('treino'|'clube'|'estadual'|'nacional'|'internacional'), modalidade }
"""
import json
import re
import sys
import unicodedata

import pdfplumber

RE_DATAHORA = re.compile(r"(\d{2})/(\d{2})/(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)")
RE_LINHA = re.compile(r"^\s*\d{1,3}\s+(\d{2})/(\d{2})/(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)\s+(\d{3,9})\s+(\d{1,4})\b\s*(.*)$")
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


def registro(d, m, a, hora, sigma, qtd, calibre, uso, evento):
    tipo, ambito, mod = classifica(evento)
    return {"data": f"{a}-{m}-{d}", "hora": hora[:5], "sigma": sigma, "qtd": int(qtd) if str(qtd).isdigit() else 0,
            "calibre": limpa(calibre), "uso": uso, "evento": limpa(evento), "tipo": tipo, "ambito": ambito, "modalidade": mod}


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
                if len(preench) == 1 and len(preench[0]) <= 30 and not any(u0.startswith(x) for x in NAO_CALIBRE):
                    estado["calibre"] = preench[0]
                continue
            achou = True
            mdh = RE_DATAHORA.search(cel[idx])
            resto = [c for c in cel[idx + 1:] if c != ""]
            sigma = next((c for c in resto if re.fullmatch(r"\d{3,9}", c)), "")
            depois = resto[resto.index(sigma) + 1:] if sigma in resto else resto
            qtd = next((c for c in depois if re.fullmatch(r"\d{1,4}", c)), "0")
            evento = depois[-1] if depois and not re.fullmatch(r"\d{1,4}", depois[-1]) else ""
            regs.append(registro(mdh.group(1), mdh.group(2), mdh.group(3), mdh.group(4), sigma, qtd, estado["calibre"], estado["uso"], evento))
    return regs if achou else None


def ler_texto(texto, estado):
    """Layout em texto corrido (ex.: Voope Clubes): 'ATENÇÃO — CALIBRE .38 SPL' e uma linha por registro."""
    regs = []
    for linha in texto.split("\n"):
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
        if m:
            regs.append(registro(m.group(1), m.group(2), m.group(3), m.group(4), m.group(5), m.group(6), estado["calibre"], estado["uso"], m.group(7)))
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
