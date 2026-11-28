from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_BLOCKS = 50_000
MAX_TEXT = 2_000_000
INDEX = Annotated[int, Field(ge=0)]
COORD = Annotated[float, Field(ge=0, le=1)]
FORMATS = {
    "application/pdf": ("pdf", 100 * 1024**2),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ("docx", 50 * 1024**2),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ("xlsx", 50 * 1024**2),
}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class PdfLocator(StrictModel):
    kind: Literal["pdf"] = "pdf"
    pageIndex: Annotated[int, Field(ge=0, lt=200)]
    bbox: tuple[COORD, COORD, COORD, COORD]


class ParagraphLocator(StrictModel):
    kind: Literal["docx_paragraph"] = "docx_paragraph"
    paragraphIndex: INDEX


class TableLocator(StrictModel):
    kind: Literal["docx_table"] = "docx_table"
    tableIndex: INDEX
    rowIndex: INDEX
    columnIndex: INDEX


class SheetLocator(StrictModel):
    kind: Literal["xlsx"] = "xlsx"
    sheet: Annotated[str, Field(min_length=1, max_length=31)]
    range: Annotated[str, Field(pattern=r"^[A-Z]{1,3}[1-9][0-9]{0,6}(:[A-Z]{1,3}[1-9][0-9]{0,6})?$")]


Locator = Annotated[
    PdfLocator | ParagraphLocator | TableLocator | SheetLocator, Field(discriminator="kind")
]
Flag = Literal["LOW_OCR_CONFIDENCE", "EMPTY_UNIT", "EMPTY_DOCUMENT"]
Method = Literal["TEXT", "OCR", "STRUCTURED"]


class Unit(StrictModel):
    label: Annotated[str, Field(min_length=1, max_length=100)]
    method: Method
    flags: list[Flag]


class Chunk(StrictModel):
    unitIndex: INDEX
    text: Annotated[str, Field(min_length=1, max_length=4000)]
    locator: Locator


class ParseResult(StrictModel):
    parserVersion: Literal[1] = 1
    format: Literal["pdf", "docx", "xlsx"]
    units: list[Unit]
    chunks: Annotated[list[Chunk], Field(max_length=MAX_BLOCKS)]
    flags: list[Flag]


class ParseError(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)
