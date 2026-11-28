from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from app.api.routes.parse import authorize
from app.pipelines.matching.engine import match_batch
from app.pipelines.matching.models import Batch, BatchResult

router = APIRouter(prefix="/matching")


@router.post("/evaluate", response_model=BatchResult)
async def evaluate(request: Request) -> BatchResult:
    authorize(request)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 8 * 1024**2:
            raise HTTPException(413, "INPUT_LIMIT")
        data.extend(chunk)
    try:
        body = Batch.model_validate_json(data)
        return await run_in_threadpool(match_batch, body)
    except (ValidationError, ValueError):
        raise HTTPException(422, "INVALID_MATCH_INPUT") from None
