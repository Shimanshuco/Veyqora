from dependency_engine.commit_dependencies import analyze_commit_dependencies
from prediction_engine.risk_predictor import predict_risk


_ANALYSIS_LIMITATIONS = [
    "Impact paths are structural estimates from imports, not guaranteed failures; the separately gated ML score is an uncalibrated completed-CI/check-failure estimate.",
    "Only JavaScript, TypeScript, Python, and Java source files are parsed; other languages and generated/vendor directories are excluded.",
    "TypeScript aliases are read from tsconfig.json and jsconfig.json; inherited configurations, bundler aliases, and package export maps are not evaluated.",
    "Dynamic imports with non-literal targets, runtime reflection, call graphs, and test outcomes are not evaluated.",
    "API endpoint changes are detected for static Express-style JavaScript/TypeScript route calls; framework annotations and dynamic route paths are not evaluated.",
    "Function usage findings are lexical references within parsed declarations, not type-checked call-graph proof.",
    "Repository snapshots are bounded to 20 MB compressed, 50 MB of source, 5,000 files, and 1 MB per file; previous versions are capped at 5 MB total.",
    "Historical source code is not structurally scanned; changed files are compared with their first parent, while historical CI/check outcomes are used only as model labels.",
]


def analyze_commit(
    commit_sha: str,
    files: list[dict],
    files_truncated: bool = False,
    head_sources: dict[str, str] | None = None,
    base_sources: dict[str, str] | None = None,
    repository_warnings: list[str] | None = None,
    commit_message: str | None = None,
    historical_commits: list[dict] | None = None,
) -> dict:
    dependencies = analyze_commit_dependencies(
        files,
        head_sources=head_sources,
        base_sources=base_sources,
        repository_warnings=repository_warnings,
    )
    warnings = dependencies["warnings"]
    if files_truncated:
        warnings.append(
            "GitHub returned its 300-file commit detail limit; additional changed files may be omitted.",
        )
    risk_prediction = predict_risk(files, historical_commits or [])
    result = {
        "commitSha": commit_sha,
        "summary": dependencies["summary"],
        "files": dependencies["files"],
        "dependencies": dependencies["dependencies"],
        "warnings": warnings,
        "isRiskPrediction": risk_prediction["status"] == "evaluated",
        "riskPrediction": risk_prediction,
    }
    if commit_message is not None:
        result["commitSummary"] = commit_message.splitlines()[0][:500]
    if head_sources is not None:
        result["analysisLimitations"] = _ANALYSIS_LIMITATIONS
    return result
