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
def tipo_extra(tn, ini):
    tem = lambda *ps: all(re.search(p, tn) for p in ps)  # noqa: E731
    no_ini = lambda *ps: all(re.search(p, ini) for p in ps)  # noqa: E731
    if no_ini(r"\brequerimento d[eo]\b|numero do requerimento") and not no_ini(r"certidao|procuracao"):
        return "requerimento"
    if no_ini(r"\bprocuracao\b") or no_ini(r"\boutorgante"):
        return "procuracao"
    if no_ini(r"declaracao do titular do endereco|declaracao do proprietario do imovel"):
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
    if tem(r"energia eletrica|kwh|fornecimento de agua|corsan|unidade consumidora|conta de (?:luz|agua|telefone)") and not tem(r"certidao de|certifica"):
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
    if tem(r"carteira nacional de habilitacao|cat\.? ?hab|registro nacional de carteiras|senatran|denatran|assinador serpro|digital nacional de transito"):
        return "identidade"
    if tem(r"carteira de identidade|registro geral|cedula de identidade") and len(tn) < 3500 and not tem(r"conselho (?:regional|federal)|declar[ao]|requer"):
        return "identidade"
    if tem(r"\bgru\b|guia de recolhimento da uniao"):
        return "gru_paga" if tem(r"comprovante|pagamento (?:efetuado|realizado)|autenticacao|pago em|pix") else "gru"
    if tem(r"nota fiscal|danfe|nf-e|nfc-e") and tem(r"pistola|revolver|espingarda|carabina|fuzil|rifle|arma"):
        return "nota_fiscal"
    if tem(r"\brge\b|\bceee\b|copel|celesc|coprel|certaja|fatura.{0,40}(?:telefon|internet|servico)|\biptu\b"):
        return "residencia"
    if tem(r"contracheque|holerite|recibo de pagamento de salario|demonstrativo de pagamento|carteira de trabalho|cadastro nacional da pessoa juridica|microempreendedor|certificado da condicao|inscricao estadual|produtor rural|declaracao de (?:ocupacao|trabalho|vinculo)|ocupacao licita|beneficio.{0,80}inss|inss.{0,200}beneficio|extrato previdenciario|contrato social|quadro de socios|imposto de renda|rendimentos"):
        return "ocupacao"
    return None


# Tipos que o texto sozinho não garante: o Claude confere (custa centavos de centavo)
FRACOS = {"ocupacao", "identidade", "residencia", "gru", "gru_paga", "nota_fiscal", "antecedentes_pf", "titular_endereco"}
SO_TITULO = {"titular_endereco", "procuracao", "dsa", "anexo_c", "declaracao_residencia", "habitualidade", "termo_transferencia", "requerimento"}
DO_EXTRATOR = {"craf": "craf", "gt": "guia", "simaf": "simaf", "ctf": "ctf", "ap": "psicologica", "tt": "teste_tiro", "filiacao": "filiacao", "cr": "cr"}
# Rótulos que vêm antes da data de emissão em cada tipo
EMISSAO = r"(?:emitid[oa]|expedid[oa]|data d[aeo] emissao|data de expedicao|dt\.? ?emissao|emissao|certidao gerada|gerad[oa]|consulta realizada)[^\d\n]{0,45}"


def emissao(tipo, tn):
    """(data, certeza). Sem rótulo claro, a certeza é falsa e o Claude confere."""
    hoje = HOJE()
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
def assinaturas(caminho):
    from cryptography.hazmat.primitives.serialization import pkcs7
    from cryptography.x509.oid import NameOID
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
                nome, dia = "", None
                m = re.search(rb"(\d{4})(\d{2})(\d{2})", resolve1(o.get("M")) or b"") if isinstance(resolve1(o.get("M")), bytes) else None
                if m:
                    dia = f"{int(m[1])}-{int(m[2]):02d}-{int(m[3]):02d}"
                try:
                    bruto = resolve1(o["Contents"])
                    tam = 2 + (bruto[1] & 0x7F) + int.from_bytes(bruto[2:2 + (bruto[1] & 0x7F)], "big") if bruto[1] & 0x80 else 2 + bruto[1]
                    certs = pkcs7.load_der_pkcs7_certificates(bruto[:tam])
                    emissores = {c.issuer.rfc4514_string() for c in certs if c.issuer != c.subject}
                    folha = next((c for c in certs if c.subject.rfc4514_string() not in emissores), certs[0])
                    nome = folha.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value
                except Exception:
                    n = resolve1(o.get("Name"))
                    nome = n.decode("latin-1", "ignore") if isinstance(n, bytes) else ""
                cpf = re.search(r":(\d{11})$", nome)
                out.append({"nome": re.sub(r":\d+$", "", nome).strip(), "cpf": cpf[1] if cpf else "", "data": dia})
    return out


# ---------------------------------------------------------------------------
# Imagens e OCR
# ---------------------------------------------------------------------------
def tesseract(img, *extra):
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
            r = subprocess.run(cmd, capture_output=True, timeout=60)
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


def foto_lida(caminho):
    """(imagem desvirada, texto). Só tenta girar quando quase não leu nada."""
    im = abrir_foto(caminho)
    t = tesseract(im, "-l", "por")
    if palavras(t) < 15:
        melhor = (palavras(t), im, t)
        for g in (270, 90, 180):
            v = im.rotate(g, expand=True)
            tv = tesseract(v, "-l", "por")
            if palavras(tv) > melhor[0]:
                melhor = (palavras(tv), v, tv)
            if melhor[0] >= 25:
                break
        if melhor[0] >= 8:
            im, t = melhor[1], melhor[2]
    return im, t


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
         "validade": None, "cpfs": [], "texto": "", "ocr": False, "assinaturas": [], "campos": {}, "avisos": []}
    try:
        s["formato"] = formato(caminho)
        campos = {}
        if s["formato"] == "pdf":
            with pdfplumber.open(caminho) as pdf:
                s["paginas"] = len(pdf.pages)
                texto, s["ocr"] = R.texto_do_pdf(pdf)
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
        s["cpfs"] = X.cpfs_no_texto(texto)
        s["validade"] = campos.get("validade")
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
    t = tipo_extra(tn, ini)
    if t in SO_TITULO:
        return t, {}
    base = X.tipo_documento(tn, texto)
    # "Guia de tráfego" e "registro de arma" aparecem citados em muitos textos: certidão tem preferência
    if base in DO_EXTRATOR and not (t and t.startswith("certidao") and base in ("gt", "cr")):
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
    return t, {}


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
