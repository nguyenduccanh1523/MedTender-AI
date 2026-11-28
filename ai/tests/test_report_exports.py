import json
from io import BytesIO

import pytest
from openpyxl import load_workbook
from pdfplumber import open as open_pdf

from app.reporting.models import ReportInput
from app.reporting.pdf_report import render_pdf
from app.reporting.spreadsheet import MATRIX_COLS, render_workbook


def example_report(draft: bool = True) -> ReportInput:
    data = {
        "snapshot": {
            "template": "INTERNAL_COMPLIANCE_V1",
            "organizationName": "Bệnh viện MedTender",
            "tender": {"title": "Hồ sơ mua sắm máy theo dõi", "reference": "RFQ-2026-01",
                       "procurementStage": "RFQ"},
            "lot": {"code": "LOT-01", "name": "Thiết bị theo dõi"},
            "runId": "d1c19a8e-4403-4a5a-975d-f1d7dc52c143",
            "parentRunId": None, "runCreatedAt": "2026-11-25T10:00:00.000Z",
            "requestedAt": "2026-11-25T11:00:00.000Z", "requestedBy": "Phạm Chi",
            "kind": "DRAFT" if draft else "APPROVED", "reviewRevision": 2,
            "submitter": "Phạm Chi", "reviewer": None if draft else "Hoàng Giang",
            "approvedAt": None if draft else "2026-11-25T10:30:00.000Z",
            "snapshotHash": "hash", "engine": "deterministic-v1",
            "approvalPolicy": "independent-review-v1", "evidencePolicy": "evidence-v1",
        },
        "counts": {"PASS": 1, "FAIL": 1, "UNKNOWN": 1, "NEEDS_REVIEW": 1},
        "models": ["MON-01 · M12 · v4", "MON-02 · M12 Plus · v1"],
        "matrix": [
            ["01", 1, "=1+1", "Model M12\n220 ≥ 200 V", "PASS", None, "EV-00001", "Trang 1", None],
            ["01", 2, "Chiều dài tối thiểu 20 mm", "Model M12 · v4",
             "FAIL", "RULE_NOT_MET", "EV-00002", "Thông số!C9", None],
            ["02", 1, "Độ phân giải", "M12 Plus · v1", "UNKNOWN", "NO_EVIDENCE", "", "", None],
            ["02", 2, "Bảo hành", "M12 Plus · v1", "NEEDS_REVIEW", "MANUAL_RULE", "", "", None],
        ],
        "evidence": [
            ["EV-00001", "REQ-1", "Brochure · v1", "M12 · v4", "@source", "Trang 1",
             "Bản đã chốt", "Đã đối chiếu vị trí"],
            ["EV-00002", "REQ-2", "Thông số · v1", "M12 · v4", "Chiều dài: 12 mm",
             "Thông số!C9", "Bản đã chốt", "Đã đối chiếu vị trí"],
        ],
        "exceptions": [
            ["Chiều dài tối thiểu 20 mm", "RULE_NOT_MET", "FAIL", "Rà thông số chào", None],
            ["Độ phân giải", "NO_EVIDENCE", "UNKNOWN", "Bổ sung nguồn", None],
            ["Bảo hành", "MANUAL_RULE", "NEEDS_REVIEW", "Kiểm tra hiệu lực", None],
        ],
        "audit": [["SUBMITTED", "Phạm Chi", "ANALYST", "2026-11-25T10:10:00Z", None]],
    }
    return ReportInput.model_validate_json(json.dumps(data))


def test_workbook_preserves_template_locators_and_treats_formula_like_text_as_data():
    workbook = load_workbook(BytesIO(render_workbook(example_report())))
    assert workbook.sheetnames == ["Summary", "Compliance_Matrix", "Evidence_Register", "Exceptions", "Audit"]
    assert [cell.value for cell in workbook["Compliance_Matrix"][4]] == list(MATRIX_COLS)
    assert workbook["Summary"]["A2"].value.startswith("DRAFT")
    assert workbook["Compliance_Matrix"]["C5"].data_type == "s"
    assert workbook["Compliance_Matrix"]["C5"].value == "'=1+1"
    assert workbook["Evidence_Register"]["E5"].value == "'@source"
    assert workbook["Evidence_Register"]["F6"].value == "Thông số!C9"
    assert workbook["Compliance_Matrix"].freeze_panes == "B5"
    assert all(cell.data_type != "f" for sheet in workbook for row in sheet for cell in row)


@pytest.mark.parametrize("draft", [True, False])
def test_pdf_has_vietnamese_and_approval_specific_watermark(draft):
    with open_pdf(BytesIO(render_pdf(example_report(draft)))) as pdf:
        text = "\n".join(page.extract_text() for page in pdf.pages)
    assert "Báo cáo đối chiếu kỹ thuật" in text
    assert "Thiết bị theo dõi" in text
    assert ("DRAFT - NOT INDEPENDENTLY REVIEWED" in text) is draft
    if not draft:
        assert "Hoàng Giang" in text
        assert "APPROVED - ĐÃ THẨM ĐỊNH ĐỘC LẬP" in text
