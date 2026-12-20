import ast
import re
from functools import lru_cache

from tree_sitter import Parser
from tree_sitter_language_pack import Feature, ProcessConfig, get_language, process


_LANGUAGES = {
    ".js": "javascript",
    ".jsx": "tsx",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".py": "python",
    ".java": "java",
}


def language_for_path(path: str) -> str | None:
    extension = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return _LANGUAGES.get(f".{extension}")


@lru_cache(maxsize=8)
def _language(name: str):
    return get_language(name)


def _descendants(node):
    stack = [node]
    while stack:
        current = stack.pop()
        yield current
        stack.extend(reversed(current.named_children))


def _field_text(node, field: str) -> str | None:
    field_node = node.child_by_field_name(field)
    return field_node.text.decode("utf-8", errors="replace") if field_node else None


def _string_value(node) -> str | None:
    if node is None or node.type != "string":
        return None
    value = node.text.decode("utf-8", errors="replace")
    if len(value) < 2 or value[0] not in {"'", '"'} or value[-1] != value[0]:
        return None
    return value[1:-1].replace("\\\\", "\\").replace("\\'", "'").replace('\\"', '"')


def _binding(name: str, alias: str | None = None) -> dict[str, str]:
    return {"name": name, "alias": alias or name}


def _javascript_bindings(node) -> list[dict[str, str]]:
    bindings = []
    for child in node.named_children:
        if child.type == "identifier":
            bindings.append(_binding(child.text.decode("utf-8", errors="replace")))
        elif child.type == "namespace_import":
            identifier = next(
                (part for part in child.named_children if part.type == "identifier"),
                None,
            )
            if identifier:
                name = identifier.text.decode("utf-8", errors="replace")
                bindings.append(_binding("*", name))
        elif child.type == "named_imports":
            for specifier in child.named_children:
                if specifier.type not in {"import_specifier", "export_specifier"}:
                    continue
                name = _field_text(specifier, "name")
                alias = _field_text(specifier, "alias")
                if name:
                    bindings.append(_binding(name, alias))
    return bindings


def _parse_javascript_imports(root) -> list[dict]:
    imports = []
    for node in _descendants(root):
        if node.type in {"import_statement", "export_statement"}:
            source = _string_value(node.child_by_field_name("source"))
            if source is None:
                continue
            clause = next(
                (child for child in node.named_children if child.type == "import_clause"),
                None,
            )
            bindings = _javascript_bindings(clause) if clause else []
            if node.type == "export_statement":
                export_clause = next(
                    (child for child in node.named_children if child.type == "export_clause"),
                    None,
                )
                bindings = _javascript_bindings(export_clause) if export_clause else []
            imports.append({
                "specifier": source,
                "items": [binding["name"] for binding in bindings],
                "bindings": bindings,
                "line": node.start_point.row + 1,
                "endLine": node.end_point.row + 1,
                "kind": "re-export" if node.type == "export_statement" else "static",
                "dynamic": False,
                "unresolved": False,
            })
        elif node.type == "call_expression":
            function = node.child_by_field_name("function")
            function_name = function.text.decode("utf-8", errors="replace") if function else ""
            if function_name not in {"import", "require"}:
                continue
            arguments = node.child_by_field_name("arguments")
            argument = arguments.named_children[0] if arguments and arguments.named_children else None
            specifier = _string_value(argument)
            is_dynamic = function_name == "import"
            imports.append({
                "specifier": specifier,
                "items": [],
                "bindings": [],
                "line": node.start_point.row + 1,
                "endLine": node.end_point.row + 1,
                "kind": "dynamic-import" if is_dynamic else "require",
                "dynamic": is_dynamic or specifier is None,
                "unresolved": specifier is None,
            })
    return imports


def _parse_javascript_endpoints(root) -> list[dict]:
    methods = {"all", "delete", "get", "head", "options", "patch", "post", "put"}
    endpoints = []
    for node in _descendants(root):
        if node.type != "call_expression":
            continue
        function = node.child_by_field_name("function")
        if function is None or function.type != "member_expression":
            continue
        method = _field_text(function, "property")
        receiver = _field_text(function, "object") or ""
        arguments = node.child_by_field_name("arguments")
        first_argument = arguments.named_children[0] if arguments and arguments.named_children else None
        path = _string_value(first_argument)
        if (
            method not in methods
            or not receiver
            or not re.search(r"(?:^|\.)(?:app|router|server)$", receiver, re.IGNORECASE)
            or path is None
            or not path.startswith("/")
        ):
            continue
        endpoints.append({
            "method": method.upper(),
            "path": path,
            "line": node.start_point.row + 1,
        })
    return endpoints


def _parse_python_imports(source: str) -> tuple[list[dict], int]:
    try:
        module = ast.parse(source)
    except SyntaxError:
        return [], 1

    imports = []
    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append({
                    "specifier": alias.name,
                    "items": [alias.name],
                    "bindings": [_binding(alias.name, alias.asname)],
                    "line": node.lineno,
                    "endLine": getattr(node, "end_lineno", node.lineno),
                    "kind": "static",
                    "dynamic": False,
                    "unresolved": False,
                })
        elif isinstance(node, ast.ImportFrom):
            specifier = "." * node.level + (node.module or "")
            bindings = [_binding(alias.name, alias.asname) for alias in node.names]
            imports.append({
                "specifier": specifier,
                "items": [binding["name"] for binding in bindings],
                "bindings": bindings,
                "line": node.lineno,
                "endLine": getattr(node, "end_lineno", node.lineno),
                "kind": "static",
                "dynamic": False,
                "unresolved": False,
            })
        elif isinstance(node, ast.Call):
            is_import_call = (
                isinstance(node.func, ast.Name) and node.func.id == "__import__"
            ) or (
                isinstance(node.func, ast.Attribute) and node.func.attr == "import_module"
            )
            if not is_import_call:
                continue
            specifier = (
                node.args[0].value
                if node.args and isinstance(node.args[0], ast.Constant)
                and isinstance(node.args[0].value, str)
                else None
            )
            imports.append({
                "specifier": specifier,
                "items": [],
                "bindings": [],
                "line": node.lineno,
                "endLine": getattr(node, "end_lineno", node.lineno),
                "kind": "dynamic-import",
                "dynamic": True,
                "unresolved": specifier is None,
            })
    return imports, 0


def _parse_java_imports(root, source: str) -> list[dict]:
    imports = []
    for node in _descendants(root):
        if node.type != "import_declaration":
            continue
        statement = node.text.decode("utf-8", errors="replace")
        match = re.match(r"\s*import\s+(?:static\s+)?([\w.$*]+)\s*;", statement)
        if not match:
            continue
        specifier = match.group(1)
        item = specifier.rsplit(".", 1)[-1]
        imports.append({
            "specifier": specifier,
            "items": [] if item == "*" else [item],
            "bindings": [] if item == "*" else [_binding(item)],
            "line": node.start_point.row + 1,
            "endLine": node.end_point.row + 1,
            "kind": "static",
            "dynamic": False,
            "unresolved": False,
        })
    return imports


def _structure_items(items, parent_name: str = "") -> list[dict]:
    structure = []
    for item in items:
        name = item.name or "<anonymous>"
        qualified_name = f"{parent_name}.{name}" if parent_name else name
        span = item.span
        serialized = {
            "name": name,
            "qualifiedName": qualified_name,
            "kind": str(item.kind),
            "signature": item.signature,
            "startLine": span.start_line + 1,
            "endLine": span.end_line + 1,
        }
        structure.append(serialized)
        structure.extend(_structure_items(item.children, qualified_name))
    return structure


def parse_source(path: str, source: str) -> dict:
    language = language_for_path(path)
    if not language:
        return {
            "language": None,
            "imports": [],
            "endpoints": [],
            "exports": [],
            "structure": [],
            "syntaxIssueCount": 0,
        }

    encoded_source = source.encode("utf-8", errors="replace")
    parser = Parser(_language(language))
    tree = parser.parse(encoded_source)

    if language == "python":
        imports, python_syntax_issues = _parse_python_imports(source)
        endpoints = []
    elif language == "java":
        imports = _parse_java_imports(tree.root_node, source)
        endpoints = []
        python_syntax_issues = 0
    else:
        imports = _parse_javascript_imports(tree.root_node)
        endpoints = _parse_javascript_endpoints(tree.root_node)
        python_syntax_issues = 0

    result = process(
        source,
        ProcessConfig(
            language=language,
            features=[
                Feature.STRUCTURE,
                Feature.IMPORTS,
                Feature.EXPORTS,
                Feature.DIAGNOSTICS,
            ],
        ),
    )
    structure = _structure_items(result.structure)
    exports = [
        {
            "name": item.name or "default",
            "kind": str(item.kind),
            "line": item.span.start_line + 1,
        }
        for item in result.exports
    ]

    return {
        "language": language,
        "imports": imports,
        "endpoints": endpoints,
        "exports": exports,
        "structure": structure,
        "syntaxIssueCount": max(python_syntax_issues, len(result.diagnostics)),
    }
