import asyncio
import json
import os
import secrets
import signal
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import APIRouter, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool

from app.pipelines.documents.models import FORMATS, ParseResult

router = APIRouter(prefix="/documents")
slots = asyncio.Semaphore(1)


def authorize(request: Request):
    token = os.environ.get("DOCUMENT_PARSER_TOKEN", "")
    if len(token) < 32:
        raise HTTPException(503, "PARSER_UNAVAILABLE")
    expected = f"Bearer {token}".encode()
    if not secrets.compare_digest(request.headers.get("Authorization", "").encode(), expected):
        raise HTTPException(401, "UNAUTHORIZED")


async def run_parser(request: Request, page_index: int | None = None):
    authorize(request)
    media = request.headers.get("Content-Type", "").split(";")[0]
    if media not in FORMATS or (page_index is not None and media != "application/pdf"):
        raise HTTPException(415, "FORMAT_MISMATCH")

    try:
        await asyncio.wait_for(slots.acquire(), timeout=2)
    except TimeoutError:
        raise HTTPException(503, "PARSER_BUSY") from None

    try:
        file_format, size_limit = FORMATS[media]
        with TemporaryDirectory(prefix="medtender-parse-") as directory:
            source = Path(directory) / f"upload.{file_format}"
            output = Path(directory) / "result"
            amount = 0
            with source.open("wb") as file:
                async for data in request.stream():
                    amount += len(data)
                    if amount > size_limit:
                        raise HTTPException(413, "FILE_LIMIT")
                    await run_in_threadpool(file.write, data)
            if not amount:
                raise HTTPException(422, "INVALID_DOCUMENT")

            operation = "parse" if page_index is None else "render"
            argument = file_format if page_index is None else str(page_index)
            env = {key: os.environ[key] for key in ("PATH", "OCR_LANGS", "TESSDATA_PREFIX") if key in os.environ}
            env["OMP_THREAD_LIMIT"] = "1"
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "app.pipelines.documents.process", operation,
                str(source), str(output), argument, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, env=env, start_new_session=True,
            )
            try:
                stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=100)
            except TimeoutError:
                raise HTTPException(422, "PROCESSING_LIMIT") from None
            finally:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                await proc.wait()
            if proc.returncode:
                try:
                    code = json.loads(stdout)["code"]
                except (ValueError, KeyError):
                    code = "PROCESSING_LIMIT"
                raise HTTPException(503 if code == "OCR_UNAVAILABLE" else 422, code)
            if output.stat().st_size > 16 * 1024**2:
                raise HTTPException(422, "OUTPUT_LIMIT")
            return await run_in_threadpool(output.read_bytes)
    finally:
        slots.release()


@router.post("/parse", response_model=ParseResult)
async def parse_document(request: Request):
    data = await run_parser(request)
    return ParseResult.model_validate_json(data)


@router.post("/pdf-pages/{page_index}")
async def pdf_page(page_index: int, request: Request):
    if not 0 <= page_index < 200:
        raise HTTPException(404, "INVALID_PAGE")
    data = await run_parser(request, page_index)
    return Response(data, media_type="image/png")
