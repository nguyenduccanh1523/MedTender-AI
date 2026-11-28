import operator
import re
from collections import defaultdict
from decimal import Decimal
from typing import NamedTuple

from pydantic import ValidationError

from app.pipelines.matching.models import (
    Batch,
    BatchResult,
    Condition,
    ConditionResult,
    Pair,
    PairResult,
    Rule,
    Specification,
    Status,
)
from app.pipelines.retrieval.catalog import attribute_key, normalize_text

BOUND = {
    "GTE": (operator.ge, "≥"), "GT": (operator.gt, ">"),
    "LTE": (operator.le, "≤"), "LT": (operator.lt, "<"), "EQ": (operator.eq, "="),
}
NUMBER = re.compile(r"^[+-]?\d{1,18}(?:[.,]\d{1,8})?$")
MANUAL_ATTRIBUTES = re.compile(
    r"\b(?:bảo hành|warranty|chứng nhận|chứng chỉ|certificate|certification|"
    r"tiêu chuẩn|standard|hạn dùng|validity|ủy quyền|pháp lý)\b", re.IGNORECASE
)
UNITS = {
    "mm": ("length", "1", "mm"), "cm": ("length", "10", "mm"),
    "m": ("length", "1000", "mm"), "inch": ("length", "25.4", "mm"),
    "Hz": ("frequency", "1", "Hz"), "kHz": ("frequency", "1000", "Hz"),
    "MHz": ("frequency", "1000000", "Hz"), "GHz": ("frequency", "1000000000", "Hz"),
    "V": ("voltage", "1", "V"), "mV": ("voltage", ".001", "V"),
    "kV": ("voltage", "1000", "V"), "W": ("power", "1", "W"),
    "mW": ("power", ".001", "W"), "kW": ("power", "1000", "W"),
    "ms": ("time", ".001", "s"), "s": ("time", "1", "s"),
    "phút": ("time", "60", "s"), "giờ": ("time", "3600", "s"),
    "kg": ("mass", "1000", "g"), "g": ("mass", "1", "g"),
    "mg": ("mass", ".001", "g"), "mL": ("volume", "1", "mL"),
    "L": ("volume", "1000", "mL"),
    "Hz/s": ("frequency_rate", "1", "Hz/s"),
}
EXACT_UNITS = {"%", "kênh", "mmHg", "mAh", "bpm", "°C", "test/h", "A", "tháng", "ngày"}
UNIT_ALIASES = {"hz": "Hz", "v": "V", "w": "W", "ml": "mL", "mmhg": "mmHg",
                "channel": "kênh", "channels": "kênh"}


class Measurement(NamedTuple):
    number: Decimal
    dimension: str
    unit: str


def measurement(value: str, unit: str) -> Measurement | None:
    clean = value.strip()
    if not NUMBER.fullmatch(clean) or re.search(r"[.,]\d{3}$", clean):
        return None
    number = Decimal(clean.replace(",", "."))
    unit = UNIT_ALIASES.get(unit.strip(), unit.strip())
    if unit in UNITS:
        dimension, factor, canonical = UNITS[unit]
        return Measurement(number * Decimal(factor), dimension, canonical)
    if unit in EXACT_UNITS:
        return Measurement(number, unit, unit)
    return None


def display(value: Decimal) -> str:
    return format(value.normalize(), "f")


def source_issue(specs: list[Specification]) -> tuple[Status, str]:
    if any(spec.sourceState == "LOW_OCR" for spec in specs):
        return "NEEDS_REVIEW", "LOW_OCR"
    if any(spec.sourceState == "UNSUPPORTED_TYPE" for spec in specs):
        return "NEEDS_REVIEW", "MANUAL_SOURCE_TYPE"
    if any(spec.sourceState == "INVALID_QUOTE" for spec in specs):
        return "UNKNOWN", "QUOTE_UNVERIFIED"
    if any(spec.sourceState == "WRONG_SCOPE" for spec in specs):
        return "UNKNOWN", "WRONG_SCOPE"
    return "UNKNOWN", "NO_EVIDENCE"


def numeric(condition: Condition, values: list[Specification], index: int) -> ConditionResult:
    expected = [measurement(value, condition.unit) for value in condition.expected.split("..")]
    if any(bound is None for bound in expected) or len(expected) != (2 if condition.operator == "RANGE" else 1):
        return ConditionResult(index=index, status="NEEDS_REVIEW", reason="MANUAL_RULE")
    low = expected[0]
    assert low is not None
    found = [(measurement(spec.value, spec.unit), spec.id) for spec in values]
    if any(value is None or value.dimension != low.dimension for value, _ in found):
        return ConditionResult(index=index, status="UNKNOWN", reason="UNIT_MISMATCH",
                               specIds=[spec.id for spec in values[:5]])
    distinct = {value.number for value, _ in found if value is not None}
    ids = [spec.id for spec in values[:5]]
    if len(distinct) != 1:
        return ConditionResult(index=index, status="NEEDS_REVIEW",
                               reason="CONFLICTING_EVIDENCE", specIds=ids)
    actual = next(iter(distinct))
    if condition.operator == "RANGE":
        high = expected[1]
        assert high is not None
        if low.number > high.number:
            return ConditionResult(index=index, status="NEEDS_REVIEW", reason="MANUAL_RULE")
        met = low.number <= actual <= high.number
        expression = f"{display(actual)} ∈ [{display(low.number)}, {display(high.number)}] {low.unit}"
    else:
        compare, symbol = BOUND[condition.operator]
        met = compare(actual, low.number)
        expression = f"{display(actual)} {symbol} {display(low.number)} {low.unit}"
    return ConditionResult(
        index=index, status="PASS" if met else "FAIL",
        reason="RULE_MET" if met else "RULE_NOT_MET", comparison=expression, specIds=ids,
    )


def controlled_text(condition: Condition, values: list[Specification], index: int) -> ConditionResult:
    # Only compare explicit, atomic options. A missing token in prose cannot prove failure.
    parts = re.compile(r"^[\w.+ -]{1,40}$")
    expected = {normalize_text(part) for part in condition.expected.split("|")}
    observed = {
        tuple(sorted(normalize_text(part) for part in spec.value.split("|"))) for spec in values
    }
    ids = [spec.id for spec in values[:5]]
    if len(observed) != 1:
        return ConditionResult(index=index, status="NEEDS_REVIEW",
                               reason="CONFLICTING_EVIDENCE", specIds=ids)
    actual = set(next(iter(observed)))
    if condition.unit or any(spec.unit for spec in values) or not all(
        parts.fullmatch(part) for part in expected | actual
    ) or (condition.operator == "CONTAINS" and len(expected) != 1):
        return ConditionResult(index=index, status="NEEDS_REVIEW", reason="MANUAL_RULE")
    met = bool(expected & actual) if condition.operator == "CONTAINS" else actual <= expected
    if not met:
        return ConditionResult(index=index, status="UNKNOWN", reason="NO_EVIDENCE", specIds=ids)
    comparison = f"{' | '.join(sorted(actual))} ∩ {' | '.join(sorted(expected))}"
    return ConditionResult(index=index, status="PASS", reason="RULE_MET",
                           comparison=comparison, specIds=ids)


def evaluate_condition(condition: Condition, specs: list[Specification], index: int) -> ConditionResult:
    if condition.qualifiers or condition.operator == "TEXT" or MANUAL_ATTRIBUTES.search(condition.attribute):
        return ConditionResult(index=index, status="NEEDS_REVIEW", reason="MANUAL_RULE")
    verified = [spec for spec in specs if spec.sourceState == "VERIFIED"]
    if not verified or any(spec.sourceState in {"LOW_OCR", "UNSUPPORTED_TYPE"} for spec in specs):
        status, reason = source_issue(specs)
        ids = [spec.id for spec in specs if spec.sourceState in {"LOW_OCR", "UNSUPPORTED_TYPE"}][:5]
        return ConditionResult(index=index, status=status, reason=reason, specIds=ids)
    if condition.operator in {"IN", "CONTAINS"}:
        return controlled_text(condition, verified, index)
    return numeric(condition, verified, index)


def decide(logic: str, trace: list[ConditionResult]) -> tuple[Status, str]:
    states = {result.status for result in trace}
    if "NEEDS_REVIEW" in states:
        reason = next(result.reason for result in trace if result.status == "NEEDS_REVIEW")
        return "NEEDS_REVIEW", reason
    if logic == "OR" and "PASS" in states or states == {"PASS"}:
        return "PASS", "RULE_MET"
    if logic in {"AND", "SINGLE"} and "FAIL" in states or states == {"FAIL"}:
        return "FAIL", "RULE_NOT_MET"
    reason = next(result.reason for result in trace if result.status == "UNKNOWN")
    return "UNKNOWN", reason


def evaluate(pair: Pair, specs: dict[str, list[Specification]]) -> PairResult:
    base = {"position": pair.position}
    if pair.requirementLowOcr:
        return PairResult(**base, status="NEEDS_REVIEW", reason="LOW_OCR")
    if not pair.requirementGrounded:
        return PairResult(**base, status="UNKNOWN", reason="REQUIREMENT_UNVERIFIED")
    try:
        rule = Rule.model_validate(pair.rule)
    except ValidationError:
        return PairResult(**base, status="NEEDS_REVIEW", reason="MANUAL_RULE")
    if rule.flags or rule.logic == "REVIEW" or (len(rule.conditions) == 1) != (rule.logic == "SINGLE"):
        return PairResult(**base, status="NEEDS_REVIEW", reason="MANUAL_RULE")
    trace = [
        evaluate_condition(condition, specs.get(attribute_key(condition.attribute), []), index)
        for index, condition in enumerate(rule.conditions)
    ]
    status, reason = decide(rule.logic, trace)
    return PairResult(**base, status=status, reason=reason, trace=trace)


def match_batch(batch: Batch) -> BatchResult:
    by_candidate: dict[str, dict[str, list[Specification]]] = {}
    for candidate in batch.candidates:
        if candidate.id in by_candidate or len({spec.id for spec in candidate.specs}) != len(candidate.specs):
            raise ValueError("DUPLICATE_CANDIDATE")
        indexed: dict[str, list[Specification]] = defaultdict(list)
        for spec in candidate.specs:
            indexed[attribute_key(spec.key)].append(spec)
        by_candidate[candidate.id] = indexed
    if len({pair.position for pair in batch.pairs}) != len(batch.pairs):
        raise ValueError("DUPLICATE_PAIR")
    if any(pair.candidate not in by_candidate for pair in batch.pairs):
        raise ValueError("UNKNOWN_CANDIDATE")
    return BatchResult(results=[evaluate(pair, by_candidate[pair.candidate]) for pair in batch.pairs])
