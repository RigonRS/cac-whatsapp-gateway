# -*- coding: utf-8 -*-
# ============================================================
# TRABALHADOR DE CONSULTAS DA ARIA — processo que fica ligado e responde ao Node.
# Entrada (uma linha JSON por pedido): {"id": 1, "nome": "relatorio_extras", "args": {...}}
# Saída   (uma linha JSON por pedido): {"id": 1, "ok": true, "resultado": {...}}
# Fica ligado para não pagar o tempo de abrir o Python a cada pergunta.
# ============================================================
import inspect
import json
import sys

import consultas as C
import legislacao as L

LIBERADAS = [
    "processos_do_cliente", "detalhar_processo", "armas_do_cliente", "documentos_do_cliente",
    "dados_ibama_do_cliente", "orcamentos_do_cliente", "pagamentos_do_cliente", "situacao_acervo",
    "detalhes_cliente", "relatorio_orcamentos", "tabela_de_valores", "simular_orcamento",
    "relatorio_gru_pendentes", "vencimentos_gru", "relatorio_movimentacoes", "relatorio_acessos_portal",
    "relatorio_extras", "consultar_clientes", "consultar_processos", "clubes_de_tiro",
    "relatorio_validades", "consultar_orcamentos",
]
FUNCS = {n: getattr(C, n) for n in LIBERADAS}
FUNCS["consultar_legislacao"] = L.consultar_legislacao


def executar(nome, args):
    fn = FUNCS.get(nome)
    if not fn:
        return {"erro": f"Consulta desconhecida: {nome}"}
    # Só passa os campos que a função conhece (o modelo às vezes inventa um a mais).
    aceitos = inspect.signature(fn).parameters
    args = {k: v for k, v in (args or {}).items() if k in aceitos and v is not None}
    try:
        return fn(**args)
    except C.SemDados as e:
        return {"erro": f"Os dados de {e} ainda não foram carregados. Tente de novo em instantes."}


def main():
    entrada = sys.stdin.buffer
    saida = sys.stdout.buffer
    for linha in entrada:
        linha = linha.strip()
        if not linha:
            continue
        pid = None
        try:
            p = json.loads(linha)
            pid = p.get("id")
            r = {"id": pid, "ok": True, "resultado": executar(p.get("nome"), p.get("args"))}
        except Exception as e:  # nunca derruba o trabalhador por causa de um pedido
            r = {"id": pid, "ok": False, "erro": f"{type(e).__name__}: {e}"}
        saida.write(json.dumps(r, ensure_ascii=False, default=str).encode("utf-8") + b"\n")
        saida.flush()


if __name__ == "__main__":
    main()
