from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter

from openpyxl import Workbook
from reportlab.pdfgen.canvas import Canvas

from app.pipelines.documents.parser import parse
from app.pipelines.matching.engine import match_batch
from app.pipelines.matching.models import Batch


def measure(label, run):
    samples = []
    for _ in range(3):
        start = perf_counter()
        run()
        samples.append(perf_counter() - start)
    print(f"{label}: median {median(samples):.3f}s, max {max(samples):.3f}s (3 runs)")


def parse_pdf(path):
    result = parse(path, "pdf")
    assert len(result.units) == 30 and len(result.chunks) >= 30


def parse_xlsx(path):
    result = parse(path, "xlsx")
    assert len(result.chunks) == 1500


def evaluate_pairs():
    condition = {
        "attribute": "Length", "operator": "GTE", "expected": "200", "unit": "mm", "qualifiers": "",
    }
    candidates = [{"id": "monitor", "specs": [
        {"id": "s1", "key": "Length", "value": "220", "unit": "mm", "sourceState": "VERIFIED"},
    ]}]
    for start in range(1, 10_001, 32):
        pairs = [{
            "position": position, "candidate": "monitor", "requirementGrounded": True,
            "requirementLowOcr": False,
            "rule": {"logic": "SINGLE", "mandatory": True, "flags": [], "conditions": [condition]},
        } for position in range(start, min(10_001, start + 32))]
        result = match_batch(Batch.model_validate({"candidates": candidates, "pairs": pairs}))
        assert len(result.results) == len(pairs)
        assert all(row.status == "PASS" and row.trace[0].specIds == ["s1"] for row in result.results)


def main():
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        pdf = folder / "specifications.pdf"
        canvas = Canvas(str(pdf))
        for page in range(1, 31):
            for row in range(25):
                canvas.drawString(72, 790 - row * 20, f"{page}-{row} Synthetic measurement: 220 mm")
            canvas.showPage()
        canvas.save()
        xlsx = folder / "specifications.xlsx"
        book = Workbook()
        for row in range(1, 501):
            book.active.append([f"ITEM-{row}", "Synthetic measurement", 220])
        book.save(xlsx)
        measure("PDF searchable, 30 pages", lambda: parse_pdf(pdf))
        measure("XLSX, 500 rows / 1,500 cells", lambda: parse_xlsx(xlsx))
        measure("Local matcher, 10,000 pairs", evaluate_pairs)


if __name__ == "__main__":
    main()
