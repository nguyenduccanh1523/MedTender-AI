from pathlib import Path
from zipfile import ZipFile

import pdfplumber
from defusedxml.ElementTree import iterparse
from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph
from openpyxl import load_workbook
from openpyxl.utils import range_boundaries
from pdfminer.pdfdocument import PDFPasswordIncorrect

from app.pipelines.documents.models import (
    MAX_BLOCKS,
    MAX_TEXT,
    Chunk,
    ParagraphLocator,
    ParseError,
    ParseResult,
    PdfLocator,
    SheetLocator,
    TableLocator,
    Unit,
)
from app.providers.ocr.tesseract import read_lines

SHEET_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
MAX_SHEET_ROWS = 10_000
MAX_SHEET_COLUMNS = 512
MAX_CELL_GRID = 500_000


class Builder:
    def __init__(self, file_format):
        self.format = file_format
        self.units = []
        self.chunks = []
        self.text_size = 0

    def unit(self, label, method, flags=None):
        self.units.append(Unit(label=label, method=method, flags=flags or []))
        return len(self.chunks)

    def finish_unit(self, start):
        if start == len(self.chunks):
            self.units[-1].flags.append("EMPTY_UNIT")

    def add(self, text, locator):
        clean = text.strip()
        self.text_size += len(clean)
        if self.text_size > MAX_TEXT:
            raise ParseError("OUTPUT_LIMIT")
        for offset in range(0, len(clean), 4000):
            if len(self.chunks) >= MAX_BLOCKS:
                raise ParseError("OUTPUT_LIMIT")
            self.chunks.append(Chunk(
                unitIndex=len(self.units) - 1, text=clean[offset:offset + 4000], locator=locator,
            ))

    def finish(self):
        flags = sorted({flag for unit in self.units for flag in unit.flags})
        if not self.chunks:
            flags.append("EMPTY_DOCUMENT")
        return ParseResult(format=self.format, units=self.units, chunks=self.chunks, flags=flags)


def verify_office_archive(path: Path, file_format: str):
    marker = "word/document.xml" if file_format == "docx" else "xl/workbook.xml"
    with ZipFile(path) as archive:
        members = archive.infolist()
        names = {member.filename for member in members}
        if marker not in names or "[Content_Types].xml" not in names:
            raise ParseError("FORMAT_MISMATCH")
        if len(members) > 2000 or len(names) != len(members):
            raise ParseError("ARCHIVE_LIMIT")
        if sum(member.file_size for member in members) > 128 * 1024**2:
            raise ParseError("ARCHIVE_LIMIT")
        if any(member.flag_bits & 1 for member in members):
            raise ParseError("PASSWORD_PROTECTED")
        if any(member.file_size > 24 * 1024**2 for member in members):
            raise ParseError("ARCHIVE_LIMIT")
        # Validate XML without DTD, entities, or network resolution before library parsing.
        sheet_grids = 0
        for member in members:
            if not member.filename.endswith((".xml", ".rels")):
                continue
            sheet = (
                file_format == "xlsx" and member.filename.startswith("xl/worksheets/")
                and "/" not in member.filename.removeprefix("xl/worksheets/")
            )
            highest_row = highest_col = 0
            with archive.open(member) as stream:
                for _, element in iterparse(
                    stream, events=("end",), forbid_dtd=True, forbid_entities=True,
                    forbid_external=True,
                ):
                    reference = element.get("r") if element.tag == f"{SHEET_NS}c" else None
                    if element.tag == f"{SHEET_NS}mergeCell":
                        reference = element.get("ref")
                    if sheet and reference:
                        _, _, col, row = range_boundaries(reference)
                        highest_col = max(highest_col, col)
                        highest_row = max(highest_row, row)
                    element.clear()
            if sheet:
                sheet_grids += highest_col * highest_row
                if (
                    highest_col > MAX_SHEET_COLUMNS or highest_row > MAX_SHEET_ROWS
                    or sheet_grids > MAX_CELL_GRID
                ):
                    raise ParseError("SHEET_LIMIT")


def image_for_pdf(page, edge: int):
    if page.width <= 0 or page.height <= 0:
        raise ParseError("INVALID_DOCUMENT")
    size = {"width": edge} if page.width >= page.height else {"height": edge}
    return page.to_image(force_mediabox=True, antialias=True, **size).original


def parse_pdf(path: Path, result: Builder):
    with pdfplumber.open(path) as pdf:
        if len(pdf.pages) > 200:
            raise ParseError("PAGE_LIMIT")
        for index, page in enumerate(pdf.pages):
            try:
                lines = page.extract_text_lines(return_chars=False)
                if sum(len(line["text"].strip()) for line in lines) < 12 and (
                    not lines or page.images
                ):
                    blocks, low = read_lines(image_for_pdf(page, 2200))
                    start = result.unit(
                        f"Trang {index + 1}", "OCR", ["LOW_OCR_CONFIDENCE"] if low else [],
                    )
                else:
                    start = result.unit(f"Trang {index + 1}", "TEXT")
                    left, top, _, _ = page.bbox
                    blocks = [
                        (
                            line["text"],
                            (
                                (line["x0"] - left) / page.width,
                                (line["top"] - top) / page.height,
                                (line["x1"] - left) / page.width,
                                (line["bottom"] - top) / page.height,
                            ),
                        )
                        for line in lines
                    ]
                for text, bounds in blocks:
                    bbox = tuple(round(max(0, min(1, coordinate)), 6) for coordinate in bounds)
                    result.add(text, PdfLocator(pageIndex=index, bbox=bbox))
                result.finish_unit(start)
            finally:
                page.close()


def parse_docx(path: Path, result: Builder):
    document = Document(path)
    start = result.unit("Nội dung Word", "STRUCTURED")
    paragraph_index = table_index = 0
    for block in document.iter_inner_content():
        if isinstance(block, Paragraph):
            result.add(block.text, ParagraphLocator(paragraphIndex=paragraph_index))
            paragraph_index += 1
        elif isinstance(block, Table):
            seen = set()
            for row_index, row in enumerate(block.rows):
                for column_index, cell in enumerate(row.cells, start=row.grid_cols_before):
                    if cell._tc in seen:
                        continue
                    seen.add(cell._tc)
                    result.add(cell.text, TableLocator(
                        tableIndex=table_index, rowIndex=row_index, columnIndex=column_index,
                    ))
            table_index += 1
    result.finish_unit(start)


def parse_xlsx(path: Path, result: Builder):
    workbook = load_workbook(path, data_only=True, keep_links=False)
    try:
        if len(workbook.sheetnames) > 20:
            raise ParseError("SHEET_LIMIT")
        useful_rows = 0
        for sheet in workbook.worksheets:
            start = result.unit(sheet.title, "STRUCTURED")
            merged = {region.start_cell.coordinate: str(region) for region in sheet.merged_cells}
            for row in sheet.iter_rows():
                has_data = False
                for cell in row:
                    if cell.value is None or not str(cell.value).strip():
                        continue
                    has_data = True
                    result.add(str(cell.value), SheetLocator(
                        sheet=sheet.title, range=merged.get(cell.coordinate, cell.coordinate),
                    ))
                useful_rows += has_data
                if useful_rows > MAX_SHEET_ROWS:
                    raise ParseError("SHEET_LIMIT")
            result.finish_unit(start)
    finally:
        workbook.close()


def parse(path: Path, file_format: str) -> ParseResult:
    result = Builder(file_format)
    if file_format != "pdf":
        verify_office_archive(path, file_format)
    {"pdf": parse_pdf, "docx": parse_docx, "xlsx": parse_xlsx}[file_format](path, result)
    return result.finish()


def render_page(path: Path, page_index: int, output: Path):
    with pdfplumber.open(path) as pdf:
        if page_index >= len(pdf.pages) or len(pdf.pages) > 200:
            raise ParseError("INVALID_PAGE")
        image_for_pdf(pdf.pages[page_index], 1200).save(output, format="PNG")


def failure_code(error: Exception):
    if isinstance(error, ParseError):
        return error.code
    if isinstance(error, PDFPasswordIncorrect) or isinstance(error.__context__, PDFPasswordIncorrect):
        return "PASSWORD_PROTECTED"
    return "INVALID_DOCUMENT"
