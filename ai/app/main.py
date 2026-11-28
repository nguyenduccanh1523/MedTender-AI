from fastapi import FastAPI

from app.api.routes import extraction, health, matching, parse, reports

app = FastAPI(
    title="MedTender AI Internal Service",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.include_router(health.router, prefix="/internal/v1")

app.include_router(parse.router, prefix="/internal/v1")

app.include_router(extraction.router, prefix="/internal/v1")

app.include_router(matching.router, prefix="/internal/v1")

app.include_router(reports.router, prefix="/internal/v1")
