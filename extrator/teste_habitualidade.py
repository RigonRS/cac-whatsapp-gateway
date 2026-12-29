# -*- coding: utf-8 -*-
"""Teste do leitor de habitualidade, com dados inventados. Uso: python teste_habitualidade.py"""
import extrair_habitualidade as h

ESPECIE = """Calibre de uso permitido Tipo de Evento
01 ARMA CURTA 10/12/2026 123456 5 TREINAMENTO
18:10:00
02 ARMA CURTA 15/07/2026 123456 10 PROVA INTERNA
20:35:00
03 ARMA CURTA 05/08/2025 15 TREINAMENTO
20:14:00
Livro/Sistema (4): 011111 Folha/Nº Registro (4): 011111 Data de Emissão: 28/12/2026
14:50:41
Calibre de uso restrito Tipo de Evento
01 ARMA LONGA RAIADA 10/12/2026 18:10:00 7654321 5 1ª ETAPA ESTADUAL"""
CALIBRE = """Calibre de uso permitido Tipo de Evento
ATENÇÃO — CALIBRE .38
01 24/11/2026 20:32:00 15 TREINAMENTO
02 24/11/2026 20:33:00 123456 5 TREINAMENTO
03 23/11/2026 20:33:00 0000000 5 TREINAMENTO
04 22/11/2026 20:33:00 52 10 TREINAMENTO
05 21/11/2026 20:33:00 150 3 GUN REGIONAL"""


def ler(t):
    return h.ler_texto(t, {"calibre": "", "uso": "permitido"})


a = ler(ESPECIE)
assert [(r["data"], r["hora"], r["sigma"], r["qtd"], r["especie"], r["uso"]) for r in a] == [
    ("2026-12-10", "18:10", "123456", 5, "ARMA CURTA", "permitido"),
    ("2026-07-15", "20:35", "123456", 10, "ARMA CURTA", "permitido"),
    ("2025-08-05", "20:14", "", 15, "ARMA CURTA", "permitido"),
    ("2026-12-10", "18:10", "7654321", 5, "ARMA LONGA RAIADA", "restrito")], a
assert a[1]["tipo"] == "competicao" and a[2]["evento"] == "TREINAMENTO" and a[3]["evento"] == "1ª ETAPA ESTADUAL"
b = ler(CALIBRE)
assert [(r["sigma"], r["qtd"], r["evento"]) for r in b] == [
    ("", 15, "TREINAMENTO"), ("123456", 5, "TREINAMENTO"), ("", 5, "TREINAMENTO"), ("", 10, "TREINAMENTO"), ("", 150, "3 GUN REGIONAL")], b
assert {r["calibre"] for r in b} == {".38"}
print("leitor de habitualidade: ok")
