import os
from datetime import datetime, timezone
from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from dependency_engine.repository_graph import (
    MAX_ARCHIVE_BYTES,
    MAX_REPOSITORY_SOURCE_BYTES,
    MAX_SOURCE_BYTES,
    MAX_SOURCE_FILES,
    read_repository_archive,
    read_repository_source_map,
)
from git_analyzer.commit_analysis import analyze_commit

app = FastAPI(
    title="VEYQORA Analysis Engine",
    description="Structural code-change analysis and a data-gated CI/check failure baseline.",
    version="0.1.0",
)

MAX_PATCH_BYTES = 2 * 1024 * 1024


class ChangedFile(BaseModel):
    path: str = Field(min_length=1, max_length=1000)
    previousPath: str | None = Field(default=None, max_length=1000)
    status: str = Field(min_length=1, max_length=30)
    additions: int = Field(default=0, ge=0)
    deletions: int = Field(default=0, ge=0)
    patch: str | None = Field(default=None, max_length=MAX_PATCH_BYTES)


class RiskHistoryFile(BaseModel):
    path: str = Field(min_length=1, max_length=1000)
    previousPath: str | None = Field(default=None, max_length=1000)
    status: str = Field(min_length=1, max_length=30)
    additions: int = Field(default=0, ge=0)
    deletions: int = Field(default=0, ge=0)


class HistoricalCommit(BaseModel):
    commitSha: str = Field(pattern=r"^[\da-fA-F]{7,64}$")
    files: list[RiskHistoryFile] = Field(min_length=1, max_length=300)
    outcome: Literal["ci_pass", "ci_failure"]


class CommitAnalysisRequest(BaseModel):
    commitSha: str = Field(pattern=r"^[\da-fA-F]{7,64}$")
    files: list[ChangedFile] = Field(max_length=300)
    filesTruncated: bool = False
    headArchiveBase64: str | None = Field(default=None, max_length=(MAX_ARCHIVE_BYTES * 4 // 3) + 8)
    headSourcesBase64: str | None = Field(default=None, max_length=(MAX_ARCHIVE_BYTES * 4 // 3) + 8)
    baseFiles: dict[str, str] = Field(default_factory=dict, max_length=300)
    historicalCommits: list[HistoricalCommit] = Field(default_factory=list, max_length=50)
    commitMessage: str | None = Field(default=None, max_length=5000)
    repositoryWarnings: list[str] = Field(default_factory=list, max_length=50)


class PreCommitAnalysisRequest(CommitAnalysisRequest):
    baseCommitSha: str = Field(pattern=r"^[\da-fA-F]{7,64}$")
    headCommitSha: str = Field(pattern=r"^[\da-fA-F]{7,64}$")
    snapshotId: str = Field(pattern=r"^[\da-fA-F]{64}$")
    branch: str = Field(min_length=1, max_length=255)


def _validate_source_inputs(request: CommitAnalysisRequest) -> tuple[dict[str, str] | None, list[str]]:
    patch_bytes = sum(len(file.patch.encode("utf-8")) for file in request.files if file.patch)
    if patch_bytes > MAX_PATCH_BYTES:
        raise HTTPException(status_code=413, detail="Commit patches exceed the 2 MB analysis limit.")

    base_file_bytes = sum(len(content.encode("utf-8")) for content in request.baseFiles.values())
    if base_file_bytes > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Previous source files exceed the 5 MB analysis limit.")
    if any(len(content.encode("utf-8")) > MAX_SOURCE_BYTES for content in request.baseFiles.values()):
        raise HTTPException(status_code=413, detail="A previous source file exceeds the 1 MB analysis limit.")
    if any(
        not path or len(path) > 1000 or path.startswith(("/", "\\"))
        or ".." in path.replace("\\", "/").split("/")
        for path in request.baseFiles
    ):
        raise HTTPException(status_code=400, detail="Previous source file paths must be repository-relative.")

    if request.headArchiveBase64 is not None and request.headSourcesBase64 is not None:
        raise HTTPException(status_code=400, detail="Provide either a repository archive or a source map, not both.")

    if request.headSourcesBase64 is not None:
        try:
            return read_repository_source_map(request.headSourcesBase64)
        except ValueError as error:
            status_code = 413 if "limit" in str(error).lower() else 400
            raise HTTPException(status_code=status_code, detail=str(error)) from error

    if request.headArchiveBase64 is not None:
        try:
            sources, warnings = read_repository_archive(request.headArchiveBase64)
        except ValueError as error:
            status_code = 413 if "limit" in str(error).lower() else 400
            raise HTTPException(status_code=status_code, detail=str(error)) from error
        if len(sources) > MAX_SOURCE_FILES:
            raise HTTPException(status_code=413, detail="Repository source snapshot exceeds the 5,000-file safety limit.")
        if sum(len(content.encode("utf-8")) for content in sources.values()) > MAX_REPOSITORY_SOURCE_BYTES:
            raise HTTPException(status_code=413, detail="Repository source snapshot exceeds the 50 MB content limit.")
        return sources, warnings

    return None, []


def _analyze_request(request: CommitAnalysisRequest, head_sources=None, source_warnings=None) -> dict:
    repository_warnings = [*request.repositoryWarnings, *(source_warnings or [])]
    return analyze_commit(
        request.commitSha,
        [file.model_dump() for file in request.files],
        request.filesTruncated,
        head_sources=head_sources,
        base_sources=request.baseFiles,
        repository_warnings=repository_warnings,
        commit_message=request.commitMessage,
        historical_commits=[
            {
                **example.model_dump(),
                "files": [file.model_dump() for file in example.files],
            }
            for example in request.historicalCommits
        ],
    )


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "service": "veyqora-analysis-engine",
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/analyze/commit")
def analyze_commit_request(request: CommitAnalysisRequest) -> dict:
    head_sources, source_warnings = _validate_source_inputs(request)
    return _analyze_request(request, head_sources, source_warnings)


@app.post("/analyze/precommit")
def analyze_precommit_request(request: PreCommitAnalysisRequest) -> dict:
    if request.commitSha.lower() != request.baseCommitSha.lower():
        raise HTTPException(status_code=400, detail="Commit SHA must match the selected pre-commit base.")
    if request.headArchiveBase64 is not None or request.headSourcesBase64 is None:
        raise HTTPException(status_code=400, detail="Pre-commit analysis requires a bounded source-map snapshot.")

    head_sources, source_warnings = _validate_source_inputs(request)
    analysis = _analyze_request(request, head_sources, source_warnings)
    return {
        **analysis,
        "analysisType": "precommit",
        "snapshotId": request.snapshotId,
        "baseCommitSha": request.baseCommitSha,
        "headCommitSha": request.headCommitSha,
        "branch": request.branch,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=True,
    )
