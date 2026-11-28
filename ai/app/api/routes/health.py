from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter(prefix="/health", tags=["health"])


class HealthResponse(BaseModel):
    service: Literal["ai"] = "ai"
    status: Literal["ok"] = "ok"


@router.get("/live")
def liveness() -> HealthResponse:
    return HealthResponse()


@router.get("/ready")
def readiness():
    import os

    from fastapi import HTTPException

    from app.reporting.pdf_report import fonts

    if len(os.environ.get("DOCUMENT_PARSER_TOKEN", "")) < 32:
        raise HTTPException(503, "INTERNAL_TOKEN_UNAVAILABLE")
    try:
        fonts()
    except (OSError, ValueError):
        raise HTTPException(503, "REPORT_FONTS_UNAVAILABLE") from None
    return {"status": "ready"}
