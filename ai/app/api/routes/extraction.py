from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from app.api.routes.parse import authorize
from app.pipelines.requirements.extract import ExtractInput, ExtractionResult, extract

router = APIRouter(prefix="/requirements")


@router.post("/extract", response_model=ExtractionResult)
async def extract_requirements(request: Request):
    authorize(request)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 12 * 1024**2:
            raise HTTPException(413, "INPUT_LIMIT")
        data.extend(chunk)
    try:
        body = ExtractInput.model_validate_json(data)
    except ValidationError:
        raise HTTPException(422, "INVALID_REQUIREMENT_INPUT") from None
    return await run_in_threadpool(extract, body)
