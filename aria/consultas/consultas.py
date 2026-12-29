# -*- coding: utf-8 -*-
# ============================================================
# CONSULTAS DA ARIA (somente leitura) — copiadas da Aria antiga (assistente-local/tools.py)
# e conferidas com as regras do Gestão V6.32 (app.js). Se uma regra de cálculo mudar no
# Gestão, mude aqui também.
#
# Quem chama é o trabalhador.py. Os dados já vêm baixados pelo dados.js, numa pasta local
# (sem a senha GOV). O cliente chega sempre pelo ID: quem descobre o nome é o nomes.js.
# ============================================================
import os
import re
import json
import difflib
import datetime
import unicodedata

PASTA_DADOS = os.environ.get("ARIA_DADOS", "")
_cache = {}


class SemDados(Exception):
    """O arquivo de dados ainda não foi baixado (ou não existe)."""


def _ler(nome):
    """Lê <pasta>/<nome>.json e guarda na memória até o arquivo mudar."""
    caminho = os.path.join(PASTA_DADOS, f"{nome}.json")
    try:
        st = os.stat(caminho)
    except OSError:
        raise SemDados(nome)
    marca = (st.st_mtime_ns, st.st_size)
    c = _cache.get(nome)
    if c and c[0] == marca:
        return c[1]
    with open(caminho, encoding="utf-8") as f:
        dados = json.load(f)
    _cache[nome] = (marca, dados)
    return dados


def _get(nome):
    """Lista principal: clientes, processos, documentos, armas, orcamentos ou demandas."""
    dados = _ler(nome)
    return dados if isinstance(dados, list) else []


def _get_arquivo(nome):
    """Arquivo extra (movimentacoes, config_extras, valores_padrao...). None se não existir."""
    try:
        return _ler(nome)
    except SemDados:
        return None


def _digits(s):
    return "".join(ch for ch in str(s or "") if ch.isdigit())


def _num(v):
    """Converte para float com segurança (aceita None, '', '1234,56' ou número)."""
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace("R$", "").replace(" ", "")
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return float(s)
    except Exception:
        return 0.0


def _d(iso):
    """Data ISO -> 'AAAA-MM-DD' (ou devolve como está, p/ datas já em dd/mm/aaaa)."""
    return str(iso or "").split("T")[0]


# ---- Normalização de nomes para busca por semelhança (tolera erros de digitação) ----
_PREP = {"da", "de", "do", "das", "dos", "e", "di", "du", "del"}


def _sem_acento(s):
    return "".join(ch for ch in unicodedata.normalize("NFD", str(s or ""))
                   if unicodedata.category(ch) != "Mn")


# ============================================================
# CLIENTE (sempre pelo id; o nome falado é resolvido antes, no nomes.js)
# ============================================================
def _resolver_ou_erro(termo):
    """Retorna (cliente, None) ou (None, erro)."""
    cid = str(termo or "").strip()
    for c in _get("clientes"):
        if cid and str(c.get("id")) == cid:
            return c, None
    return None, {"erro": "Cliente não identificado."}


# ============================================================
# CONSULTAS
# ============================================================
def processos_do_cliente(cliente):
    """Lista os processos de um cliente (aceita nome, CPF ou id)."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    out = []
    for p in _get("processos"):
        if str(p.get("ClienteId")) == cid:
            out.append({
                "id": p.get("id"),
                "tipo": p.get("TipoProcesso"),
                "status": p.get("Status"),
                "protocolo": p.get("NumeroProtocolo"),
                "abertura": _d(p.get("DataAbertura")),
                "prazo": _d(p.get("DataPrazo")),
            })
    return {"cliente": c.get("Title"), "total": len(out), "processos": out}


def detalhar_processo(processo_id):
    """Mostra os detalhes de um processo específico pelo seu id."""
    pid = str(processo_id)
    for p in _get("processos"):
        if str(p.get("id")) == pid:
            return {
                "id": p.get("id"),
                "cliente": p.get("ClienteNome"),
                "cliente_id": p.get("ClienteId"),
                "tipo": p.get("TipoProcesso"),
                "status": p.get("Status"),
                "protocolo": p.get("NumeroProtocolo"),
                "abertura": _d(p.get("DataAbertura")),
                "prazo": _d(p.get("DataPrazo")),
                "valor": p.get("ValorProcesso"),
                "forma_pagamento": p.get("FormaPagamento"),
                "responsavel": p.get("Responsavel"),
                "observacoes": p.get("Observacoes"),
            }
    return {"erro": "Processo não encontrado."}


def armas_do_cliente(cliente):
    """Lista as armas de um cliente (aceita nome, CPF ou id)."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    out = []
    for a in _get("armas"):
        if str(a.get("ClienteId")) == cid:
            out.append({
                "id": a.get("id"),
                "marca": a.get("Marca"),
                "modelo": a.get("Modelo"),
                "calibre": a.get("Calibre"),
                "numero_serie": a.get("NumeroSerie"),
                "sigma": a.get("NumeroSIGMA"),
                "acervo": a.get("AtividadeCadastrada"),
                "grupo_calibre": a.get("GrupoCalibre"),
            })
    return {"cliente": c.get("Title"), "total": len(out), "armas": out}


def _norm_palavras(s):
    # Quebra em palavras e tira o 's' do plural, para casar "guias" com "guia".
    return set(w.rstrip("s") for w in re.findall(r"[a-zà-ÿ]+", (s or "").lower()))


def documentos_do_cliente(cliente, tipo=None, apenas_validos=False):
    """Lista os documentos de UM cliente (CRAF, Guia de Tráfego, etc.).
    tipo: filtra por um tipo (ex.: 'Guia de Tráfego'). apenas_validos: só os dentro da validade."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    hoje = datetime.date.today().isoformat()
    alvo = _norm_palavras(tipo) if tipo else None
    out = []
    for d in _get("documentos"):
        if str(d.get("ClienteId")) != cid:
            continue
        tdoc = d.get("TipoDocumento")
        if alvo and not alvo.issubset(_norm_palavras(tdoc)):
            continue
        venc = _d(d.get("DataValidade"))
        desconsiderada = (tdoc == "Guia de Tráfego" and d.get("Desconsiderada") == "sim")
        valido = bool(venc) and venc >= hoje and not desconsiderada
        if apenas_validos and not valido:
            continue
        out.append({
            "tipo": tdoc,
            "numero_gt": d.get("NumeroGT"),
            "validade": venc,
            "emissao": _d(d.get("DataEmissao")),
            "arma": d.get("ArmaVinculadaDesc"),
            "situacao": "desconsiderada" if desconsiderada else ("válido" if valido else "vencido"),
        })
    out.sort(key=lambda x: (x["validade"] or ""))
    return {"cliente": c.get("Title"), "total": len(out),
            "apenas_validos": bool(apenas_validos), "tipo_filtrado": tipo, "documentos": out}


def _hist_renovacoes(raw):
    try:
        hist = json.loads(raw or "[]")
    except Exception:
        hist = []
    tipo_pt = {"periodica": "Periódica", "processo": "Via Processo",
               "entrega": "Entrega da Autorização de Caça (não é renovação)"}
    out = []
    for h in (hist if isinstance(hist, list) else []):
        out.append({
            "data": h.get("data"),
            "propriedade": h.get("propriedade"),   # só existe nas renovações de SIMAF
            "tipo": tipo_pt.get(h.get("tipo"), h.get("tipo")),
            "renovado_por": h.get("usuario"),
        })
    return out


def dados_ibama_do_cliente(cliente):
    """Dados do IBAMA do cliente: validade e renovações do CTF (Caçador), e as propriedades
    SIMAF com situação (válido/vencido/desconsiderado) e histórico de renovações."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    hoje = datetime.date.today().isoformat()
    try:
        simafs = json.loads(c.get("SIMAFs") or "[]")
    except Exception:
        simafs = []
    lista_simaf = []
    n_validos = n_vencidos = n_desc = 0
    for s in (simafs if isinstance(simafs, list) else []):
        venc = _d(s.get("DataValidade"))
        if s.get("Desconsiderada") == "sim":
            situacao = "desconsiderada"; n_desc += 1
        elif venc and venc >= hoje:
            situacao = "válido"; n_validos += 1
        else:
            situacao = "vencido"; n_vencidos += 1
        lista_simaf.append({
            "propriedade": s.get("NomePropriedade"),
            "car": s.get("CARPropriedade"),
            "cidade": s.get("CidadeSimaf"),
            "uf": s.get("UFSimaf"),
            "validade": venc,
            "situacao": situacao,
        })
    ctf = _d(c.get("DataValidadeCTF"))
    renov_ctf = _hist_renovacoes(c.get("HistoricoRenovacoesCTF"))
    for r in renov_ctf:
        r.pop("propriedade", None)  # CTF não tem propriedade
    return {
        "cliente": c.get("Title"),
        "ctf_validade": ctf or None,
        "ctf_situacao": ("não informado" if not ctf else ("válido" if ctf >= hoje else "vencido")),
        "nao_renovar_ctf": c.get("NaoRenovarCTF") == "sim",
        "ctf_renovacoes": renov_ctf,
        "simaf_total": len(lista_simaf),
        "simaf_validos": n_validos,
        "simaf_vencidos": n_vencidos,
        "simaf_desconsiderados": n_desc,
        "simaf": lista_simaf,
        "simaf_renovacoes": _hist_renovacoes(c.get("HistoricoRenovacoesSIMAF")),
    }


# ---- Pagamentos / Orçamentos (regras copiadas do sistema gestão) ----

def _status_pag_orc(orc):
    tot = (orc or {}).get("total")
    if tot not in (None, "") and _num(tot) == 0:
        return "pago"  # V6.30: sem valor = quitado
    pg = (orc or {}).get("pagamento")
    if not pg or not pg.get("modalidade"):
        return "aberto"
    if pg.get("modalidade") == "avista":
        return "pago"
    if pg.get("formaPagamento") == "Cartão":
        return "pago"  # cartão: sem controle de parcelas
    parcelas = pg.get("parcelas") if isinstance(pg.get("parcelas"), list) else []
    if not parcelas:
        return "pago"
    if all(p.get("pago") for p in parcelas):
        return "pago"
    hoje = datetime.date.today().isoformat()
    atrasada = any((not p.get("pago")) and p.get("dataVencimento") and p.get("dataVencimento") < hoje
                   for p in parcelas)
    return "devedor" if atrasada else "pago_parcial"


def _fracao_paga_orc(orc):
    status = _status_pag_orc(orc)
    if status == "pago":
        return 1.0
    if status == "aberto":
        return 0.0
    pg = (orc or {}).get("pagamento") or {}
    parcelas = pg.get("parcelas") if isinstance(pg.get("parcelas"), list) else []
    if pg.get("modalidade") == "parcelado" and parcelas:
        entrada = float(pg.get("valorEntrada") or 0) if pg.get("temEntrada") else 0.0
        soma = sum(float(x.get("valor") or 0) for x in parcelas)
        pago_p = sum(float(x.get("valor") or 0) for x in parcelas if x.get("pago"))
        total = soma + entrada
        return (pago_p + entrada) / total if total > 0 else 0.0
    return 0.0


def _total_orc(orc):
    pg = (orc or {}).get("pagamento") or {}
    if pg.get("modalidade") == "avista" and pg.get("valorPago") is not None:
        return float(pg.get("valorPago") or 0)
    return float((orc or {}).get("total") or 0)


_STATUS_PAG_PT = {"aberto": "em aberto", "pago": "pago",
                  "pago_parcial": "pago parcialmente", "devedor": "em atraso"}


def orcamentos_do_cliente(cliente):
    """Lista os orçamentos de um cliente, com valor, aprovação e situação de pagamento."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    out = []
    for o in _get("orcamentos"):
        if str(o.get("clienteId")) != cid:
            continue
        itens = o.get("itens") or []
        out.append({
            "id": o.get("id"),
            "numero": o.get("numero"),
            "data": _d(o.get("data")),
            "servicos": [f"{(i.get('qtd') or 1)}x {i.get('tipo')}" for i in itens],
            "total": round(_total_orc(o), 2),
            "aprovacao": o.get("status") or "Pendente",  # Pendente | Aprovado
            "pagamento": _STATUS_PAG_PT.get(_status_pag_orc(o), _status_pag_orc(o)),
        })
    out.sort(key=lambda x: (x["data"] or ""), reverse=True)
    return {"cliente": c.get("Title"), "total": len(out), "orcamentos": out}


def _orc_do_processo(p, orcamentos, demandas):
    did = p.get("demandaId")
    if not did:
        return None
    dem = next((d for d in demandas if str(d.get("id")) == str(did)), None)
    if not dem or not dem.get("orcamentoId"):
        return None
    return next((o for o in orcamentos if str(o.get("id")) == str(dem.get("orcamentoId"))), None)


def _pendente_modelo_antigo(p):
    """Quanto falta receber de um processo sem orçamento (getItensPendentesProcesso do app.js)."""
    valor = _num(p.get("ValorProcesso"))
    if not valor:
        return 0.0
    try:
        pagos = json.loads(p.get("PagamentosJSON") or "{}") or {}
    except Exception:
        pagos = {}
    pago = lambda k: bool((pagos.get(k) or {}).get("pago"))
    if p.get("TipoPagamento") == "Parcelado":
        falta = _num(p.get("ValorEntrada")) if not pago("entrada") else 0.0
        n = int(_num(p.get("NumeroParcelas")))
        if n > 0 and p.get("DataVencimentoParcelas"):
            falta += sum(_num(p.get("ValorParcelas")) for i in range(n) if not pago(f"p{i}"))
        return max(0.0, falta)
    return 0.0 if pago("avista") else valor


def pagamentos_do_cliente(cliente):
    """Resumo financeiro do cliente: quanto já recebeu e quanto falta, por processo.
    Usa o orçamento vinculado quando existe (modelo atual)."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    orcamentos = _get("orcamentos")
    demandas = _get("demandas")
    processos = [p for p in _get("processos") if str(p.get("ClienteId")) == cid]
    linhas = []
    tot_valor = tot_receb = tot_pend = 0.0
    for p in processos:
        valor = float(p.get("ValorProcesso") or 0)
        orc = _orc_do_processo(p, orcamentos, demandas)
        if orc is not None:
            frac = _fracao_paga_orc(orc)
            recebido = round(valor * frac, 2)
            pendente = round(max(0.0, valor - recebido), 2)
            origem = "orçamento vinculado"
        else:
            pendente = round(_pendente_modelo_antigo(p), 2)
            recebido = round(max(0.0, valor - pendente), 2)
            origem = "pagamentos do processo"
        tot_valor += valor
        tot_receb += recebido
        tot_pend += pendente
        linhas.append({
            "processo": p.get("TipoProcesso"),
            "status": p.get("Status"),
            "valor": round(valor, 2),
            "recebido": recebido,
            "pendente": pendente,
            "base_do_calculo": origem,
        })
    return {
        "cliente": c.get("Title"),
        "total_processos": len(processos),
        "valor_total": round(tot_valor, 2),
        "total_recebido": round(tot_receb, 2),
        "total_pendente": round(tot_pend, 2),
        "detalhe": linhas,
    }


# ============================================================
# ACERVOS (limites copiados do sistema gestão)
# ============================================================
_LIMITES_ATIRADOR = {
    "I":   {"total": 4},
    "II":  {"total": 8},
    "III": {"permitido": 12, "restrito": 4},
}


def situacao_acervo(cliente):
    """Calcula quantas armas cabem em CADA acervo do cliente (Caçador, Atirador,
    Colecionador, Defesa Pessoal). Cada acervo é separado e tem seu próprio limite."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    cid = str(c.get("id"))
    categorias = [x.strip() for x in str(c.get("Categoria") or "").split(",") if x.strip()]
    nivel = c.get("NivelAtirador") or "I"
    armas = [a for a in _get("armas") if str(a.get("ClienteId")) == cid]

    def do_acervo(nome):
        return [a for a in armas if a.get("AtividadeCadastrada") == nome]

    def restritas(lista):
        return [a for a in lista if a.get("GrupoCalibre") == "Restrito"]

    def permitidas(lista):
        return [a for a in lista if a.get("GrupoCalibre") == "Permitido"]

    acervos = []

    if "Caçador" in categorias:
        arm = do_acervo("Caçador")
        res = restritas(arm)
        acervos.append({
            "acervo": "Caçador",
            "armas_usadas": len(arm), "limite_armas": 6, "vagas_de_armas": max(0, 6 - len(arm)),
            "restritas_usadas": len(res), "limite_restritas": 2, "vagas_de_restritas": max(0, 2 - len(res)),
        })

    if "Atirador" in categorias:
        arm = do_acervo("Atirador")
        if nivel == "III":
            perm = permitidas(arm)
            res = restritas(arm)
            acervos.append({
                "acervo": "Atirador Nível III",
                "permitidas_usadas": len(perm), "limite_permitidas": 12, "vagas_de_permitidas": max(0, 12 - len(perm)),
                "restritas_usadas": len(res), "limite_restritas": 4, "vagas_de_restritas": max(0, 4 - len(res)),
            })
        else:
            lim = _LIMITES_ATIRADOR.get(nivel, _LIMITES_ATIRADOR["I"])["total"]
            acervos.append({
                "acervo": f"Atirador Nível {nivel}",
                "armas_usadas": len(arm), "limite_armas": lim, "vagas_de_armas": max(0, lim - len(arm)),
            })

    if "Colecionador" in categorias:
        arm = do_acervo("Colecionador")
        acervos.append({
            "acervo": "Colecionador",
            "armas_usadas": len(arm), "limite_armas": "sem limite numérico fixo no sistema",
        })

    armPF = [a for a in armas if a.get("OrgaoCadastro") == "PF - Defesa Pessoal"]
    if armPF:
        perm = permitidas(armPF)
        acervos.append({
            "acervo": "PF Defesa Pessoal",
            "permitidas_usadas": len(perm), "limite_permitidas": 2, "vagas_de_permitidas": max(0, 2 - len(perm)),
            "total_registrado": len(armPF),
        })

    return {
        "cliente": c.get("Title"),
        "nivel_atirador": nivel,
        "total_armas_do_cliente": len(armas),
        "aviso": "Cada acervo é independente e tem seu próprio limite. Nunca some os acervos.",
        "acervos": acervos,
    }


# ============================================================
# DADOS COMPLETOS E RELATÓRIOS (cruzando dados)
# ============================================================
_CLIENTE_OCULTAR = {"SenhaGOV", "SIMAFs", "HistoricoRenovacoesCTF", "HistoricoRenovacoesSIMAF"}


def detalhes_cliente(cliente):
    """Mostra TODOS os dados cadastrais do cliente (exceto a senha do GOV).
    Para CTF/SIMAF em detalhe use dados_ibama_do_cliente."""
    c, err = _resolver_ou_erro(cliente)
    if err:
        return err
    dados = {k: v for k, v in c.items() if k not in _CLIENTE_OCULTAR}
    return {"cliente": c.get("Title"), "dados": dados,
            "obs": "Para CTF/SIMAF detalhados, use dados_ibama_do_cliente."}


def relatorio_orcamentos():
    """Relatório de orçamentos de TODOS os clientes (para somatórios e contagens gerais).
    aguardando_aprovacao = painel 'Orçamentos em Aberto' (status Pendente).
    com_valores_em_aberto = painel 'Orçamentos com valores em aberto' (ainda falta receber)."""
    orcs = _get("orcamentos")
    pend = [o for o in orcs if (not o.get("status")) or o.get("status") == "Pendente"]
    val = [o for o in orcs if o.get("status") != "Rejeitado" and _status_pag_orc(o) != "pago"]

    def resumo(lista):
        return [{"numero": o.get("numero"), "cliente": o.get("clienteNome"),
                 "total": round(_total_orc(o), 2), "data": _d(o.get("data"))}
                for o in sorted(lista, key=lambda x: (_d(x.get("data")) or ""), reverse=True)][:30]

    return {
        "aguardando_aprovacao": {
            "quantidade": len(pend),
            "soma_dos_totais": round(sum(_total_orc(o) for o in pend), 2),
            "lista": resumo(pend),
        },
        "com_valores_em_aberto": {
            "quantidade": len(val),
            "soma_dos_totais": round(sum(_total_orc(o) for o in val), 2),
            "soma_a_receber": round(sum(_total_orc(o) * (1 - _fracao_paga_orc(o)) for o in val), 2),
        },
        "observacao": "‘Orçamentos em aberto’ (aguardando aprovação) = aguardando_aprovacao. "
                      "‘Valores em aberto’ (falta receber) = com_valores_em_aberto.",
    }


# ============================================================
# VALORES E TAXAS POR TIPO DE PROCESSO (tabela copiada do sistema)
# ============================================================
# valor_cobrado = preço do serviço ao cliente ; taxa_gru = taxa oficial (GRU) paga ao governo.
_VALORES_PROCESSO_BASE = {
    "Aquisição de Arma SIGMA": 940.00, "Aquisição de Arma PF": 1117.00,
    "Atualização de Documento de Identificação": 121.00, "Concessão/Renovação de CR": 1843.00,
    "Guia de Tráfego": 176.00, "Alteração de Endereço": 450.00,
    "Mudança de endereço SINARM PF": 176.00, "Inclusão de Atividade": 567.00,
    "Exclusão de Atividade": 567.00, "Mudança de Acervo": 644.00,
    "Renovação de CRAF": 588.50, "Segunda via de CRAF": 412.50,
    "Transferência de Arma SIGMA x SINARM": 1117.00, "Transferência de Arma SINARM x SINARM": 1117.00,
    "Transferência de Arma SIGMA x SIGMA": 1117.00, "Transferência de Arma SINARM x SIGMA": 1117.00,
    "Cancelamento de CR": 150.00, "Comunicado de Furto/Extravio": 1621.00,
    "Defesa de Notificação": 1621.00, "Correção de dados de arma": 250.00,
    "Porte de Arma PF": 2500.00, "CTF Avulso": 30.00, "SIMAF Avulso": 150.00,
    "Renovação de CRAF Sinarm": 588.50, "SIMAF Adicional": 75.00,
}
_TAXAS_PROCESSO_BASE = {
    "Aquisição de Arma SIGMA": 113, "Aquisição de Arma PF": 0, "Apostilamento de arma PF": 88,
    "Atualização de Documento de Identificação": 50, "Concessão/Renovação de CR": 100,
    "Guia de Tráfego": 20, "Alteração de Endereço": 50, "Mudança de endereço SINARM PF": 0,
    "Inclusão de Atividade": 50, "Exclusão de Atividade": 50, "Mudança de Acervo": 88,
    "Renovação de CRAF": 88, "Segunda via de CRAF": 88,
    "Transferência de Arma SIGMA x SINARM": 88, "Transferência de Arma SINARM x SINARM": 88,
    "Transferência de Arma SIGMA x SIGMA": 88, "Transferência de Arma SINARM x SIGMA": 88,
    "Cancelamento de CR": 50, "Comunicado de Furto/Extravio": 0, "Defesa de Notificação": 0,
    "Correção de dados de arma": 0, "Porte de Arma PF": 0, "CTF Avulso": 0, "SIMAF Avulso": 0,
    "Registrar arma de fogo": 88, "Renovação de CRAF Sinarm": 88, "SIMAF Adicional": 0,
}


_TIPOS_TRANSFERENCIA = ["Transferência de Arma SIGMA x SINARM", "Transferência de Arma SINARM x SINARM",
                        "Transferência de Arma SIGMA x SIGMA", "Transferência de Arma SINARM x SIGMA"]
# Do 2º em diante, metade do valor (TIPOS_ADICIONAL_METADE do app.js)
_TIPOS_ADICIONAL_METADE = set(_TIPOS_TRANSFERENCIA) | {
    "Mudança de Acervo", "Alteração de Endereço", "Aquisição de Arma SIGMA",
    "Segunda via de CRAF", "Correção de dados de arma"}
_CRAF_RENOV_BASE, _CRAF_RENOV_ADICIONAL = 450.0, 300.0


def _tipos_personalizados():
    """Tipos criados pela página de Configurações: [{nome, valor, taxa}]."""
    cfg = _get_arquivo("tipos_processo_config")
    lista = cfg.get("adicionados") if isinstance(cfg, dict) else None
    return [t for t in (lista or []) if isinstance(t, dict) and str(t.get("nome") or "").strip()]


def _subtotal_item(tipo, qtd, valor):
    """Valor de N unidades de um tipo, com as regras de unidade adicional do orçamento."""
    qtd = max(1, qtd)
    if tipo == "Renovação de CRAF":
        return _CRAF_RENOV_BASE + _CRAF_RENOV_ADICIONAL * (qtd - 1)
    if tipo in _TIPOS_ADICIONAL_METADE:
        return round(valor + round(valor / 2, 2) * (qtd - 1), 2)
    return round(valor * qtd, 2)


def _regra_adicional(tipo):
    if tipo == "Renovação de CRAF":
        return "1ª R$ 450,00 e R$ 300,00 por adicional"
    if tipo in _TIPOS_ADICIONAL_METADE:
        return "1º valor inteiro, do 2º em diante metade"
    return None


def _valores():
    base = dict(_VALORES_PROCESSO_BASE)
    for t in _tipos_personalizados():
        base[str(t["nome"]).strip()] = _num(t.get("valor"))
    ov = _get_arquivo("valores_padrao")
    if isinstance(ov, dict):
        for k, v in ov.items():
            base[k] = _num(v)
    return base


def _taxas():
    base = dict(_TAXAS_PROCESSO_BASE)
    for t in _tipos_personalizados():
        base[str(t["nome"]).strip()] = _num(t.get("taxa"))
    ov = _get_arquivo("taxas_padrao")
    if isinstance(ov, dict):
        for k, v in ov.items():
            base[k] = _num(v)
    return base


def _taxa_tipo(tipo):
    return _num(_taxas().get(tipo, 0))


def _qtd_itens_processo(p):
    """Renovação de CRAF e Guia de Tráfego agrupadas valem 1 por arma (qtdItensProcesso)."""
    if p.get("TipoProcesso") not in ("Renovação de CRAF", "Renovação de CRAF Sinarm", "Guia de Tráfego"):
        return 1
    d = _dados_esp(p)
    ids = d.get("armaIds")
    lista = ids if isinstance(ids, list) and ids else [d.get("armaId")]
    return max(1, len([v for v in lista if str(v or "").split("|")[0]]))


def _taxa_processo(p):
    """Taxa usada no cálculo dos extras (taxaDoProcesso)."""
    return _taxa_tipo(p.get("TipoProcesso")) * _qtd_itens_processo(p)


def _taxa_gru(p):
    """Valor REAL da GRU (taxaGRUProcesso): transferência R$ 88 e guia R$ 20."""
    t = p.get("TipoProcesso")
    if t == "Guia de Tráfego":
        return 20.0 * _qtd_itens_processo(p)
    if t in _TIPOS_TRANSFERENCIA:
        return 88.0
    return _taxa_processo(p)


def tabela_de_valores(tipo=None):
    """Tabela de VALORES (preço cobrado do cliente) e TAXAS (GRU) por tipo de processo.
    tipo: opcional, filtra por um tipo (ex.: 'Renovação de CR')."""
    valores = _valores()
    taxas = _taxas()
    tipos = sorted(set(list(valores.keys()) + list(taxas.keys())))
    if tipo:
        alvo = _norm_palavras(tipo)
        tipos = [t for t in tipos if alvo.issubset(_norm_palavras(t)) or str(tipo).lower() in t.lower()]
    linhas = []
    for t in tipos:
        l = {"tipo": t, "valor_cobrado": round(_subtotal_item(t, 1, _num(valores.get(t))), 2),
             "taxa_gru": round(_num(taxas.get(t)), 2)}
        if _regra_adicional(t):
            l["mais_de_um"] = _regra_adicional(t)
        linhas.append(l)
    return {"titulo": "Valores e taxas (GRU) por tipo de processo",
            "total_tipos": len(linhas), "tabela": linhas,
            "observacao": "valor_cobrado = preço do serviço ao cliente; taxa_gru = taxa oficial paga ao governo."}


def _tok_tipo(s):
    """Tokens de um tipo de processo (sem acento, minúsculo, sem preposição, sem 's' final)."""
    out = set()
    for w in re.findall(r"[a-z0-9]+", _sem_acento(s).lower()):
        if w in _PREP:
            continue
        out.add(w.rstrip("s"))
    return out


def _resolver_tipo(nome, valores):
    """Acha o tipo de processo da tabela mais parecido com o texto 'nome' (ex.: 'alteracao
    de endereco' -> 'Alteração de Endereço'). Retorna o nome exato do tipo, ou None."""
    alvo = _tok_tipo(nome)
    if not alvo:
        return None
    # 1) um lado contém o outro (ex.: {guia,trafego} dentro de {guia,trafego})
    cont = [t for t in valores if alvo.issubset(_tok_tipo(t)) or _tok_tipo(t).issubset(alvo)]
    if cont:
        return min(cont, key=lambda t: len(_tok_tipo(t)))  # o mais "enxuto" (mais próximo)
    # 2) por semelhança de texto
    melhor, r_melhor = None, 0.0
    base = _sem_acento(nome).lower()
    for t in valores:
        r = difflib.SequenceMatcher(None, base, _sem_acento(t).lower()).ratio()
        if r > r_melhor:
            melhor, r_melhor = t, r
    return melhor if r_melhor >= 0.6 else None


def simular_orcamento(itens):
    """Simula o VALOR de um orçamento somando o preço de vários tipos de processo.
    itens: lista de textos 'quantidade + tipo', ex.: ['1 Guia de Tráfego', '1 Alteração de Endereço'].
    NÃO é a busca de um cliente — é uma simulação de valores pela tabela padrão."""
    valores = _valores()
    taxas = _taxas()
    if isinstance(itens, (str, dict)):
        itens = [itens]
    if not isinstance(itens, list) or not itens:
        return {"erro": "Diga os tipos de processo. Ex.: 1 Guia de Tráfego e 1 Alteração de Endereço."}
    linhas = []
    total = 0.0
    total_taxas = 0.0
    nao_reconhecidos = []
    for it in itens:
        if isinstance(it, str):
            m = re.match(r"\s*(\d+)\s*(?:x|un|unidades?)?\s*[-:]?\s*(.+)", it, re.IGNORECASE)
            it = {"tipo": m.group(2), "qtd": int(m.group(1))} if m else {"tipo": it}
        nome = (it.get("tipo") or it.get("nome") or "").strip()
        try:
            qtd = int(it.get("qtd") or it.get("quantidade") or 1)
        except Exception:
            qtd = 1
        qtd = max(1, qtd)
        tipo = _resolver_tipo(nome, valores)
        if not tipo:
            nao_reconhecidos.append(nome)
            continue
        v = _num(valores.get(tipo))
        tx = _num(taxas.get(tipo))
        sub = _subtotal_item(tipo, qtd, v)
        total += sub
        total_taxas += tx * qtd
        linha = {"tipo": tipo, "qtd": qtd, "subtotal": round(sub, 2)}
        if _regra_adicional(tipo):
            linha["regra"] = _regra_adicional(tipo)
        else:
            linha["valor_unitario"] = round(v, 2)
        linhas.append(linha)
    out = {
        "titulo": "Simulação de orçamento (soma dos valores dos processos)",
        "itens": linhas,
        "valor_total": round(total, 2),
        "taxas_gru_total": round(total_taxas, 2),
        "observacao": "Valor estimado pela tabela padrão. Descontos, crédito em haver ou "
                      "condições especiais podem mudar o total final.",
    }
    if nao_reconhecidos:
        out["nao_reconhecidos"] = nao_reconhecidos
    return out


# ============================================================
# PAGAMENTOS DE GRU PENDENTES (taxa oficial do processo)
# ============================================================
_STATUS_FECHADOS = {"Deferido", "Indeferido", "Desistência Cliente"}
_STATUS_OCULTA_GRU = {"Parado", "Processo Futuro", "Aguardando Documentos", "A Protocolar",
                      "Aguardando Assinatura", "Desistência Cliente"}
_TIPOS_SEM_GRU = {"SIMAF Adicional", "Defesa de Notificação", "Mudança de endereço SINARM PF", "Porte de Arma PF",
                  "Correção de dados de arma", "Comunicado de Furto/Extravio", "Aquisição de Arma PF"}


def _processo_sem_gru(p):
    tipo = p.get("TipoProcesso")
    return (not tipo) or (tipo in _TIPOS_SEM_GRU) or (_taxa_tipo(tipo) == 0)


def _processo_tem_protocolo(p):
    if str(p.get("NumeroProtocolo") or "").strip():
        return True
    try:
        hist = json.loads(p.get("HistoricoStatus") or "[]")
    except Exception:
        hist = []
    hist = hist if isinstance(hist, list) else []
    textos = [str((h or {}).get("status") or "") for h in hist]
    ini = 0  # V6.28: só vale o que veio depois do último "Protocolo excluído"
    for i, t in enumerate(textos):
        if re.match(r"protocolo excluído", t, re.I):
            ini = i + 1
    return any(re.search(r"protocolo no sistema", t, re.I) for t in textos[ini:])


def _gru_pendente(p):
    """Mesma regra da página 'Pagamentos de GRU' do sistema."""
    if p.get("GruPaga"):
        return False
    if p.get("Status") in _STATUS_FECHADOS:
        return False
    if _processo_sem_gru(p):
        return False
    if (p.get("Status") in _STATUS_OCULTA_GRU) and not _processo_tem_protocolo(p):
        return False
    return True


DIAS_VENCIMENTO_GRU = 30


def _vencimento_gru(p):
    """(data ISO, dias que faltam) ou (None, None). Regra do sistema: data do protocolo + 30 dias."""
    try:
        ini = datetime.date.fromisoformat(_iso_dia(p.get("DataProtocoloSistema")))
    except ValueError:
        return None, None
    v = ini + datetime.timedelta(days=DIAS_VENCIMENTO_GRU)
    return v.isoformat(), (v - datetime.date.today()).days


def _iso_dia(v):
    """'2026-12-05T00:00:00Z' ou '05/12/2026' -> '2026-12-05'."""
    s = str(v or "").strip()
    m = re.match(r"(\d{2})/(\d{2})/(\d{4})", s)
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else s[:10]


def vencimentos_gru():
    """GRUs pendentes na ordem em que vencem. Usada pela resposta sem Claude (aria/gru.js)."""
    com, sem = [], []
    for p in _get("processos"):
        if not _gru_pendente(p):
            continue
        vence, dias = _vencimento_gru(p)
        x = {"cliente": p.get("ClienteNome") or "—", "tipo": p.get("TipoProcesso"), "taxa": round(_taxa_gru(p), 2),
             "protocolo": str(p.get("NumeroProtocolo") or "").strip() or None, "vence": vence, "dias": dias}
        (com if vence else sem).append(x)
    com.sort(key=lambda x: (x["vence"], x["cliente"].lower()))
    sem.sort(key=lambda x: x["cliente"].lower())
    return {"gru": com, "sem_data": sem}


def relatorio_gru_pendentes(cliente=None):
    """Pagamentos de GRU pendentes (taxa oficial do processo, separada do pagamento do cliente).
    Devolve a quantidade de processos, o valor total das taxas e a lista por cliente.
    cliente: opcional — filtra por um cliente (nome, CPF ou id)."""
    processos = _get("processos")
    pend = [p for p in processos if _gru_pendente(p)]
    filtro_nome = None
    if cliente:
        c, err = _resolver_ou_erro(cliente)
        if err:
            return err
        filtro_nome = c.get("Title")
        cid = str(c.get("id"))
        pend = [p for p in pend if str(p.get("ClienteId")) == cid]

    por_cliente = {}
    total = 0.0
    for p in pend:
        tx = _taxa_gru(p)
        total += tx
        nome = p.get("ClienteNome") or "—"
        g = por_cliente.setdefault(nome, {"cliente": nome, "quantidade": 0, "valor_taxas": 0.0, "processos": []})
        g["quantidade"] += 1
        g["valor_taxas"] = round(g["valor_taxas"] + tx, 2)
        g["processos"].append({
            "tipo": p.get("TipoProcesso"), "taxa": round(tx, 2),
            "protocolo": p.get("NumeroProtocolo"), "responsavel": p.get("Responsavel"),
            "status": p.get("Status"), "vence": _vencimento_gru(p)[0],
        })
    lista = sorted(por_cliente.values(), key=lambda x: (x["cliente"] or "").lower())
    out = {
        "titulo": "Pagamentos de GRU pendentes",
        "total_processos_com_gru_pendente": len(pend),
        "valor_total_das_taxas": round(total, 2),
        "por_cliente": lista,
        "observacao": "GRU é a taxa oficial do processo (paga ao governo), separada do pagamento do cliente. Vence 30 dias depois do protocolo; sem 'vence' = falta a data do protocolo.",
    }
    if filtro_nome:
        out["filtrado_por_cliente"] = filtro_nome
    return out


# ============================================================
# REGISTRO DE MOVIMENTAÇÕES (o que a equipe fez no sistema) e ACESSOS DO PORTAL
# ============================================================
def relatorio_movimentacoes(usuario=None, dias=None, limite=40):
    """Registro de movimentações do sistema: quem (usuário) fez o quê e quando.
    Inclui 'Login' (quem entrou, data e hora) e ações (Novo/Editar Cliente, Arma, Processo, etc.).
    usuario: filtra por um operador (Andrieli, Priscila, Geison, Janaína, Julia...). dias: só os últimos X dias."""
    lista = _get_arquivo("movimentacoes")
    if not isinstance(lista, list):
        lista = []
    reg = list(reversed(lista))  # mais recentes primeiro
    if usuario:
        alvo = _sem_acento(usuario).lower().strip()
        reg = [m for m in reg if alvo in _sem_acento(m.get("usuario")).lower()]
    if dias:
        try:
            limite_data = (datetime.date.today() - datetime.timedelta(days=int(dias))).isoformat()
            reg = [m for m in reg if _d(m.get("timestamp")) >= limite_data]
        except Exception:
            pass
    try:
        limite = max(1, min(int(limite), 200))
    except Exception:
        limite = 40
    out = [{"data": m.get("data"), "hora": m.get("hora"), "usuario": m.get("usuario"),
            "acao": m.get("acao"), "detalhes": m.get("detalhes")} for m in reg[:limite]]
    return {"titulo": "Registro de Movimentações (quem fez o quê no sistema)",
            "total_no_periodo": len(reg), "mostrando": len(out), "movimentacoes": out}


def relatorio_acessos_portal(cliente=None, tipo=None, limite=40):
    """Registro de acessos do Portal do Cliente: quem entrou (login) e quem baixou documento
    (download), com arquivo, CPF, data e hora.
    cliente: filtra por nome/CPF. tipo: 'download' (baixou arquivo) ou 'login' (entrou)."""
    lista = _get_arquivo("acessos_portal")
    if not isinstance(lista, list):
        lista = []
    reg = list(reversed(lista))  # mais recentes primeiro
    if cliente:
        alvo = _sem_acento(cliente).lower().strip()
        dig = _digits(cliente)
        reg = [a for a in reg
               if alvo in _sem_acento(a.get("nome")).lower() or (dig and dig in _digits(a.get("cpf")))]
    if tipo:
        t = str(tipo).lower()
        if "down" in t or "baix" in t or "arquiv" in t or "docum" in t:
            reg = [a for a in reg if a.get("tipo") == "download"]
        elif "log" in t or "entr" in t or "acess" in t:
            reg = [a for a in reg if a.get("tipo") != "download"]
    try:
        limite = max(1, min(int(limite), 200))
    except Exception:
        limite = 40
    out = [{"cliente": a.get("nome"),
            "tipo": "download" if a.get("tipo") == "download" else "login",
            "arquivo": a.get("arquivo") if a.get("tipo") == "download" else None,
            "cpf": a.get("cpf"), "data": a.get("data"), "hora": a.get("hora")} for a in reg[:limite]]
    n_down = sum(1 for a in out if a["tipo"] == "download")
    return {"titulo": "Registro de Acessos do Portal do Cliente",
            "total_no_periodo": len(reg), "mostrando": len(out),
            "downloads_mostrados": n_down, "logins_mostrados": len(out) - n_down,
            "acessos": out}


# ============================================================
# PAGAMENTOS DE EXTRAS (comissão por processo deferido) — regras copiadas do sistema
# ============================================================
_EXTRAS_USERS = ["Andrieli", "Priscila", "Geison", "Janaína", "Julia"]
# Julia usa a tabela de extras da Janaína enquanto não houver valores próprios salvos (igual ao sistema)
_EXTRAS_HERDA_DE = {"Julia": "Janaína"}
_EXTRA_CORTE_SEM_5 = "2026-08-01"   # a partir daqui, o desconto de 5% à vista não reduz a comissão
_EXTRA_CORTE_NOVO = "2026-09-01"    # a partir daqui, fórmula nova: (valor c/ desconto − taxa cheia) × %


def _dados_esp(p):
    try:
        return json.loads(p.get("DadosEspecificosJSON") or "{}") or {}
    except Exception:
        return {}


def _data_deferido(p):
    """Data (AAAA-MM-DD) em que o processo foi deferido (do histórico, ou DataDeferimento)."""
    try:
        hist = json.loads(p.get("HistoricoStatus") or "[]")
    except Exception:
        hist = []
    if isinstance(hist, list):
        for h in reversed(hist):
            if (h or {}).get("status") == "Deferido" and h.get("data"):
                partes = str(h.get("data")).split("/")
                if len(partes) == 3:
                    return f"{partes[2]}-{partes[1].zfill(2)}-{partes[0].zfill(2)}"
    return _d(p.get("DataDeferimento")) or None


def _total_orc_sem_credito(orc):
    return _num((orc or {}).get("total")) + _num((orc or {}).get("creditoHaver"))


def _item_sub(i):
    if i.get("subtotal") is not None:
        return _num(i.get("subtotal"))
    return _num(i.get("qtd")) * _num(i.get("valor"))


def _valor_cheio_extra(p, orcs, dems):
    bruto = _num(p.get("ValorProcesso"))
    if not p.get("demandaId"):
        return bruto
    orc = _orc_do_processo(p, orcs, dems)
    if not orc:
        return bruto
    item = next((i for i in (orc.get("itens") or []) if i.get("tipo") == p.get("TipoProcesso")), None)
    return _num(item.get("valor")) if item else bruto


def _valor_proc_para_extra(p, orcs, dems):
    bruto = _num(p.get("ValorProcesso"))
    if not p.get("demandaId"):
        return bruto
    orc = _orc_do_processo(p, orcs, dems)
    if not orc:
        return bruto
    itens = orc.get("itens") or []
    gross = sum(_item_sub(i) for i in itens)
    total_manual = _total_orc_sem_credito(orc)
    pg = orc.get("pagamento") or {}
    fator5 = 0.95 if (pg.get("modalidade") == "avista" and pg.get("desconto5")) else 1.0
    item = next((i for i in itens if i.get("tipo") == p.get("TipoProcesso")), None)
    if item and gross > 0:
        return _num(item.get("valor")) * ((total_manual * fator5) / gross)
    return bruto * fator5


def _ratio_extra(p, orcs, dems, incluir5=True):
    orc = _orc_do_processo(p, orcs, dems) if p.get("demandaId") else None
    if not orc:
        return 1.0
    itens = orc.get("itens") or []
    gross = sum(_item_sub(i) for i in itens)
    total_manual = _total_orc_sem_credito(orc)
    pg = orc.get("pagamento") or {}
    fator5 = 0.95 if (incluir5 and pg.get("modalidade") == "avista" and pg.get("desconto5")) else 1.0
    item = next((i for i in itens if i.get("tipo") == p.get("TipoProcesso")), None)
    if item and gross > 0:
        return (total_manual * fator5) / gross
    return fator5


def _pct_extra_do_cfg(cfg, usuario):
    """Igual ao _pctExtraDoCfg do app.js: None = sem configuração."""
    if not cfg:
        return None
    pcts = cfg.get("pcts") or {}
    users = cfg.get("users") or {}
    if pcts.get(usuario) is None and usuario not in users and usuario in _EXTRAS_HERDA_DE:
        return _pct_extra_do_cfg(cfg, _EXTRAS_HERDA_DE[usuario])
    if pcts.get(usuario) is not None:
        return _num(pcts.get(usuario))
    if cfg.get("pct") is not None:
        return 0.0 if users.get(usuario) is False else _num(cfg.get("pct"))
    return None


def _fracao_extra(tipo, usuario, config):
    if usuario == "Matheus":
        return 0.10
    pct = _pct_extra_do_cfg((config or {}).get(tipo), usuario)
    return 0.10 if pct is None else pct / 100.0


def _extra_processo(p, orcs, dems, responsavel, config, ajustes):
    aj = (ajustes or {}).get(f"{p.get('id')}|{responsavel}")
    if aj and aj.get("extra") is not None:
        try:
            return float(aj.get("extra"))
        except Exception:
            pass
    taxa = _taxa_processo(p)
    frac = _fracao_extra(p.get("TipoProcesso"), responsavel, config)
    if _data_deferido(p) and _data_deferido(p) >= _EXTRA_CORTE_NOVO:
        # Set/2026+: (valor do processo com desconto − taxa cheia) × %
        return max(0.0, _valor_proc_para_extra(p, orcs, dems) - taxa) * frac
    # Até Ago/2026: desconto proporcional sobre (valor cheio − taxa)
    iso = _data_deferido(p)
    mantem5 = bool(iso and iso < _EXTRA_CORTE_SEM_5)
    cheio = _valor_cheio_extra(p, orcs, dems)
    ratio = _ratio_extra(p, orcs, dems, mantem5)
    return max(0.0, cheio - taxa) * ratio * frac


def _mes_efetivo_via_guias(p, processos):
    datas = sorted(d for d in (_data_deferido(g) for g in processos
                   if g.get("Status") == "Deferido"
                   and str(_dados_esp(g).get("extraSourceId") or "") == str(p.get("id"))) if d)
    return datas[-1][:7] if len(datas) >= 2 else None


def _extra_no_mes(p, processos, mes):
    d = _dados_esp(p)
    if d.get("geradoAutomatico"):
        return False
    if d.get("extraViaGuias"):
        return _mes_efetivo_via_guias(p, processos) == mes
    iso = _data_deferido(p)
    return bool(iso and iso.startswith(mes))


def _norm_mes(m):
    m = str(m or "").strip()
    mm = re.match(r"(\d{4})-(\d{1,2})", m)
    if mm:
        return f"{mm.group(1)}-{mm.group(2).zfill(2)}"
    mm = re.match(r"(\d{1,2})[/-](\d{4})", m)  # 09/2026
    if mm:
        return f"{mm.group(2)}-{mm.group(1).zfill(2)}"
    return m


def relatorio_extras(mes=None, operador=None):
    """Pagamentos de EXTRAS (comissões) por operador e por mês, com o somatório total.
    mes: 'AAAA-MM' (ex.: '2026-09'). Se vazio, usa o mês mais recente com dados.
    operador: opcional (Andrieli, Priscila, Geison, Janaína, Julia ou Matheus)."""
    config = _get_arquivo("config_extras")
    ajustes = _get_arquivo("extras_ajustes")
    avulsos = _get_arquivo("extras_avulsos")
    pagos = _get_arquivo("extras_pagos_mes")
    config = config if isinstance(config, dict) else {}
    ajustes = ajustes if isinstance(ajustes, dict) else {}
    avulsos = avulsos if isinstance(avulsos, list) else []
    pagos = pagos if isinstance(pagos, list) else []
    processos = _get("processos")
    orcs = _get("orcamentos")
    dems = _get("demandas")

    meses = set()
    for p in processos:
        iso = _data_deferido(p)
        if iso:
            meses.add(iso[:7])
    for a in avulsos:
        if a.get("data"):
            meses.add(str(a.get("data"))[:7])
    meses_ord = sorted(meses, reverse=True)
    mes = _norm_mes(mes) if mes else (meses_ord[0] if meses_ord else datetime.date.today().strftime("%Y-%m"))

    ops = _EXTRAS_USERS + ["Matheus"]
    if operador:
        # Aceita um ou vários operadores: 'Priscila e Andrieli', 'priscila, andrieli'...
        alvos = [_sem_acento(x).lower().strip()
                 for x in re.split(r"\s*(?:,|\be\b|\+|/)\s*", str(operador)) if x.strip()]
        ops = [o for o in ops if any(a in _sem_acento(o).lower() for a in alvos)]
        if not ops:
            return {"erro": f"'{operador}' não está na lista de quem recebe extras "
                            "(Andrieli, Priscila, Geison, Janaína, Julia, Matheus)."}

    painel = []
    soma_geral = 0.0
    for op in ops:
        defs = [p for p in processos if p.get("Responsavel") == op and _extra_no_mes(p, processos, mes)]
        avs = [a for a in avulsos if a.get("responsavel") == op and str(a.get("data") or "").startswith(mes)]
        linhas = [{"cliente": p.get("ClienteNome"), "tipo": p.get("TipoProcesso"),
                   "extra": round(_extra_processo(p, orcs, dems, op, config, ajustes), 2)} for p in defs]
        tot_proc = sum(l["extra"] for l in linhas)
        tot_av = sum(_num(a.get("valor")) for a in avs)
        total = round(tot_proc + tot_av, 2)
        soma_geral += total
        pg = next((x for x in pagos if x.get("responsavel") == op and x.get("mes") == mes), None)
        painel.append({
            "operador": op, "total_extra": total, "qtd_processos": len(defs),
            "extras_avulsos": round(tot_av, 2),
            "pago": bool(pg), "pago_em": (pg.get("dataPagamento") if pg else None),
            "processos": linhas,
        })
    return {
        "titulo": "Pagamentos de Extras (comissões)",
        "mes": mes,
        "meses_disponiveis": meses_ord[:12],
        "operadores_incluidos": ops,
        "soma_total": round(soma_geral, 2),
        "por_operador": painel,
        "observacao": "Extra = comissão do operador por processo deferido no mês. "
                      "soma_total já é a soma dos operadores listados (calculada em Python, não some à mão).",
    }


# ============================================================
# CONSULTA GERAL DE CLIENTES POR FILTROS (cidade, aniversário, categoria, UF, CR...)
# ============================================================
_MESES_PT = {1: "janeiro", 2: "fevereiro", 3: "março", 4: "abril", 5: "maio", 6: "junho",
             7: "julho", 8: "agosto", 9: "setembro", 10: "outubro", 11: "novembro", 12: "dezembro"}


def _mes_para_num(m):
    """Converte '11', 11, 'novembro' ou 'nov' em 11. Devolve None se não reconhecer."""
    if m in (None, ""):
        return None
    s = _sem_acento(str(m)).strip().lower()
    if s.isdigit():
        n = int(s)
        return n if 1 <= n <= 12 else None
    for n, nome in _MESES_PT.items():
        na = _sem_acento(nome)
        if s == na or (len(s) >= 3 and na.startswith(s)):
            return n
    return None


def _contem(campo, alvo):
    """True se 'alvo' aparece em 'campo' (ignorando acentos e maiúsculas)."""
    return _sem_acento(alvo).lower().strip() in _sem_acento(campo).lower()


def consultar_clientes(cidade=None, uf=None, mes_aniversario=None, categoria=None,
                       nivel_atirador=None, naturalidade=None, profissao=None,
                       estado_civil=None, sexo=None, bairro=None, cr_vence_em_dias=None,
                       clube=None, nome=None, cpf=None, incluir_inativos=False):
    """Filtra e CONTA clientes por vários critérios (todos opcionais): cidade, uf, mês de
    aniversário (mes_aniversario = número ou nome do mês), categoria (Caçador/Atirador/
    Colecionador), nível de atirador, naturalidade, profissão, estado civil, sexo, bairro,
    CR vencendo em X dias (cr_vence_em_dias), nome ou cpf. Devolve a quantidade e a lista."""
    clientes = _get("clientes")
    mnum = _mes_para_num(mes_aniversario)
    hoje = datetime.date.today()
    achados = []
    for c in clientes:
        if (not incluir_inativos) and c.get("Inativo") == "sim":
            continue
        if nome and not _contem(c.get("Title"), nome):
            continue
        if cpf and _digits(cpf) not in _digits(c.get("CPF")):
            continue
        if cidade and not _contem(f"{c.get('Cidade1') or ''} {c.get('Cidade2') or ''}", cidade):
            continue
        if uf and _sem_acento(uf).lower().strip() not in _sem_acento(
                f"{c.get('UF1Endereco') or ''} {c.get('UF2Endereco') or ''}").lower():
            continue
        if bairro and not _contem(f"{c.get('Bairro1') or ''} {c.get('Bairro2') or ''}", bairro):
            continue
        if categoria and not _contem(c.get("Categoria"), categoria):
            continue
        if clube and not _contem(c.get("ClubeNome"), clube):
            continue
        if nivel_atirador and _sem_acento(str(nivel_atirador)).lower().strip() != \
                _sem_acento(str(c.get("NivelAtirador") or "")).lower():
            continue
        if naturalidade and not _contem(c.get("Naturalidade"), naturalidade):
            continue
        if profissao and not _contem(c.get("Profissao"), profissao):
            continue
        if estado_civil and not _contem(c.get("EstadoCivil"), estado_civil):
            continue
        if sexo and _sem_acento(sexo).lower().strip()[:1] != \
                _sem_acento(str(c.get("Sexo") or "")).lower()[:1]:
            continue
        if mnum:
            iso = _d(c.get("DataNascimento"))
            if not (iso and len(iso) >= 7 and iso[5:7].isdigit() and int(iso[5:7]) == mnum):
                continue
        if cr_vence_em_dias not in (None, ""):
            try:
                limite = (hoje + datetime.timedelta(days=int(cr_vence_em_dias))).isoformat()
                venc = _d(c.get("DataValidadeCR"))
                if not (venc and hoje.isoformat() <= venc <= limite):
                    continue
            except Exception:
                pass
        achados.append(c)

    def info(c):
        iso = _d(c.get("DataNascimento"))
        aniv = f"{iso[8:10]}/{iso[5:7]}" if iso and len(iso) >= 10 else None
        return {"nome": c.get("Title"), "cidade": c.get("Cidade1"), "uf": c.get("UF1Endereco"),
                "aniversario": aniv, "categoria": c.get("Categoria"),
                "validade_cr": _d(c.get("DataValidadeCR")) or None}

    lista = [info(c) for c in sorted(achados, key=lambda x: (x.get("Title") or "").lower())]
    filtros = {k: v for k, v in {
        "cidade": cidade, "uf": uf, "mes_aniversario": (_MESES_PT.get(mnum) if mnum else None),
        "categoria": categoria, "nivel_atirador": nivel_atirador, "naturalidade": naturalidade,
        "profissao": profissao, "estado_civil": estado_civil, "sexo": sexo, "bairro": bairro,
        "cr_vence_em_dias": cr_vence_em_dias, "clube": clube, "nome": nome, "cpf": cpf,
    }.items() if v not in (None, "")}
    return {
        "titulo": "Consulta de clientes por filtros",
        "filtros_aplicados": filtros or "nenhum (todos os clientes ativos)",
        "quantidade": len(achados),
        "mostrando": min(len(lista), 40),
        "clientes": lista[:40],
        "observacao": "A quantidade é exata; a lista mostra até 40 para a resposta não ficar longa.",
    }


# ============================================================
# CONSULTA GERAL DE PROCESSOS (status, tipo, responsável, prazo, mês...)
# ============================================================
_STATUS_PROCESSO = [
    "Parado", "Processo Futuro", "Aguardando Documentos", "Aguardando Pagamento Cliente",
    "Aguardando Pagamento GRU", "A Protocolar", "Pronto para Análise", "Em análise",
    "Em Análise (Email)", "Aguardando Assinatura", "Aguardando Protocolo (email)", "Restituído",
    "Em Deferimento", "Deferido", "Indeferido", "Desistência Cliente",
]


def consultar_processos(status=None, tipo=None, responsavel=None, cliente=None,
                        prazo_em_dias=None, vencidos=False, com_protocolo=None, mes=None):
    """Filtra e CONTA processos por critérios (todos opcionais, pode combinar): status
    (ex.: 'Em análise', 'Parado', 'Deferido'), tipo de processo, responsável (operador),
    cliente (nome/CPF/id), prazo_em_dias (prazo chega em até X dias), vencidos (prazo já passou),
    com_protocolo (True/False) e mes (AAAA-MM, pela data de abertura). Devolve quantidade,
    soma dos valores e a lista."""
    processos = _get("processos")
    cid = None
    if cliente:
        c, err = _resolver_ou_erro(cliente)
        if err:
            return err
        cid = str(c.get("id"))
    hoje = datetime.date.today().isoformat()
    limite_prazo = None
    if prazo_em_dias not in (None, ""):
        try:
            limite_prazo = (datetime.date.today() + datetime.timedelta(days=int(prazo_em_dias))).isoformat()
        except Exception:
            limite_prazo = None
    mesf = _norm_mes(mes) if mes else None
    achados = []
    for p in processos:
        if cid and str(p.get("ClienteId")) != cid:
            continue
        if status and _sem_acento(status).lower().strip() not in _sem_acento(p.get("Status")).lower():
            continue
        if tipo and _sem_acento(tipo).lower().strip() not in _sem_acento(p.get("TipoProcesso")).lower():
            continue
        if responsavel and _sem_acento(responsavel).lower().strip() not in _sem_acento(p.get("Responsavel")).lower():
            continue
        tem_prot = bool(str(p.get("NumeroProtocolo") or "").strip())
        if com_protocolo is not None and bool(com_protocolo) != tem_prot:
            continue
        prazo = _d(p.get("DataPrazo"))
        if vencidos:
            if not (prazo and prazo < hoje and p.get("Status") not in _STATUS_FECHADOS):
                continue
        if limite_prazo:
            if not (prazo and hoje <= prazo <= limite_prazo):
                continue
        if mesf:
            ab = _d(p.get("DataAbertura"))
            if not (ab and ab[:7] == mesf):
                continue
        achados.append(p)

    soma = sum(_num(p.get("ValorProcesso")) for p in achados)
    lista = [{"cliente": p.get("ClienteNome"), "tipo": p.get("TipoProcesso"),
              "status": p.get("Status"), "prazo": _d(p.get("DataPrazo")) or None,
              "protocolo": p.get("NumeroProtocolo"), "responsavel": p.get("Responsavel")}
             for p in sorted(achados, key=lambda x: (_d(x.get("DataPrazo")) or "9999"))]
    filtros = {k: v for k, v in {
        "status": status, "tipo": tipo, "responsavel": responsavel,
        "cliente": (lista and cliente) or cliente, "prazo_em_dias": prazo_em_dias,
        "vencidos": vencidos or None, "com_protocolo": com_protocolo, "mes": mesf,
    }.items() if v not in (None, "", False)}
    return {
        "titulo": "Consulta de processos por filtros",
        "filtros_aplicados": filtros or "nenhum (todos os processos)",
        "quantidade": len(achados),
        "soma_dos_valores": round(soma, 2),
        "mostrando": min(len(lista), 40),
        "processos": lista[:40],
        "observacao": "Quantidade exata; a lista mostra até 40. Para GRU pendente use relatorio_gru_pendentes.",
    }


# ============================================================
# CLUBES DE TIRO (a partir dos clientes — campo ClubeNome)
# ============================================================
def clubes_de_tiro(nome=None):
    """Lista os clubes de tiro usados pelos clientes, com quantos clientes cada um tem.
    nome: opcional, filtra por um clube."""
    contagem = {}
    for c in _get("clientes"):
        if c.get("Inativo") == "sim":
            continue
        clube = (c.get("ClubeNome") or "").strip()
        if not clube:
            continue
        if nome and not _contem(clube, nome):
            continue
        contagem[clube] = contagem.get(clube, 0) + 1
    lista = [{"clube": k, "clientes": v} for k, v in
             sorted(contagem.items(), key=lambda kv: (-kv[1], kv[0].lower()))]
    return {
        "titulo": "Clubes de tiro (pelos cadastros dos clientes)",
        "total_de_clubes": len(lista),
        "clubes": lista,
        "observacao": "Baseado no clube informado no cadastro de cada cliente ativo. "
                      "Para os clientes de um clube específico use consultar_clientes com clube='...'.",
    }


# ============================================================
# VALIDADES (o que vence) — junta CRAF/guias, CR, CTF e SIMAF
# ============================================================
def relatorio_validades(dias=30, tipo=None):
    """O que está vencendo dentro de X dias, juntando TODOS os tipos: CR, CRAF, Guia de Tráfego,
    CTF (IBAMA) e SIMAF. tipo: opcional ('cr', 'craf', 'guia', 'ctf' ou 'simaf')."""
    try:
        dias = int(dias)
    except Exception:
        dias = 30
    hoje = datetime.date.today().isoformat()
    limite = (datetime.date.today() + datetime.timedelta(days=dias)).isoformat()
    alvo = _sem_acento(tipo).lower().strip() if tipo else None

    def quer(nome_tipo):
        return (alvo is None) or (alvo in _sem_acento(nome_tipo).lower())

    itens = []

    def add(cliente, nome_tipo, venc, detalhe=None):
        if venc and hoje <= venc <= limite and quer(nome_tipo):
            itens.append({"cliente": cliente, "tipo": nome_tipo, "validade": venc, "detalhe": detalhe})

    # Documentos (CRAF, Guia de Tráfego, etc.) — ignora guia desconsiderada
    if alvo in (None, "craf", "guia") or (alvo and alvo not in ("cr", "ctf", "simaf")):
        for d in _get("documentos"):
            if d.get("TipoDocumento") == "Guia de Tráfego" and d.get("Desconsiderada") == "sim":
                continue
            add(d.get("ClienteNome"), d.get("TipoDocumento") or "Documento",
                _d(d.get("DataValidade")), d.get("ArmaVinculadaDesc"))

    # CR / CTF / SIMAF ficam no cadastro do cliente
    for c in _get("clientes"):
        if c.get("Inativo") == "sim":
            continue
        nome = c.get("Title")
        if quer("CR"):
            add(nome, "CR", _d(c.get("DataValidadeCR")), c.get("NumeroCR"))
        if quer("CTF") and c.get("NaoRenovarCTF") != "sim":
            add(nome, "CTF (IBAMA)", _d(c.get("DataValidadeCTF")))
        if quer("SIMAF"):
            try:
                simafs = json.loads(c.get("SIMAFs") or "[]")
            except Exception:
                simafs = []
            for s in (simafs if isinstance(simafs, list) else []):
                if s.get("Desconsiderada") == "sim":
                    continue
                add(nome, "SIMAF", _d(s.get("DataValidade")), s.get("NomePropriedade"))

    itens.sort(key=lambda x: x["validade"])
    return {
        "titulo": f"Validades que vencem nos próximos {dias} dias",
        "dias": dias, "tipo_filtrado": tipo,
        "quantidade": len(itens),
        "mostrando": min(len(itens), 60),
        "validades": itens[:60],
        "observacao": "Junta CR, CRAF, Guia de Tráfego, CTF e SIMAF. Guias desconsideradas e "
                      "SIMAF desconsiderado não entram. Só clientes ativos.",
    }


# ============================================================
# CONSULTA GERAL DE ORÇAMENTOS (status, pagamento, cliente, mês)
# ============================================================
def consultar_orcamentos(status=None, pagamento=None, cliente=None, mes=None):
    """Filtra e CONTA orçamentos. status: aprovação ('Pendente', 'Aprovado', 'Rejeitado').
    pagamento: situação de pagamento ('em aberto', 'pago', 'parcial', 'atraso').
    cliente: nome/CPF/id. mes: AAAA-MM (pela data). Devolve quantidade, soma e lista.
    Para os painéis 'Orçamentos em Aberto' e 'valores em aberto' use relatorio_orcamentos."""
    orcs = _get("orcamentos")
    cid = None
    if cliente:
        c, err = _resolver_ou_erro(cliente)
        if err:
            return err
        cid = str(c.get("id"))
    mesf = _norm_mes(mes) if mes else None
    mapa_pag = {"aberto": "aberto", "em aberto": "aberto", "pago": "pago",
                "parcial": "pago_parcial", "pago parcial": "pago_parcial",
                "atraso": "devedor", "em atraso": "devedor", "devedor": "devedor"}
    alvo_pag = mapa_pag.get(_sem_acento(pagamento).lower().strip()) if pagamento else None
    achados = []
    for o in orcs:
        if cid and str(o.get("clienteId")) != cid:
            continue
        if status and _sem_acento(status).lower().strip() not in _sem_acento(o.get("status") or "Pendente").lower():
            continue
        if alvo_pag and _status_pag_orc(o) != alvo_pag:
            continue
        if mesf and _d(o.get("data"))[:7] != mesf:
            continue
        achados.append(o)
    soma = sum(_total_orc(o) for o in achados)
    lista = [{"numero": o.get("numero"), "cliente": o.get("clienteNome"),
              "data": _d(o.get("data")), "total": round(_total_orc(o), 2),
              "aprovacao": o.get("status") or "Pendente",
              "pagamento": _STATUS_PAG_PT.get(_status_pag_orc(o), _status_pag_orc(o))}
             for o in sorted(achados, key=lambda x: (_d(x.get("data")) or ""), reverse=True)]
    filtros = {k: v for k, v in {"status": status, "pagamento": pagamento,
                                 "cliente": cliente, "mes": mesf}.items() if v not in (None, "")}
    return {
        "titulo": "Consulta de orçamentos por filtros",
        "filtros_aplicados": filtros or "nenhum (todos os orçamentos)",
        "quantidade": len(achados),
        "soma_dos_totais": round(soma, 2),
        "mostrando": min(len(lista), 40),
        "orcamentos": lista[:40],
    }
