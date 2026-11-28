from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

from app.reporting.models import DRAFT_MARK, REPORT_DISCLAIMER, Cell, ReportInput

INK = "17364A"
TEAL = "0A625C"
LIGHT_TEAL = "E4F4F1"
RULE = "E1E8ED"

MATRIX_COLS = (
    "STT item", "STT criterion", "Yêu cầu gốc", "Giá trị / giải trình chào",
    "Kết quả sơ bộ", "Sai khác / ngoại lệ", "Nguồn", "Trang / Sheet / Cell", "Reviewer note",
)
EVIDENCE_COLS = (
    "Evidence ID", "Requirement ID", "Tài liệu + phiên bản", "Model",
    "Trích dẫn nguyên văn", "Locator", "Hiệu lực", "Trạng thái xác minh",
)
EXCEPTION_COLS = ("Yêu cầu", "Mã nguyên nhân", "Trạng thái", "Người / hành động", "Hạn xử lý")
AUDIT_COLS = ("Mục / sự kiện", "Giá trị / người thực hiện", "Vai trò", "Thời gian (UTC)", "Ghi chú")


def safe_text(value: str) -> str:
    clean = ILLEGAL_CHARACTERS_RE.sub("", value)
    if clean.lstrip().startswith(("=", "+", "-", "@")) or clean.startswith(("\t", "\r", "\n")):
        clean = "'" + clean
    return clean[:32767]


def write_cell(cell, value: Cell):
    if isinstance(value, str):
        cell.value = safe_text(value)
        cell.data_type = "s"
    else:
        cell.value = value


def sheet(book: Workbook, name: str, title: str, headers, rows, widths, mark: str):
    ws = book.create_sheet(name)
    last = len(headers)
    ws.sheet_view.showGridLines = False
    ws.sheet_properties.tabColor = TEAL
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last)
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=last)
    ws["A1"] = title
    ws["A1"].font = Font(name="Calibri", size=19, bold=True, color=INK)
    ws["A2"] = mark
    ws["A2"].font = Font(name="Calibri", size=10, bold=True, color="873615" if mark == DRAFT_MARK else TEAL)
    ws["A2"].fill = PatternFill("solid", fgColor="FFF0DB" if mark == DRAFT_MARK else LIGHT_TEAL)
    ws.row_dimensions[1].height = 31
    ws.row_dimensions[2].height = 21
    ws.row_dimensions[4].height = 27
    for col, (heading, width) in enumerate(zip(headers, widths, strict=True), start=1):
        cell = ws.cell(4, col, heading)
        cell.fill = PatternFill("solid", fgColor=TEAL)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(col)].width = width
    for n, row in enumerate(rows, start=5):
        for col, value in enumerate(row, start=1):
            cell = ws.cell(n, col)
            write_cell(cell, value)
            cell.font = Font(name="Calibri", size=11, color=INK)
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            cell.border = Border(bottom=Side(style="hair", color=RULE))
        lines = max((str(value).count("\n") + len(str(value)) // max(10, int(widths[i])) + 1
                     for i, value in enumerate(row) if value is not None), default=1)
        ws.row_dimensions[n].height = min(115, max(19, lines * 15))
    ws.freeze_panes = "B5"
    if rows:
        table = Table(displayName="T_" + name, ref=f"A4:{get_column_letter(last)}{4 + len(rows)}")
        table.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
        ws.add_table(table)
    ws.print_title_rows = "1:4"
    ws.oddHeader.center.text = mark
    ws.oddFooter.right.text = "Trang &P / &N"
    return ws


def render_workbook(report: ReportInput) -> bytes:
    snapshot = report.snapshot
    mark = DRAFT_MARK if snapshot.kind == "DRAFT" else "APPROVED - ĐÃ THẨM ĐỊNH ĐỘC LẬP"
    book = Workbook()
    book.remove(book.active)
    book.properties.title = snapshot.template
    book.properties.creator = "MedTender AI"
    summary = [
        ("Hồ sơ / Lot", f"{snapshot.tender.title} · {snapshot.lot.code} / {snapshot.lot.name}"),
        ("Giai đoạn mua sắm", snapshot.tender.procurementStage), ("Model / Phiên bản", "\n".join(report.models)),
        *[(status, count) for status, count in report.counts.items()],
        ("Thời điểm xuất (UTC)", snapshot.requestedAt), ("Reviewer", snapshot.reviewer),
        ("Phạm vi sử dụng", REPORT_DISCLAIMER),
    ]
    sheet(book, "Summary", "Tóm tắt báo cáo đối chiếu", ("Thông tin", "Giá trị"), summary, (26, 93), mark)
    sheet(book, "Compliance_Matrix", "Ma trận đối chiếu", MATRIX_COLS, report.matrix,
          (13, 15, 48, 35, 19, 26, 24, 31, 46), mark)
    sheet(book, "Evidence_Register", "Sổ bằng chứng", EVIDENCE_COLS, report.evidence,
          (17, 39, 42, 23, 60, 36, 27, 32), mark)
    sheet(book, "Exceptions", "Danh sách ngoại lệ", EXCEPTION_COLS, report.exceptions,
          (54, 28, 22, 42, 17), mark)
    sheet(book, "Audit", "Lịch sử thẩm định và thông tin tái lập", AUDIT_COLS, report.audit,
          (31, 68, 19, 31, 47), mark)
    output = BytesIO()
    book.save(output)
    return output.getvalue()
