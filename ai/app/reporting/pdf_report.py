from functools import lru_cache
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.reporting.models import DRAFT_MARK, REPORT_DISCLAIMER, ReportInput

TEAL = colors.HexColor("#0A625C")
INK = colors.HexColor("#16364A")
MUTED = colors.HexColor("#526875")
PALE = colors.HexColor("#EAF6F3")
LINE = colors.HexColor("#DCE8EC")
FONT_DIR = Path(__file__).parent / "fonts"
STATUS = {"PASS": "Đáp ứng", "FAIL": "Không đáp ứng", "UNKNOWN": "Thiếu bằng chứng",
          "NEEDS_REVIEW": "Cần kiểm tra"}


@lru_cache(maxsize=1)
def fonts():
    pdfmetrics.registerFont(TTFont("MedTender", str(FONT_DIR / "DejaVuSans.ttf")))
    pdfmetrics.registerFont(TTFont("MedTenderBold", str(FONT_DIR / "DejaVuSans-Bold.ttf")))


def render_pdf(report: ReportInput) -> bytes:
    fonts()
    snapshot = report.snapshot
    draft = snapshot.kind == "DRAFT"
    mark = DRAFT_MARK if draft else "APPROVED - ĐÃ THẨM ĐỊNH ĐỘC LẬP"
    output = BytesIO()
    width, height = A4
    doc = SimpleDocTemplate(output, pagesize=A4, leftMargin=42, rightMargin=42, topMargin=72,
                            bottomMargin=57, title="MedTender AI - Báo cáo đối chiếu kỹ thuật",
                            author="MedTender AI", invariant=1)
    body = ParagraphStyle("body", fontName="MedTender", fontSize=9, leading=14,
                          textColor=INK, alignment=TA_LEFT, splitLongWords=True)
    small = ParagraphStyle("small", parent=body, fontSize=8.2, leading=13, textColor=MUTED)
    bold = ParagraphStyle("bold", parent=body, fontName="MedTenderBold")
    headline = ParagraphStyle("headline", parent=bold, fontSize=24, leading=31, spaceAfter=9)
    sub = ParagraphStyle("sub", parent=bold, fontSize=15, leading=21, spaceAfter=8)

    def text(value, style=body):
        clean = escape(str(value or "")).replace("\n", "<br/>")
        return Paragraph(clean, style)

    def decorate(canvas, document):
        if draft:
            canvas.saveState()
            canvas.translate(width / 2, height / 2)
            canvas.rotate(34)
            canvas.setFont("MedTenderBold", 24)
            canvas.setFillColor(colors.HexColor("#E9DAD3"), alpha=.50)
            canvas.drawCentredString(0, 0, DRAFT_MARK)
            canvas.restoreState()
        canvas.setFillColor(TEAL)
        canvas.rect(42, height - 48, 24, 4, fill=1, stroke=0)
        canvas.setFillColor(INK)
        canvas.setFont("MedTenderBold", 10)
        canvas.drawString(74, height - 50, "MedTender AI")
        canvas.setStrokeColor(LINE)
        canvas.line(42, 43, width - 42, 43)
        canvas.setFont("MedTender", 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(42, 28, snapshot.template)
        canvas.drawRightString(width - 42, 28, f"Trang {document.page}")

    info = [
        ("Tổ chức", snapshot.organizationName),
        ("Hồ sơ", snapshot.tender.title),
        ("Mã tham chiếu / Giai đoạn", f"{snapshot.tender.reference or '–'} · {snapshot.tender.procurementStage}"),
        ("Lot", f"{snapshot.lot.code} · {snapshot.lot.name}"),
        ("Model / Phiên bản", " · ".join(report.models[:20]) or "–"),
        ("Người gửi / Reviewer", f"{snapshot.submitter or '–'} / {snapshot.reviewer or '–'}"),
        ("Thời điểm duyệt (UTC)", snapshot.approvedAt or "–"),
        ("Thời điểm xuất (UTC)", snapshot.requestedAt),
        ("Run / Bản thẩm định", f"{snapshot.runId} / {snapshot.reviewRevision}"),
    ]
    info_table = Table([[text(key, bold), text(value)] for key, value in info], colWidths=[150, width - 234])
    info_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5), ("ROWBACKGROUNDS", (0, 0), (-1, -1), [PALE, colors.white]),
    ]))
    counts = Table([[text(STATUS[k], bold) for k in STATUS],
                    [text(str(report.counts[k]), sub) for k in STATUS]], colWidths=[(width - 84) / 4] * 4)
    counts.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PALE), ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("LINEAFTER", (0, 0), (2, -1), 1, colors.white),
    ]))
    story = [text(mark, bold), Spacer(1, 9), text("Báo cáo đối chiếu kỹ thuật", headline),
             text(REPORT_DISCLAIMER, small), Spacer(1, 15), info_table, Spacer(1, 19),
             text("Kết quả theo cặp", sub), counts, Spacer(1, 17)]
    if report.exceptions:
        story.append(text("Ngoại lệ cần xử lý", sub))
        priority = {"FAIL": 0, "NEEDS_REVIEW": 1, "UNKNOWN": 2}
        selected = sorted(report.exceptions, key=lambda row: priority.get(str(row[2]), 3))[:36]
        source_rows = [[text("Yêu cầu", bold), text("Kết quả", bold), text("Hướng xử lý", bold)]]
        for title, _, status, action, _ in selected:
            description = str(title)
            source_rows.append([text(description[:320] + ("…" if len(description) > 320 else "")),
                                text(STATUS.get(str(status), str(status))), text(action, small)])
        table = Table(source_rows, repeatRows=1, colWidths=[width - 288, 83, 121])
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), PALE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LINEBELOW", (0, 0), (-1, -1), .4, LINE), ("BOTTOMPADDING", (0, 1), (-1, -1), 6),
        ]))
        story.append(table)
        if len(report.exceptions) > len(selected):
            story.extend([Spacer(1, 8), text("Workbook đi kèm có danh sách ngoại lệ đầy đủ.", small)])
    else:
        story.append(text("Không có ngoại lệ kỹ thuật trong phạm vi đã đối chiếu.", small))
    doc.build(story, onFirstPage=decorate, onLaterPages=decorate)
    return output.getvalue()
