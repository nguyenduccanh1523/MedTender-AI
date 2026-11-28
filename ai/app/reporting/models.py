from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Cell = str | int | None
REPORT_TEMPLATE = "INTERNAL_COMPLIANCE_V1"
REPORT_DISCLAIMER = (
    "Báo cáo đối chiếu kỹ thuật nội bộ. Kết quả dựa trên checklist và nguồn đã chốt, "
    "cần được kiểm tra trong phạm vi hồ sơ áp dụng."
)
DRAFT_MARK = "DRAFT - NOT INDEPENDENTLY REVIEWED"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Tender(Strict):
    title: str
    reference: str | None
    procurementStage: str


class Lot(Strict):
    code: str
    name: str


class Snapshot(Strict):
    template: Literal["INTERNAL_COMPLIANCE_V1"]
    organizationName: str
    tender: Tender
    lot: Lot
    runId: str
    parentRunId: str | None
    runCreatedAt: str
    requestedAt: str
    requestedBy: str
    kind: Literal["DRAFT", "APPROVED"]
    reviewRevision: int
    submitter: str | None
    reviewer: str | None
    approvedAt: str | None
    snapshotHash: str
    engine: str
    approvalPolicy: str
    evidencePolicy: str

    @model_validator(mode="after")
    def validate_approval(self):
        if self.kind == "APPROVED" and not all((self.submitter, self.reviewer, self.approvedAt)):
            raise ValueError("Approval metadata required")
        return self


class ReportInput(Strict):
    snapshot: Snapshot
    counts: dict[Literal["PASS", "FAIL", "UNKNOWN", "NEEDS_REVIEW"], Annotated[int, Field(ge=0)]]
    models: Annotated[list[str], Field(max_length=50)]
    matrix: Annotated[list[tuple[Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell]],
                      Field(max_length=10_000)]
    evidence: list[tuple[Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell]]
    exceptions: Annotated[list[tuple[Cell, Cell, Cell, Cell, Cell]], Field(max_length=10_000)]
    audit: list[tuple[Cell, Cell, Cell, Cell, Cell]]

    @model_validator(mode="after")
    def validate_counts(self):
        if len(self.counts) != 4 or sum(self.counts.values()) != len(self.matrix):
            raise ValueError("Expected one outcome per pair")
        return self
