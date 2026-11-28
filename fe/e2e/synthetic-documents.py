from pathlib import Path
from sys import argv

from openpyxl import Workbook, load_workbook

FOLDER = Path(argv[2])
if argv[1] == "create":
    for name, value in (
        ("tender", "Bắt buộc Điện áp tối thiểu 200 V"),
        ("catalog", "Model: PILOT-M12 | Điện áp: 220 V"),
    ):
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Kỹ thuật"
        sheet["A1"] = value
        workbook.save(FOLDER / f"{name}.xlsx")
elif argv[1] == "validate":
    workbook = load_workbook(FOLDER)
    assert workbook.sheetnames == ["Summary", "Compliance_Matrix", "Evidence_Register", "Exceptions", "Audit"]
    assert "APPROVED" in workbook["Summary"]["A2"].value
    assert "PASS" == workbook["Compliance_Matrix"]["E5"].value
    assert any("Kỹ thuật!A1" in str(cell.value) for cell in workbook["Evidence_Register"]["F"])
