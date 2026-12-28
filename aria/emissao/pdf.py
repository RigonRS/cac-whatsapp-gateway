# ============================================================
# ARIA / EMISSÃO — desenha o PDF a partir dos blocos montados em textos.js.
# Entra pelo teclado (stdin): {"titulo", "blocos": [...], "anexar": "arquivo.pdf" ou null}. Uso: pdf.py saida.pdf
# ============================================================
import io, json, os, sys
from reportlab.lib.colors import HexColor, black
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def fontes():
    """Letra dentro do PDF (abre igual em qualquer aparelho). Sem ela, usa a Helvetica padrão."""
    for n, g in (('/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'),
                 ('C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/arialbd.ttf')):
        if os.path.exists(n) and os.path.exists(g):
            pdfmetrics.registerFont(TTFont('Doc', n)); pdfmetrics.registerFont(TTFont('Doc-N', g))
            pdfmetrics.registerFontFamily('Doc', normal='Doc', bold='Doc-N', italic='Doc', boldItalic='Doc-N')
            return 'Doc', 'Doc-N'
    return 'Helvetica', 'Helvetica-Bold'


AL = {'j': TA_JUSTIFY, 'c': TA_CENTER, 'd': TA_RIGHT, 'e': TA_LEFT}


def desenhar(titulo, blocos, k):
    normal, negrito = fontes()
    def est(tam=12, al='j', antes=0, depois=10.5, recuo=0, fonte=normal, linha=1.7):
        return ParagraphStyle('x', fontName=fonte, fontSize=tam * k, leading=tam * linha * k, alignment=AL[al], spaceBefore=antes * k, spaceAfter=depois * k, firstLineIndent=recuo * k)
    out, margem = [], 71
    for b in blocos:
        if b['t'] == 'titulo':
            out.append(Paragraph(b['x'], est(b.get('tam', 13), 'c', 0, b.get('depois', 18), fonte=negrito)))
        elif b['t'] == 'p':
            out.append(Paragraph(b['x'], est(b.get('tam', 12), b.get('al', 'j'), b.get('antes', 0), b.get('depois', 10.5), b.get('recuo', 0))))
        elif b['t'] == 'assina':
            out.append(KeepTogether([Spacer(1, b.get('antes', 45) * k), HRFlowable(width=b.get('largura', 225), thickness=0.8, color=black, spaceBefore=0, spaceAfter=3)] + [Paragraph(x, est(al='c', depois=0)) for x in b['linhas']]))
        elif b['t'] == 'tabela':
            margem, linhas, estilo, altos = 57, [], [('GRID', (0, 0), (-1, -1), 0.6, HexColor('#999999')), ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'), ('TOPPADDING', (0, 0), (-1, -1), 4), ('BOTTOMPADDING', (0, 0), (-1, -1), 5)], []
            for i, l in enumerate(b['linhas']):
                t = lambda x, tam=11, f=normal, li=1.3: Paragraph(x, est(tam, 'e', 0, 0, fonte=f, linha=li))
                if 'rot' in l: linhas.append([t(l['rot'], f=negrito), t(l['val'])])
                else:
                    linhas.append([t(l['titulo'], 19, negrito, 1.15) if 'titulo' in l else t(l['sec'], f=negrito) if 'sec' in l else t(l['larga']), '']); estilo.append(('SPAN', (0, i), (1, i)))
                altos.append(l.get('alto'))
            out.append(Table(linhas, colWidths=[150, A4[0] - 2 * margem - 150], rowHeights=altos, style=TableStyle(estilo)))
    saida = io.BytesIO()
    d = SimpleDocTemplate(saida, pagesize=A4, leftMargin=margem, rightMargin=margem, topMargin=margem, bottomMargin=57, title=titulo, author='P&R')
    d.build(out)
    return saida.getvalue(), d.page


def main():
    e = json.loads(sys.stdin.buffer.read().decode('utf-8'))
    for k in (1, 0.95, 0.9, 0.85, 0.8):        # cabe numa página só, diminuindo um pouco a letra se precisar
        pdf, paginas = desenhar(e['titulo'], e['blocos'], k)
        if paginas == 1: break
    if e.get('anexar'):
        import pypdfium2
        a = pypdfium2.PdfDocument(pdf); b = pypdfium2.PdfDocument(e['anexar'])
        a.import_pages(b); s = io.BytesIO(); a.save(s); pdf = s.getvalue()
    with open(sys.argv[1], 'wb') as f: f.write(pdf)
    print(json.dumps({'paginas': paginas}))


main()
