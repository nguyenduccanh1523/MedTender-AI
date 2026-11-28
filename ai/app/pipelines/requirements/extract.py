import re
import unicodedata
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_REQUIREMENTS = 2000
ENGINE = "rule-v1"
Operator = Literal["GTE", "LTE", "GT", "LT", "EQ", "RANGE", "TEXT"]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Source(Contract):
    ordinal: Annotated[int, Field(ge=0)]
    text: Annotated[str, Field(min_length=1, max_length=4000)]
    explicit: bool


class ExtractInput(Contract):
    sources: Annotated[list[Source], Field(min_length=1, max_length=2000)]


class Condition(Contract):
    attribute: Annotated[str, Field(min_length=1, max_length=180)]
    operator: Operator
    expected: Annotated[str, Field(min_length=1, max_length=4000)]
    unit: Annotated[str, Field(max_length=60)]
    qualifiers: Annotated[str, Field(max_length=4000)]


class Rule(Contract):
    logic: Literal["SINGLE", "AND", "OR", "REVIEW"]
    conditions: Annotated[list[Condition], Field(min_length=1, max_length=12)]
    mandatory: bool | None
    flags: list[Literal["NEEDS_REVIEW"]]


class Candidate(Contract):
    ordinal: int
    rule: Rule


class ExtractionResult(Contract):
    engine: Literal["rule-v1"] = ENGINE
    candidates: list[Candidate]


NUMERIC = r"-?[0-9]+(?:[.,][0-9]+)*"
BOUND = {
    "tối thiểu": "GTE", "toi thieu": "GTE", "ít nhất": "GTE", "it nhat": "GTE",
    ">=": "GTE", "≥": "GTE", "tối đa": "LTE", "toi da": "LTE", "không quá": "LTE",
    "khong qua": "LTE", "<=": "LTE", "≤": "LTE", ">": "GT", "<": "LT", "=": "EQ",
}
COMPARISON = re.compile(
    rf"(?P<operator>{'|'.join(re.escape(token) for token in BOUND)})\s*(?P<value>{NUMERIC})",
    re.IGNORECASE,
)
INTERVAL = re.compile(
    rf"\b(?:từ|tu)\s+(?P<lower>{NUMERIC})\s*(?:đến|den|–|-)\s*(?P<upper>{NUMERIC})",
    re.IGNORECASE,
)
CONNECTOR = re.compile(r"\s+(và|va|hoặc|hoac|and|or)\s+", re.IGNORECASE)
UNITS = re.compile(
    r"^\s*(test(?:s)?/h|test(?:s)?/giờ|xét nghiệm/giờ|"
    r"mmHg|mAh|kHz|MHz|GHz|Hz|kW|mW|kV|mV|V|W|A|mm|cm|kg|mg|mL|ms|"
    r"kênh|channels?|phút|giờ|ngày|tháng|năm|inch|bpm|°C|%)"
    r"(?=$|[^\w])",
    re.IGNORECASE,
)
CANONICAL_UNITS = {
    "tests/h": "test/h", "test/giờ": "test/h", "tests/giờ": "test/h", "xét nghiệm/giờ": "test/h",
    "channel": "kênh", "channels": "kênh", "mmhg": "mmHg",
    "hz": "Hz", "v": "V", "w": "W", "a": "A", "°c": "°C",
}
MODAL = re.compile(r"\b(?:phải|bắt buộc|phai|bat buoc|shall|must|yêu cầu|required)\b", re.IGNORECASE)
OPTIONAL = re.compile(r"\b(?:tùy chọn|tuy chon|optional|khuyến nghị|khuyen nghi)\b", re.IGNORECASE)
TECHNICAL = re.compile(
    r"\b(?:hỗ trợ|ho tro|tương thích|tuong thich|chứng nhận|chung nhan|bảo hành|bao hanh|"
    r"đáp ứng|dap ung|độ phân giải|do phan giai|điện áp|dien ap|tốc độ|toc do|"
    r"dải đo|dai do|ISO|IEC|FDA|CE Mark)\b",
    re.IGNORECASE,
)


def number(value: str) -> tuple[str, bool]:
    if re.fullmatch(r"-?\d+[.,]\d{3}", value) or value.count(".") + value.count(",") > 1:
        return value, True
    return value.replace(",", "."), False


def condition(text: str, inherited: str = "Yêu cầu kỹ thuật") -> tuple[Condition, bool]:
    match = INTERVAL.search(text) or COMPARISON.search(text)
    if not match:
        return Condition(
            attribute=inherited, operator="TEXT", expected=text, unit="", qualifiers="",
        ), True
    if "lower" in match.groupdict():
        low, uncertain_low = number(match["lower"])
        high, uncertain_high = number(match["upper"])
        operator, expected = "RANGE", f"{low}..{high}"
        uncertain = uncertain_low or uncertain_high or (float(low) > float(high))
    else:
        expected, uncertain = number(match["value"])
        operator = BOUND[match["operator"].lower()]
    attribute = text[:match.start()].strip(" \t:-;")[:180] or inherited
    tail = text[match.end():]
    unit = UNITS.search(tail)
    qualifier = (tail[unit.end():] if unit else tail).strip(" \t:;,.")
    multiple = bool(COMPARISON.search(tail) or INTERVAL.search(tail))
    return Condition(
        attribute=attribute,
        operator=operator,
        expected=expected,
        unit=CANONICAL_UNITS.get(unit[1].lower(), unit[1]) if unit else "",
        qualifiers=qualifier,
    ), uncertain or not unit or multiple


def extract_rule(source: Source) -> Rule | None:
    text = unicodedata.normalize("NFC", source.text.strip())
    if not text:
        return None
    has_bound = bool(COMPARISON.search(text) or INTERVAL.search(text))
    mandatory = True if MODAL.search(text) else None
    if OPTIONAL.search(text):
        mandatory = None if mandatory is True else False
    if not (source.explicit or has_bound or mandatory is not None or TECHNICAL.search(text)):
        return None

    parts = CONNECTOR.split(text)
    operators = {"AND" if connector.lower() in {"và", "va", "and"} else "OR"
                 for connector in parts[1::2]}
    if (operators and ("(" in text or ")" in text)) or len(operators) > 1 or len(parts) > 23:
        conditions = [Condition(
            attribute="Yêu cầu kỹ thuật", operator="TEXT", expected=text, unit="", qualifiers="",
        )]
        return Rule(logic="REVIEW", mandatory=mandatory, conditions=conditions, flags=["NEEDS_REVIEW"])

    conditions = []
    uncertain = False
    for part in parts[::2]:
        if not part.strip():
            continue
        inherited = conditions[0].attribute if conditions else "Yêu cầu kỹ thuật"
        clause, review = condition(part.strip(), inherited)
        conditions.append(clause)
        uncertain |= review
    if not conditions:
        return None
    if operators and uncertain:
        conditions = [Condition(
            attribute="Yêu cầu kỹ thuật", operator="TEXT", expected=text, unit="", qualifiers="",
        )]
        logic = "REVIEW"
    else:
        logic = next(iter(operators), "SINGLE") if len(conditions) > 1 else "SINGLE"
    return Rule(
        logic=logic, mandatory=mandatory, conditions=conditions,
        flags=["NEEDS_REVIEW"] if uncertain or mandatory is None else [],
    )


def extract(body: ExtractInput) -> ExtractionResult:
    return ExtractionResult(candidates=[
        Candidate(ordinal=source.ordinal, rule=rule)
        for source in body.sources
        if (rule := extract_rule(source)) is not None
    ])
