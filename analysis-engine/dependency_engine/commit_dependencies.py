import posixpath
import re

from ast_parser.source_parser import language_for_path
from dependency_engine.repository_graph import analyze_repository_graph


_JS_IMPORT_PATTERN = re.compile(
    r"""^\s*(?:import\s+(?:.+?\s+from\s+)?|export\s+.+?\s+from\s+|"""
    r"""(?:const|let|var)\s+.*?=\s*require\(\s*|require\(\s*|.*?\bimport\(\s*)"""
    r"""['"]([^'"]+)['"]"""
)
_PYTHON_IMPORT_PATTERN = re.compile(
    r"^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.]+))"
)
_JAVA_IMPORT_PATTERN = re.compile(r"^\s*import\s+(?:static\s+)?([\w.*]+)\s*;")
_PACKAGE_SECTION_PATTERN = re.compile(
    r'^\s*"(dependencies|devDependencies|optionalDependencies|peerDependencies)"\s*:\s*\{',
)
_PACKAGE_ENTRY_PATTERN = re.compile(r'^\s*"([^"]+)"\s*:\s*"([^"]+)"')
_REQUIREMENT_PATTERN = re.compile(
    r"^\s*([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(?:==|~=|>=|<=|!=|>|<)\s*([^\s;]+)",
)
_JS_EXTENSIONS = (".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx")


def _language_for(path: str) -> str | None:
    extension = posixpath.splitext(path)[1].lower()
    if extension in {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"}:
        return "javascript"
    if extension == ".py":
        return "python"
    if extension == ".java":
        return "java"
    return None


def _module_target(source_path: str, specifier: str, language: str, changed_paths: set[str]) -> str | None:
    if language == "python":
        level = len(specifier) - len(specifier.lstrip("."))
        module = specifier[level:]
        base_directory = posixpath.dirname(source_path)
        for _ in range(max(level - 1, 0)):
            base_directory = posixpath.dirname(base_directory)
        base_path = posixpath.normpath(
            posixpath.join(base_directory, module.replace(".", "/")) if module else base_directory,
        )
        candidates = [base_path, f"{base_path}.py", posixpath.join(base_path, "__init__.py")]
    else:
        if not specifier.startswith((".", "/")):
            return None
        base_path = (
            posixpath.normpath(specifier.lstrip("/"))
            if specifier.startswith("/")
            else posixpath.normpath(posixpath.join(posixpath.dirname(source_path), specifier))
        )
        candidates = [base_path]
        if not posixpath.splitext(base_path)[1]:
            candidates.extend(f"{base_path}{extension}" for extension in _JS_EXTENSIONS)
            candidates.extend(posixpath.join(base_path, f"index{extension}") for extension in _JS_EXTENSIONS)

    return next((candidate for candidate in candidates if candidate in changed_paths), None)


def _imports_for_patch(path: str, patch: str | None) -> list[dict[str, str]]:
    language = _language_for(path)
    if not language or not patch:
        return []

    imports: dict[tuple[str, str], str] = {}
    for patch_line in patch.splitlines():
        if not patch_line or patch_line[0] not in "+-":
            continue
        if patch_line.startswith(("+++", "---")):
            continue

        action = "added" if patch_line[0] == "+" else "removed"
        line = patch_line[1:]
        if language == "javascript":
            match = _JS_IMPORT_PATTERN.search(line)
            specifier = match.group(1) if match else None
        elif language == "python":
            match = _PYTHON_IMPORT_PATTERN.search(line)
            specifier = (match.group(1) or match.group(2)) if match else None
        else:
            match = _JAVA_IMPORT_PATTERN.search(line)
            specifier = match.group(1) if match else None

        if specifier:
            imports[(action, specifier)] = language

    return [
        {"action": action, "specifier": specifier, "language": language}
        for (action, specifier), language in sorted(imports.items())
    ]


def _manifest_changes(path: str, patch: str | None) -> list[dict[str, str]]:
    if not patch:
        return []

    filename = posixpath.basename(path).lower()
    changes: dict[tuple[str, str, str], dict[str, str]] = {}
    section = None
    section_indent = 0

    for patch_line in patch.splitlines():
        if not patch_line or patch_line[0] not in "+- ":
            continue
        if patch_line.startswith(("+++", "---")):
            continue

        marker = patch_line[0]
        line = patch_line[1:]
        if filename == "package.json":
            section_match = _PACKAGE_SECTION_PATTERN.match(line)
            if section_match:
                section = section_match.group(1)
                section_indent = len(line) - len(line.lstrip())
                continue
            if section and line.lstrip().startswith("}") and len(line) - len(line.lstrip()) <= section_indent:
                section = None
                continue
            if marker not in "+-" or section is None:
                continue
            entry_match = _PACKAGE_ENTRY_PATTERN.match(line)
            if entry_match:
                name, version = entry_match.groups()
                changes[(marker, name, version)] = {
                    "action": "added" if marker == "+" else "removed",
                    "specifier": name,
                    "version": version,
                }
        elif filename == "requirements.txt" and marker in "+-":
            requirement_match = _REQUIREMENT_PATTERN.match(line)
            if requirement_match:
                name, version = requirement_match.groups()
                changes[(marker, name, version)] = {
                    "action": "added" if marker == "+" else "removed",
                    "specifier": name,
                    "version": version,
                }

    return [
        {
            "action": change["action"],
            "specifier": change["specifier"],
            "version": change["version"],
            "kind": "package-manifest",
        }
        for (_, _, _), change in sorted(changes.items())
    ]


def _analyze_repository_commit(
    files: list[dict],
    head_sources: dict[str, str],
    base_sources: dict[str, str],
    repository_warnings: list[str] | None,
) -> dict:
    graph = analyze_repository_graph(files, head_sources, base_sources)
    records_by_path = {record["path"]: record for record in graph["changedRecords"]}
    analyzed_files = []
    dependency_changes = list(graph["dependencyChanges"])
    manifest_paths = []
    languages = set()
    unavailable_patch_count = 0

    for file in files:
        path = posixpath.normpath(file["path"].replace("\\", "/"))
        language = language_for_path(path)
        if language:
            languages.add(language)
        if not file.get("patch"):
            unavailable_patch_count += 1

        is_manifest = posixpath.basename(path).lower() in {
            "package.json",
            "package-lock.json",
            "npm-shrinkwrap.json",
            "requirements.txt",
            "pyproject.toml",
            "pipfile",
            "pom.xml",
            "build.gradle",
            "build.gradle.kts",
        }
        if is_manifest:
            manifest_paths.append(path)
            for change in _manifest_changes(path, file.get("patch")):
                dependency_changes.append({
                    "sourceFile": path,
                    **change,
                })

        record = records_by_path.get(path, {})
        file_dependencies = [
            change for change in dependency_changes
            if change["sourceFile"] == path
        ]
        analyzed_files.append({
            "path": path,
            "previousPath": record.get("previousPath"),
            "status": file.get("status", "modified"),
            "additions": file.get("additions", 0),
            "deletions": file.get("deletions", 0),
            "language": language or "other",
            "dependencies": file_dependencies,
            "importChanges": record.get("importChanges", []),
            "structureChanges": record.get("structureChanges", []),
            "exportChanges": record.get("exportChanges", []),
            "endpointChanges": record.get("endpointChanges", []),
            "patchAvailable": bool(file.get("patch")),
            "isDependencyManifest": is_manifest,
        })

    changed_source_paths = {file["path"] for file in analyzed_files if file["language"] != "other"}
    changed_links = []
    for edge in graph["edges"]:
        if edge["sourceFile"] not in changed_source_paths:
            continue
        changed_links.append({
            "sourceFile": edge["sourceFile"],
            "targetFile": edge["targetFile"],
            "action": "present",
            "specifier": edge["specifier"],
            "items": edge["items"],
            "line": edge["line"],
        })

    warnings = list(repository_warnings or [])
    warnings.extend(graph["warnings"])
    if unavailable_patch_count:
        warnings.append(
            f"GitHub did not provide text patches for {unavailable_patch_count} changed file(s); "
            "AST comparisons use repository snapshots where available."
        )
    warnings = list(dict.fromkeys(warnings))
    summary = {
        "changedFileCount": len(analyzed_files),
        "dependencyChangeCount": len(dependency_changes),
        "internalLinkCount": len(changed_links),
        "dependencyManifestCount": len(manifest_paths),
        "languages": sorted(languages),
        "repositoryFileCount": graph["repositorySummary"]["sourceFileCount"],
        "dependencyEdgeCount": graph["repositorySummary"]["dependencyEdgeCount"],
        "directAffectedFileCount": len(graph["directAffectedFiles"]),
        "indirectAffectedFileCount": len(graph["indirectAffectedFiles"]),
        "potentiallyUnaffectedFileCount": graph["potentiallyUnaffected"]["count"],
        "dynamicImportCount": len(graph["dynamicImports"]),
        "unresolvedImportCount": len(graph["unresolvedImports"]),
    }

    return {
        "files": analyzed_files,
        "dependencies": {
            "changes": dependency_changes,
            "links": changed_links,
            "manifests": sorted(manifest_paths),
            "directAffectedFiles": graph["directAffectedFiles"],
            "indirectAffectedFiles": graph["indirectAffectedFiles"],
            "potentiallyUnaffected": graph["potentiallyUnaffected"],
            "referencedModules": graph["referencedModules"],
            "potentiallyAffectedFunctions": graph["potentiallyAffectedFunctions"],
            "impactGraph": graph["impactGraph"],
            "unresolvedImports": graph["unresolvedImports"],
            "dynamicImports": graph["dynamicImports"],
            "repositoryGraph": graph["repositorySummary"],
        },
        "summary": summary,
        "warnings": warnings,
    }


def analyze_commit_dependencies(
    files: list[dict],
    head_sources: dict[str, str] | None = None,
    base_sources: dict[str, str] | None = None,
    repository_warnings: list[str] | None = None,
) -> dict:
    if head_sources is not None:
        return _analyze_repository_commit(
            files,
            head_sources,
            base_sources or {},
            repository_warnings,
        )

    changed_paths = {
        posixpath.normpath(file["path"].replace("\\", "/"))
        for file in files
    }
    analyzed_files = []
    dependency_changes = []
    dependency_links = []
    languages = set()
    unavailable_patch_count = 0
    manifest_paths = []

    for file in files:
        path = posixpath.normpath(file["path"].replace("\\", "/"))
        language = _language_for(path)
        if language:
            languages.add(language)
        if not file.get("patch"):
            unavailable_patch_count += 1

        imports = _imports_for_patch(path, file.get("patch"))
        file_dependencies = []
        for imported in imports:
            target = _module_target(path, imported["specifier"], imported["language"], changed_paths)
            kind = "internal-module" if target else "package-or-external"
            dependency = {
                "sourceFile": path,
                "specifier": imported["specifier"],
                "action": imported["action"],
                "kind": kind,
            }
            if target:
                dependency["targetFile"] = target
                dependency_links.append({
                    "sourceFile": path,
                    "targetFile": target,
                    "action": imported["action"],
                })
            dependency_changes.append(dependency)
            file_dependencies.append(dependency)

        is_manifest = posixpath.basename(path).lower() in {
            "package.json",
            "package-lock.json",
            "npm-shrinkwrap.json",
            "requirements.txt",
            "pyproject.toml",
            "pipfile",
            "pom.xml",
            "build.gradle",
            "build.gradle.kts",
        }
        if is_manifest:
            manifest_paths.append(path)
            for change in _manifest_changes(path, file.get("patch")):
                dependency_changes.append({
                    "sourceFile": path,
                    **change,
                })

        analyzed_files.append({
            "path": path,
            "status": file.get("status", "modified"),
            "additions": file.get("additions", 0),
            "deletions": file.get("deletions", 0),
            "language": language or "other",
            "dependencies": file_dependencies,
            "patchAvailable": bool(file.get("patch")),
            "isDependencyManifest": is_manifest,
        })

    warnings = [
        "Dependency findings come from imports added or removed in available text patches.",
        "Internal dependency links are limited to files changed in this commit; unchanged dependents are not included.",
        "This is structural analysis only and does not predict failures or assign a risk score.",
    ]
    if unavailable_patch_count:
        warnings.append(
            f"GitHub did not provide text patches for {unavailable_patch_count} changed file(s); "
            "those files could not be inspected for imports."
        )

    return {
        "files": analyzed_files,
        "dependencies": {
            "changes": dependency_changes,
            "links": dependency_links,
            "manifests": sorted(manifest_paths),
        },
        "summary": {
            "changedFileCount": len(analyzed_files),
            "dependencyChangeCount": len(dependency_changes),
            "internalLinkCount": len(dependency_links),
            "dependencyManifestCount": len(manifest_paths),
            "languages": sorted(languages),
        },
        "warnings": warnings,
    }
