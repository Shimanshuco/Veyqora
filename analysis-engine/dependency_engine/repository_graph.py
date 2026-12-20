import base64
import binascii
import gzip
import io
import json
import posixpath
import re
import tarfile
from collections import defaultdict, deque

from ast_parser.source_parser import language_for_path, parse_source


MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
MAX_SOURCE_BYTES = 1024 * 1024
MAX_REPOSITORY_SOURCE_BYTES = 50 * 1024 * 1024
MAX_SOURCE_FILES = 5000
MAX_ARCHIVE_ENTRIES = 100000
MAX_SOURCE_MAP_JSON_BYTES = 100 * 1024 * 1024
MAX_IMPACT_NODES = 150
MAX_UNAFFECTED_FILES = 50
_SKIPPED_DIRECTORIES = {
    ".git",
    ".next",
    ".venv",
    "__pycache__",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "out",
    "target",
    "vendor",
    "venv",
}
_JS_EXTENSIONS = (".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx")
_PYTHON_EXTENSIONS = (".py",)
_JAVA_EXTENSIONS = (".java",)
_SENSITIVE_SOURCE_NAMES = {
    ".npmrc",
    "credentials",
    "id_rsa",
}
_SENSITIVE_SOURCE_SUFFIXES = (".key", ".pem", ".p12", ".pfx")


def read_repository_archive(encoded_archive: str) -> tuple[dict[str, str], list[str]]:
    if len(encoded_archive) > (MAX_ARCHIVE_BYTES * 4 // 3) + 8:
        raise ValueError("Repository source archive exceeds the 20 MB compressed-size limit.")
    try:
        archive_bytes = base64.b64decode(encoded_archive, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("Repository source archive is not valid base64.") from error
    if len(archive_bytes) > MAX_ARCHIVE_BYTES:
        raise ValueError("Repository source archive exceeds the 20 MB compressed-size limit.")

    sources = {}
    warnings = []
    root_prefix = None
    total_source_bytes = 0
    entry_count = 0

    try:
        with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r|gz") as archive:
            for member in archive:
                entry_count += 1
                if entry_count > MAX_ARCHIVE_ENTRIES:
                    warnings.append("Repository scan stopped at the 100,000-entry archive safety limit.")
                    break
                member_path = member.name.replace("\\", "/").lstrip("/")
                if not member_path or member_path == ".":
                    continue
                if root_prefix is None:
                    first_part, separator, remainder = member_path.partition("/")
                    if member.isdir() and not separator:
                        root_prefix = first_part
                        continue
                    if separator and remainder:
                        root_prefix = first_part
                if root_prefix and member_path.startswith(f"{root_prefix}/"):
                    member_path = member_path[len(root_prefix) + 1:]
                normalized_path = posixpath.normpath(member_path)
                if (
                    normalized_path in {"", ".", ".."}
                    or normalized_path.startswith("../")
                    or normalized_path.startswith("/")
                ):
                    continue
                if not member.isfile() or (
                    not language_for_path(normalized_path)
                    and posixpath.basename(normalized_path).lower() not in {"tsconfig.json", "jsconfig.json"}
                ):
                    continue
                if any(part.lower() in _SKIPPED_DIRECTORIES for part in normalized_path.split("/")):
                    continue
                if posixpath.basename(normalized_path).lower().endswith(".min.js"):
                    continue
                if member.size > MAX_SOURCE_BYTES:
                    warnings.append(
                        f"Skipped {normalized_path}: source file exceeds the 1 MB per-file analysis limit."
                    )
                    continue
                if len(sources) >= MAX_SOURCE_FILES:
                    warnings.append("Repository scan stopped at the 5,000-source-file safety limit.")
                    break
                if total_source_bytes + member.size > MAX_REPOSITORY_SOURCE_BYTES:
                    warnings.append("Repository scan stopped at the 50 MB source-content safety limit.")
                    break
                content_stream = archive.extractfile(member)
                if content_stream is None:
                    continue
                content = content_stream.read(member.size + 1)
                if len(content) != member.size:
                    warnings.append(f"Skipped {normalized_path}: archive entry length did not match its header.")
                    continue
                sources[normalized_path] = content.decode("utf-8-sig", errors="replace")
                total_source_bytes += len(content)
    except (OSError, tarfile.TarError, EOFError) as error:
        raise ValueError("Repository source archive could not be read as a gzip tar archive.") from error

    return sources, warnings


def read_repository_source_map(encoded_source_map: str) -> tuple[dict[str, str], list[str]]:
    if len(encoded_source_map) > (MAX_ARCHIVE_BYTES * 4 // 3) + 8:
        raise ValueError("Repository source snapshot exceeds the 20 MB compressed-size limit.")
    try:
        compressed = base64.b64decode(encoded_source_map, validate=True)
        with gzip.GzipFile(fileobj=io.BytesIO(compressed), mode="rb") as source_stream:
            encoded_sources = source_stream.read(MAX_SOURCE_MAP_JSON_BYTES + 1)
    except (binascii.Error, EOFError, OSError, ValueError) as error:
        raise ValueError("Repository source snapshot is not valid gzip-compressed JSON.") from error
    if len(compressed) > MAX_ARCHIVE_BYTES:
        raise ValueError("Repository source snapshot exceeds the 20 MB compressed-size limit.")
    if len(encoded_sources) > MAX_SOURCE_MAP_JSON_BYTES:
        raise ValueError("Repository source snapshot exceeds the decompressed-size limit.")
    try:
        source_map = json.loads(encoded_sources)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("Repository source snapshot does not contain valid JSON.") from error
    if not isinstance(source_map, dict):
        raise ValueError("Repository source snapshot must be an object of repository-relative files.")
    if len(source_map) > MAX_SOURCE_FILES:
        raise ValueError("Repository source snapshot exceeds the 5,000-file safety limit.")

    sources = {}
    warnings = []
    total_source_bytes = 0
    for path, content in source_map.items():
        if (
            not isinstance(path, str)
            or not path
            or len(path) > 1000
            or "\x00" in path
            or path.startswith(("/", "\\"))
            or re.match(r"^[A-Za-z]:", path)
        ):
            raise ValueError("Repository source paths must be repository-relative.")
        normalized_path = posixpath.normpath(path.replace("\\", "/"))
        if (
            normalized_path in {"", ".", ".."}
            or normalized_path.startswith("../")
            or normalized_path.startswith("/")
            or any(part.lower() in _SKIPPED_DIRECTORIES for part in normalized_path.split("/"))
        ):
            raise ValueError("Repository source paths must be repository-relative and outside excluded directories.")
        if not isinstance(content, str):
            raise ValueError(f"Repository source content for {normalized_path} must be text.")

        filename = posixpath.basename(normalized_path).lower()
        if filename.startswith(".env") or filename in _SENSITIVE_SOURCE_NAMES:
            warnings.append(f"Skipped sensitive configuration file {normalized_path}.")
            continue
        if filename.endswith(_SENSITIVE_SOURCE_SUFFIXES):
            warnings.append(f"Skipped sensitive key file {normalized_path}.")
            continue
        if (
            not language_for_path(normalized_path)
            and filename not in {"tsconfig.json", "jsconfig.json"}
        ) or filename.endswith(".min.js"):
            continue

        content_bytes = content.encode("utf-8")
        if len(content_bytes) > MAX_SOURCE_BYTES:
            warnings.append(
                f"Skipped {normalized_path}: source file exceeds the 1 MB per-file analysis limit."
            )
            continue
        if total_source_bytes + len(content_bytes) > MAX_REPOSITORY_SOURCE_BYTES:
            warnings.append("Repository scan stopped at the 50 MB source-content safety limit.")
            break
        sources[normalized_path] = content
        total_source_bytes += len(content_bytes)

    return sources, warnings


def _strip_jsonc_comments(source: str) -> str:
    output = []
    index = 0
    in_string = False
    escaped = False
    while index < len(source):
        char = source[index]
        next_char = source[index + 1] if index + 1 < len(source) else ""
        if in_string:
            output.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
            output.append(char)
        elif char == "/" and next_char == "/":
            while index < len(source) and source[index] not in "\r\n":
                index += 1
            continue
        elif char == "/" and next_char == "*":
            index += 2
            while index + 1 < len(source) and source[index:index + 2] != "*/":
                if source[index] in "\r\n":
                    output.append(source[index])
                index += 1
            index += 1
        else:
            output.append(char)
        index += 1

    without_comments = "".join(output)
    output = []
    index = 0
    in_string = False
    escaped = False
    while index < len(without_comments):
        char = without_comments[index]
        if in_string:
            output.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
            output.append(char)
        elif char == ",":
            lookahead = index + 1
            while lookahead < len(without_comments) and without_comments[lookahead].isspace():
                lookahead += 1
            if lookahead < len(without_comments) and without_comments[lookahead] in "}]":
                index += 1
                continue
            output.append(char)
        else:
            output.append(char)
        index += 1
    return "".join(output)


def _typescript_configurations(files: dict[str, str]) -> tuple[list[dict], list[str]]:
    configurations = []
    warnings = []
    for path, content in files.items():
        if posixpath.basename(path).lower() not in {"tsconfig.json", "jsconfig.json"}:
            continue
        try:
            config = json.loads(_strip_jsonc_comments(content))
        except json.JSONDecodeError:
            warnings.append(f"Could not read path aliases from {path}; its JSONC configuration is invalid.")
            continue
        options = config.get("compilerOptions", {}) if isinstance(config, dict) else {}
        if not isinstance(options, dict):
            continue
        config_directory = posixpath.dirname(path)
        base_url = options.get("baseUrl", ".")
        base_directory = posixpath.normpath(posixpath.join(config_directory, base_url))
        configured_paths = options.get("paths", {})
        paths = []
        if isinstance(configured_paths, dict):
            for pattern, targets in configured_paths.items():
                if not isinstance(pattern, str):
                    continue
                if isinstance(targets, str):
                    targets = [targets]
                if not isinstance(targets, list):
                    continue
                valid_targets = [target for target in targets if isinstance(target, str)]
                paths.append((pattern, valid_targets))
        configurations.append({
            "directory": config_directory,
            "baseDirectory": base_directory,
            "paths": paths,
            "hasBaseUrl": "baseUrl" in options,
        })
    return configurations, warnings


def _matching_aliases(source_path: str, specifier: str, configurations: list[dict]) -> list[str]:
    applicable = [
        config for config in configurations
        if config["directory"] == ""
        or source_path.startswith(f'{config["directory"]}/')
        or source_path == config["directory"]
    ]
    applicable.sort(key=lambda config: len(config["directory"]), reverse=True)
    candidates = []
    for config in applicable:
        for pattern, targets in config["paths"]:
            if "*" in pattern:
                prefix, suffix = pattern.split("*", 1)
                if not specifier.startswith(prefix) or not specifier.endswith(suffix):
                    continue
                wildcard = specifier[len(prefix):len(specifier) - len(suffix) if suffix else None]
            elif pattern == specifier:
                wildcard = ""
            else:
                continue
            for target in targets:
                target_path = target.replace("*", wildcard)
                candidates.append(posixpath.normpath(posixpath.join(config["baseDirectory"], target_path)))
        if not candidates and config["hasBaseUrl"]:
            candidates.append(posixpath.normpath(posixpath.join(config["baseDirectory"], specifier)))
        if candidates:
            break
    return candidates


def _source_candidates(base_path: str, language: str) -> list[str]:
    normalized = posixpath.normpath(base_path)
    if normalized in {"", ".", ".."} or normalized.startswith("../") or normalized.startswith("/"):
        return []
    extensions = (
        _JS_EXTENSIONS if language in {"javascript", "typescript", "tsx"}
        else _PYTHON_EXTENSIONS if language == "python"
        else _JAVA_EXTENSIONS
    )
    candidates = [normalized]
    extension = posixpath.splitext(normalized)[1].lower()
    if extension:
        if language in {"javascript", "typescript", "tsx"} and extension in {".js", ".jsx", ".mjs", ".cjs"}:
            stem = normalized[:-len(extension)]
            candidates.extend(f"{stem}{candidate_extension}" for candidate_extension in _JS_EXTENSIONS)
    else:
        candidates.extend(f"{normalized}{candidate_extension}" for candidate_extension in extensions)
        candidates.extend(posixpath.join(normalized, f"index{candidate_extension}") for candidate_extension in extensions)
        if language == "python":
            candidates.append(posixpath.join(normalized, "__init__.py"))
    return list(dict.fromkeys(candidates))


def _resolve_import(
    source_path: str,
    imported: dict,
    file_paths: set[str],
    changed_paths: set[str],
    configurations: list[dict],
) -> tuple[str | None, str | None]:
    specifier = imported.get("specifier")
    if not specifier:
        return None, "dynamic import expression is not a string literal"
    language = language_for_path(source_path)
    if language is None:
        return None, "unsupported source language"

    bases = []
    if language == "python":
        level = len(specifier) - len(specifier.lstrip("."))
        module = specifier[level:]
        if level:
            base_directory = posixpath.dirname(source_path)
            for _ in range(max(level - 1, 0)):
                base_directory = posixpath.dirname(base_directory)
            base = posixpath.normpath(posixpath.join(base_directory, module.replace(".", "/")))
        else:
            base = posixpath.normpath(module.replace(".", "/"))
        items = [item for item in imported.get("items", []) if item and item != "*"]
        for item in items:
            bases.append(posixpath.join(base, item.replace(".", "/")))
        bases.append(base)
    elif language == "java":
        java_specifier = specifier.removeprefix("static ")
        java_path = java_specifier.replace(".", "/")
        if java_path.endswith("/*"):
            java_path = java_path[:-2]
        bases.append(java_path)
        if imported.get("kind") == "static":
            bases.append(posixpath.dirname(java_path))
    elif specifier.startswith((".", "/")):
        base = (
            specifier.lstrip("/")
            if specifier.startswith("/")
            else posixpath.join(posixpath.dirname(source_path), specifier)
        )
        bases.append(posixpath.normpath(base))
    else:
        bases.extend(_matching_aliases(source_path, specifier, configurations))

    candidates = []
    for base in bases:
        candidates.extend(_source_candidates(base, language))

    for candidate in candidates:
        if candidate in file_paths or candidate in changed_paths:
            return candidate, None

    if language == "python" and specifier.startswith("."):
        return None, "relative Python module was not found in the repository snapshot"
    if language in {"javascript", "typescript", "tsx"} and (
        specifier.startswith((".", "/")) or _matching_aliases(source_path, specifier, configurations)
    ):
        return None, "local module was not found in the repository snapshot"
    if language == "java":
        top_level_packages = {path.split("/", 1)[0] for path in file_paths if "/" in path}
        if specifier.split(".", 1)[0] in top_level_packages:
            return None, "Java module was not found in the repository snapshot"
    return None, None


def _flatten_structure(parsed: dict) -> dict[tuple[str, str], dict]:
    return {
        (item["qualifiedName"], item["kind"]): item
        for item in parsed.get("structure", [])
    }


def _compare_structure(old: dict, new: dict) -> list[dict]:
    old_structure = _flatten_structure(old) if old else {}
    new_structure = _flatten_structure(new) if new else {}
    changes = []
    for key in sorted(old_structure.keys() | new_structure.keys()):
        previous = old_structure.get(key)
        current = new_structure.get(key)
        if previous is None:
            action = "added"
        elif current is None:
            action = "removed"
        elif previous.get("signature") != current.get("signature"):
            action = "signature-changed"
        else:
            continue
        item = current or previous
        changes.append({
            "action": action,
            "name": item["qualifiedName"],
            "kind": item["kind"],
            "oldSignature": previous.get("signature") if previous else None,
            "newSignature": current.get("signature") if current else None,
            "line": item.get("startLine"),
        })
    return changes


def _compare_exports(old: dict, new: dict) -> list[dict]:
    old_exports = {
        (item["name"], item["kind"]): item
        for item in (old or {}).get("exports", [])
    }
    new_exports = {
        (item["name"], item["kind"]): item
        for item in (new or {}).get("exports", [])
    }
    changes = []
    for key in sorted(old_exports.keys() | new_exports.keys()):
        previous = old_exports.get(key)
        current = new_exports.get(key)
        if previous is None:
            action = "added"
        elif current is None:
            action = "removed"
        else:
            continue
        item = current or previous
        changes.append({
            "action": action,
            "name": item["name"],
            "kind": item["kind"],
            "line": item.get("line"),
        })
    return changes


def _compare_endpoints(old: dict | None, new: dict | None) -> list[dict]:
    old_endpoints = {
        (item["method"], item["path"]): item
        for item in (old or {}).get("endpoints", [])
    }
    new_endpoints = {
        (item["method"], item["path"]): item
        for item in (new or {}).get("endpoints", [])
    }
    changes = []
    for key in sorted(old_endpoints.keys() | new_endpoints.keys()):
        previous = old_endpoints.get(key)
        current = new_endpoints.get(key)
        if previous is None:
            action = "added"
        elif current is None:
            action = "removed"
        else:
            continue
        endpoint = current or previous
        changes.append({
            "action": action,
            "method": endpoint["method"],
            "path": endpoint["path"],
            "line": endpoint.get("line"),
        })
    return changes


def _import_key(imported: dict) -> tuple:
    bindings = tuple(
        (binding.get("name"), binding.get("alias"))
        for binding in imported.get("bindings", [])
    )
    return (
        imported.get("specifier"),
        imported.get("kind"),
        bindings,
        imported.get("unresolved", False),
    )


def _changed_imports(old: dict | None, new: dict | None) -> list[dict]:
    old_imports = {_import_key(item): item for item in (old or {}).get("imports", [])}
    new_imports = {_import_key(item): item for item in (new or {}).get("imports", [])}
    changes = []
    for key in sorted(old_imports.keys() | new_imports.keys(), key=str):
        previous = old_imports.get(key)
        current = new_imports.get(key)
        if previous is None:
            action, item = "added", current
        elif current is None:
            action, item = "removed", previous
        else:
            continue
        changes.append({
            "action": action,
            "specifier": item.get("specifier"),
            "items": item.get("items", []),
            "kind": item.get("kind", "static"),
            "line": item.get("line"),
            "dynamic": item.get("dynamic", False),
        })
    return changes


def _walk_dependents(root: str, reverse_edges: dict[str, list[dict]]) -> dict[str, dict]:
    findings = {}
    queue = deque([(root, [root], [])])
    visited = {root}
    while queue:
        target, path, path_edges = queue.popleft()
        for edge in sorted(
            reverse_edges.get(target, []),
            key=lambda item: (item["sourceFile"], item["line"], item["specifier"] or ""),
        ):
            dependent = edge["sourceFile"]
            if dependent in visited:
                continue
            visited.add(dependent)
            next_path = [*path, dependent]
            evidence = [*path_edges, {
                "fromFile": target,
                "toFile": dependent,
                "specifier": edge["specifier"],
                "line": edge["line"],
                "items": edge["items"],
            }]
            findings[dependent] = {
                "path": dependent,
                "depth": len(next_path) - 1,
                "dependencyPath": next_path,
                "evidence": evidence,
            }
            queue.append((dependent, next_path, evidence))
    return findings


def _source_functions(parsed: dict | None, source: str | None, bindings: list[dict]) -> list[dict]:
    if not parsed or not source:
        return []
    candidate_names = {
        binding.get("alias") or binding.get("name")
        for binding in bindings
        if binding.get("alias") and binding.get("alias") != "*"
    }
    lines = source.splitlines()
    findings = []
    for item in parsed.get("structure", []):
        if item["kind"] not in {"Function", "Method"}:
            continue
        start = max(item["startLine"] - 1, 0)
        end = min(item["endLine"], len(lines))
        body = "\n".join(lines[start:end])
        used_names = sorted(
            name for name in candidate_names
            if re.search(rf"(?<![\w$]){re.escape(name)}(?![\w$])", body)
        )
        if used_names:
            findings.append({
                "file": item["name"],
                "qualifiedName": item["qualifiedName"],
                "line": item["startLine"],
                "importedSymbols": used_names,
            })
    return findings


def analyze_repository_graph(
    changed_files: list[dict],
    head_sources: dict[str, str],
    base_sources: dict[str, str],
) -> dict:
    warnings = []
    source_paths = {
        path for path in head_sources
        if language_for_path(path)
    }
    configurations, config_warnings = _typescript_configurations(head_sources)
    warnings.extend(config_warnings)
    parsed_modules = {
        path: parse_source(path, head_sources[path])
        for path in sorted(source_paths)
    }
    if any(item["syntaxIssueCount"] for item in parsed_modules.values()):
        affected = sum(bool(item["syntaxIssueCount"]) for item in parsed_modules.values())
        warnings.append(
            f"Tree-sitter reported syntax issues in {affected} repository source file(s); "
            "their extracted structure may be incomplete."
        )

    changed_records = []
    changed_roots = set()
    changed_source_paths = set()
    for file in changed_files:
        path = posixpath.normpath(file["path"].replace("\\", "/"))
        previous_path = file.get("previousPath")
        if previous_path:
            previous_path = posixpath.normpath(previous_path.replace("\\", "/"))
        status = file.get("status", "modified")
        old_path = previous_path or path
        old_source = base_sources.get(old_path)
        new_source = head_sources.get(path)
        old_parsed = parse_source(old_path, old_source) if old_source is not None else None
        new_parsed = parsed_modules.get(path) if new_source is not None else None
        if language_for_path(path):
            changed_source_paths.add(path)
            changed_roots.add(path)
        if previous_path and language_for_path(previous_path):
            changed_roots.add(previous_path)

        import_changes = _changed_imports(old_parsed, new_parsed)
        structure_changes = _compare_structure(old_parsed, new_parsed)
        export_changes = _compare_exports(old_parsed, new_parsed)
        endpoint_changes = _compare_endpoints(old_parsed, new_parsed)
        changed_records.append({
            "path": path,
            "previousPath": previous_path,
            "status": status,
            "importChanges": import_changes,
            "structureChanges": structure_changes,
            "exportChanges": export_changes,
            "endpointChanges": endpoint_changes,
            "oldParsed": old_parsed,
            "newParsed": new_parsed,
            "oldSource": old_source,
            "newSource": new_source,
        })

    edges = []
    unresolved_imports = []
    dynamic_imports = []
    for source_path, parsed in parsed_modules.items():
        for imported in parsed["imports"]:
            targets = []
            reason = None
            language = language_for_path(source_path)
            specifier = imported.get("specifier") or ""
            if language == "java" and specifier.endswith(".*"):
                wildcard_base = specifier[:-2].replace(".", "/")
                class_path = f"{wildcard_base}.java"
                if class_path in source_paths or class_path in changed_roots:
                    targets = [class_path]
                else:
                    targets = sorted(
                        path for path in source_paths
                        if path.lower().endswith(".java")
                        and posixpath.dirname(path) == wildcard_base
                    )
                if not targets:
                    reason = "Java wildcard package did not match repository source files"
            else:
                target, reason = _resolve_import(
                    source_path,
                    imported,
                    source_paths,
                    changed_roots,
                    configurations,
                )
                if target:
                    targets = [target]

            if targets:
                for target in targets:
                    edges.append({
                        "sourceFile": source_path,
                        "targetFile": target,
                        "specifier": imported.get("specifier"),
                        "items": imported.get("items", []),
                        "bindings": imported.get("bindings", []),
                        "line": imported.get("line", 1),
                        "kind": imported.get("kind", "static"),
                        "dynamic": imported.get("dynamic", False),
                    })
                if imported.get("dynamic"):
                    dynamic_imports.append({
                        "sourceFile": source_path,
                        "specifier": imported.get("specifier"),
                        "line": imported.get("line", 1),
                        "kind": imported.get("kind", "dynamic-import"),
                        "resolved": True,
                        "targetFile": targets[0],
                    })
            elif imported.get("unresolved") or reason:
                unresolved = {
                    "sourceFile": source_path,
                    "specifier": imported.get("specifier"),
                    "line": imported.get("line", 1),
                    "kind": imported.get("kind", "static"),
                    "reason": reason or "dynamic import expression is not a string literal",
                }
                unresolved_imports.append(unresolved)
                if imported.get("dynamic"):
                    dynamic_imports.append({
                        "sourceFile": source_path,
                        "specifier": imported.get("specifier"),
                        "line": imported.get("line", 1),
                        "kind": imported.get("kind", "dynamic-import"),
                        "resolved": False,
                        "reason": unresolved["reason"],
                    })

    reverse_edges = defaultdict(list)
    for edge in edges:
        reverse_edges[edge["targetFile"]].append(edge)

    impacted_by_path = {}
    for root in sorted(changed_roots):
        for path, finding in _walk_dependents(root, reverse_edges).items():
            if path in changed_roots:
                continue
            current = impacted_by_path.get(path)
            key = (finding["depth"], finding["dependencyPath"])
            if current is None or key < (current["depth"], current["dependencyPath"]):
                impacted_by_path[path] = finding

    direct_affected = sorted(
        (item for item in impacted_by_path.values() if item["depth"] == 1),
        key=lambda item: item["path"],
    )
    indirect_affected = sorted(
        (item for item in impacted_by_path.values() if item["depth"] > 1),
        key=lambda item: (item["depth"], item["path"]),
    )
    unaffected_paths = sorted(source_paths - changed_source_paths - set(impacted_by_path))

    referenced_targets = {
        edge["targetFile"]
        for edge in edges
        if edge["sourceFile"] in changed_source_paths
    }
    referenced_modules = []
    for target in sorted(referenced_targets):
        dependents = _walk_dependents(target, reverse_edges)
        direct = sorted(
            (item for item in dependents.values() if item["depth"] == 1),
            key=lambda item: item["path"],
        )
        transitive = sorted(
            (item for item in dependents.values() if item["depth"] > 1),
            key=lambda item: (item["depth"], item["path"]),
        )
        referenced_modules.append({
            "path": target,
            "directDependents": direct,
            "transitiveDependents": transitive,
        })

    dependency_changes = []
    for file in changed_records:
        for change in file["importChanges"]:
            dependency = {
                "sourceFile": file["path"],
                "specifier": change["specifier"],
                "action": change["action"],
                "importKind": change["kind"],
                "dynamic": change["dynamic"],
                "kind": "internal-module" if any(
                    edge["sourceFile"] == file["path"]
                    and edge["specifier"] == change["specifier"]
                    for edge in edges
                ) else "package-or-external",
                "line": change["line"],
                "items": change["items"],
            }
            target = next(
                (
                    edge["targetFile"] for edge in edges
                    if edge["sourceFile"] == file["path"]
                    and edge["specifier"] == change["specifier"]
                ),
                None,
            )
            if target:
                dependency["targetFile"] = target
            dependency_changes.append(dependency)

    potential_functions = []
    for edge in edges:
        if edge["targetFile"] not in changed_roots:
            continue
        importer = parsed_modules.get(edge["sourceFile"])
        source = head_sources.get(edge["sourceFile"])
        findings = _source_functions(importer, source, [
            *edge.get("bindings", []),
        ])
        for finding in findings:
            potential_functions.append({
                **finding,
                "file": edge["sourceFile"],
                "relatedModule": edge["targetFile"],
                "dependencyPath": [edge["targetFile"], edge["sourceFile"]],
                "evidence": {
                    "specifier": edge["specifier"],
                    "line": edge["line"],
                    "symbols": finding["importedSymbols"],
                },
            })

    for module in referenced_modules:
        for dependent in module["directDependents"]:
            edge = next(
                (
                    edge for edge in reverse_edges[module["path"]]
                    if edge["sourceFile"] == dependent["path"]
                ),
                None,
            )
            if not edge:
                continue
            findings = _source_functions(
                parsed_modules.get(dependent["path"]),
                head_sources.get(dependent["path"]),
                edge.get("bindings", []),
            )
            for finding in findings:
                potential_functions.append({
                    **finding,
                    "file": dependent["path"],
                    "relatedModule": module["path"],
                    "dependencyPath": [module["path"], dependent["path"]],
                    "evidence": {
                        "specifier": edge["specifier"],
                        "line": edge["line"],
                        "symbols": finding["importedSymbols"],
                    },
                })

    graph_nodes = {}
    graph_edges = {}
    changed_file_paths = {
        item["path"] for item in changed_records if language_for_path(item["path"])
    }
    unique_functions = {}
    for finding in potential_functions:
        key = (finding["file"], finding["qualifiedName"], finding["relatedModule"])
        unique_functions.setdefault(key, finding)
    potential_functions = list(unique_functions.values())

    for path in changed_file_paths:
        graph_nodes[path] = {"path": path, "category": "changed", "depth": 0}
    for finding in [*direct_affected, *indirect_affected]:
        graph_nodes[finding["path"]] = {
            "path": finding["path"],
            "category": "direct" if finding["depth"] == 1 else "indirect",
            "depth": finding["depth"],
        }
        for evidence in finding["evidence"]:
            key = (evidence["fromFile"], evidence["toFile"])
            graph_edges[key] = {
                "from": evidence["fromFile"],
                "to": evidence["toFile"],
                "specifier": evidence["specifier"],
                "line": evidence["line"],
                "items": evidence["items"],
            }
    for target in referenced_targets:
        graph_nodes.setdefault(target, {"path": target, "category": "referenced-module", "depth": 0})
    for edge in edges:
        if edge["sourceFile"] in changed_source_paths:
            key = (edge["targetFile"], edge["sourceFile"])
            graph_edges[key] = {
                "from": edge["targetFile"],
                "to": edge["sourceFile"],
                "specifier": edge["specifier"],
                "line": edge["line"],
                "items": edge["items"],
            }
            graph_nodes.setdefault(
                edge["targetFile"],
                {"path": edge["targetFile"], "category": "referenced-module", "depth": 0},
            )
    impact_nodes = sorted(graph_nodes.values(), key=lambda item: (item["depth"], item["path"]))
    impact_edges = sorted(graph_edges.values(), key=lambda item: (item["from"], item["to"]))
    truncated_graph = len(impact_nodes) > MAX_IMPACT_NODES
    impact_nodes = impact_nodes[:MAX_IMPACT_NODES]
    included_nodes = {item["path"] for item in impact_nodes}
    impact_edges = [
        edge for edge in impact_edges
        if edge["from"] in included_nodes and edge["to"] in included_nodes
    ]
    if truncated_graph:
        warnings.append(
            f"Impact graph display is limited to the first {MAX_IMPACT_NODES} nodes; analysis used the full graph."
        )
    if unresolved_imports:
        warnings.append(
            f"{len(unresolved_imports)} local or dynamic import(s) could not be resolved; see unresolvedImports."
        )
    if not base_sources:
        warnings.append(
            "Previous file contents were unavailable; import and signature removals may be incomplete."
        )

    return {
        "changedRecords": changed_records,
        "edges": edges,
        "dependencyChanges": dependency_changes,
        "directAffectedFiles": direct_affected,
        "indirectAffectedFiles": indirect_affected,
        "potentiallyUnaffected": {
            "count": len(unaffected_paths),
            "files": unaffected_paths[:MAX_UNAFFECTED_FILES],
            "truncated": len(unaffected_paths) > MAX_UNAFFECTED_FILES,
        },
        "referencedModules": referenced_modules,
        "potentiallyAffectedFunctions": potential_functions,
        "impactGraph": {
            "nodes": impact_nodes,
            "edges": impact_edges,
            "truncated": truncated_graph,
        },
        "unresolvedImports": unresolved_imports,
        "dynamicImports": dynamic_imports,
        "repositorySummary": {
            "sourceFileCount": len(source_paths),
            "dependencyEdgeCount": len(edges),
            "languages": sorted({parsed["language"] for parsed in parsed_modules.values()}),
        },
        "warnings": warnings,
    }
