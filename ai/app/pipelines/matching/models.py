from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue

ENGINE = "deterministic-v1"
Status = Literal["PASS", "FAIL", "UNKNOWN", "NEEDS_REVIEW"]
SourceState = Literal[
    "VERIFIED", "LOW_OCR", "UNSUPPORTED_TYPE", "WRONG_SCOPE", "INVALID_QUOTE", "UNAVAILABLE"
]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Specification(Contract):
    id: Annotated[str, Field(min_length=1, max_length=40)]
    key: Annotated[str, Field(min_length=1, max_length=200)]
    value: Annotated[str, Field(max_length=2000)]
    unit: Annotated[str, Field(max_length=100)]
    sourceState: SourceState


class Pair(Contract):
    position: Annotated[int, Field(ge=1, le=10000)]
    candidate: Annotated[str, Field(min_length=1, max_length=40)]
    rule: JsonValue
    requirementGrounded: bool
    requirementLowOcr: bool


class Candidate(Contract):
    id: Annotated[str, Field(min_length=1, max_length=40)]
    specs: Annotated[list[Specification], Field(max_length=500)]


class Batch(Contract):
    candidates: Annotated[list[Candidate], Field(min_length=1, max_length=32)]
    pairs: Annotated[list[Pair], Field(min_length=1, max_length=32)]


class Condition(Contract):
    attribute: Annotated[str, Field(min_length=1, max_length=180)]
    expected: Annotated[str, Field(min_length=1, max_length=4000)]
    operator: Literal["GTE", "LTE", "GT", "LT", "EQ", "RANGE", "IN", "CONTAINS", "TEXT"]
    qualifiers: Annotated[str, Field(max_length=4000)]
    unit: Annotated[str, Field(max_length=60)]


class Rule(Contract):
    logic: Literal["SINGLE", "AND", "OR", "REVIEW"]
    conditions: Annotated[list[Condition], Field(min_length=1, max_length=12)]
    flags: list[Literal["NEEDS_REVIEW"]]
    mandatory: bool | None


class ConditionResult(Contract):
    index: int
    status: Status
    reason: str
    comparison: str | None = None
    specIds: list[str] = Field(default_factory=list)


class PairResult(Contract):
    position: int
    status: Status
    reason: str
    trace: list[ConditionResult] = Field(default_factory=list)


class BatchResult(Contract):
    engine: Literal["deterministic-v1"] = ENGINE
    results: list[PairResult]
