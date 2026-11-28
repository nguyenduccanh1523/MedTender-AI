from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from app.api.routes.parse import authorize
from app.reporting.models import ReportInput
from app.reporting.pdf_report import render_pdf
from app.reporting.spreadsheet import render_workbook

router = APIRouter(prefix="/reports")

FORMATS = {
    "pdf": (render_pdf, "application/pdf"),
    "xlsx": (render_workbook, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
}


@router.post("/{format}")
async def report(format: Literal["pdf", "xlsx"], request: Request):
    authorize(request)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 128 * 1024**2:
            raise HTTPException(413, "REPORT_TOO_LARGE")
        data.extend(chunk)
    try:
        body = ReportInput.model_validate_json(data)
    except ValidationError:
        raise HTTPException(422, "INVALID_REPORT_INPUT") from None
    create, mime = FORMATS[format]
    return Response(await run_in_threadpool(create, body), media_type=mime)
