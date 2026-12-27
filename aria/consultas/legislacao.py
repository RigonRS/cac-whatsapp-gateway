# -*- coding: utf-8 -*-
# ============================================================
# LEGISLAÇÃO — procura nos textos da pasta "legislacao" os trechos mais parecidos
# com a pergunta. Os PDFs já foram convertidos para .txt (uma linha "[[pagina N]]" antes
# de cada página). Para incluir uma norma nova: gere o .txt e coloque na pasta.
# ============================================================
import glob
import math
import os
import re
import unicodedata

PASTA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "legislacao")
_trechos = None
_STOP = set("a o as os de da do das dos e ou que com por para em no na nos nas um uma ao aos se sua seu "
            "qual quais sobre como pode posso diz lei decreto portaria norma instrucao normativa "
            "artigo legislacao".split())


def _norm(s):
    s = unicodedata.normalize("NFD", str(s or "").lower())
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def _palavras(s):
    # Tira o "s" do plural para "guias" achar "guia".
    return [w.rstrip("s") for w in re.findall(r"[a-z0-9]+", _norm(s)) if len(w) > 2 and w not in _STOP]


def _quebrar(texto, tam=900, sobra=150):
    texto = re.sub(r"\s+", " ", texto).strip()
    out, i = [], 0
    while i < len(texto):
        out.append(texto[i:i + tam])
        i += tam - sobra
    return out


def _carregar():
    global _trechos
    if _trechos is not None:
        return _trechos
    out = []
    for caminho in sorted(glob.glob(os.path.join(PASTA, "*.txt"))):
        nome = os.path.basename(caminho)[:-4]
        with open(caminho, encoding="utf-8", errors="ignore") as f:
            partes = re.split(r"\[\[pagina (\d+)\]\]", f.read())
        paginas = [(None, partes[0])] + [(int(partes[i]), partes[i + 1]) for i in range(1, len(partes) - 1, 2)]
        for pag, texto in paginas:
            for bloco in _quebrar(texto):
                cont = {}
                for w in _palavras(bloco):
                    cont[w] = cont.get(w, 0) + 1
                out.append((nome, pag, bloco, cont))
    _trechos = out
    return out


def consultar_legislacao(pergunta, maximo=4):
    trechos = _carregar()
    if not trechos:
        return {"erro": "Nenhum texto de legislação instalado no servidor."}
    termos = set(_palavras(pergunta))
    if not termos:
        return {"erro": "Pergunta muito curta para procurar na legislação."}
    # Palavra rara vale mais; repetir muito a mesma palavra quase não soma.
    n = len(trechos)
    peso = {t: math.log(1 + n / (1 + sum(1 for x in trechos if t in x[3]))) for t in termos}
    pont = []
    for nome, pag, bloco, cont in trechos:
        s = sum(peso[t] * (cont[t] / (cont[t] + 1.0)) * 2 for t in termos if t in cont)
        nome_n = _norm(nome)
        s += sum(4 for num in re.findall(r"\d[\d.]{2,}", str(pergunta)) if num.replace(".", "") in nome_n)
        if s > 0:
            pont.append((s, nome, pag, bloco))
    pont.sort(key=lambda x: -x[0])
    return {"encontrados": min(len(pont), maximo),
            "trechos": [{"documento": d, "pagina": p, "trecho": b} for (_s, d, p, b) in pont[:maximo]]}
