import base64
import io
import tarfile
import unittest

from ast_parser.source_parser import parse_source
from dependency_engine.repository_graph import analyze_repository_graph, read_repository_archive
from git_analyzer.commit_analysis import analyze_commit


class RepositoryGraphTests(unittest.TestCase):
    def test_extracts_import_bindings_and_marks_dynamic_expressions_unresolved(self):
        parsed = parse_source(
            "src/SignIn.tsx",
            (
                "import { API_URL as endpoint } from '../config/api';\n"
                "export function signIn() { return endpoint; }\n"
                "const load = () => import(moduleName);\n"
            ),
        )

        static_import = parsed["imports"][0]
        self.assertEqual(static_import["specifier"], "../config/api")
        self.assertEqual(static_import["items"], ["API_URL"])
        self.assertEqual(static_import["bindings"], [{"name": "API_URL", "alias": "endpoint"}])
        self.assertEqual(parsed["imports"][1]["kind"], "dynamic-import")
        self.assertTrue(parsed["imports"][1]["unresolved"])

    def test_builds_reverse_paths_and_finds_unchanged_dependents(self):
        head_sources = {
            "src/config/api.ts": "export const API_URL = 'https://api.example';\n",
            "src/pages/SignIn.tsx": (
                "import { API_URL as endpoint } from '../config/api';\n"
                "export function signIn() { return endpoint; }\n"
            ),
            "src/pages/SharedPage.tsx": (
                "import { API_URL } from '../config/api';\n"
                "export function loadPage() { return API_URL; }\n"
            ),
            "src/Authentication.tsx": (
                "import { signIn } from './pages/SignIn';\n"
                "export function authenticate() { return signIn(); }\n"
            ),
        }
        result = analyze_commit(
            "a" * 40,
            [{
                "path": "src/config/api.ts",
                "status": "modified",
                "additions": 1,
                "deletions": 1,
                "patch": "@@ -1 +1 @@\n-export const API_URL = 'old';\n+export const API_URL = 'new';",
            }],
            head_sources=head_sources,
            base_sources={"src/config/api.ts": "export const API_URL = 'old';\n"},
        )

        direct = {item["path"]: item for item in result["dependencies"]["directAffectedFiles"]}
        indirect = {item["path"]: item for item in result["dependencies"]["indirectAffectedFiles"]}
        self.assertEqual(set(direct), {"src/pages/SignIn.tsx", "src/pages/SharedPage.tsx"})
        self.assertEqual(
            indirect["src/Authentication.tsx"]["dependencyPath"],
            ["src/config/api.ts", "src/pages/SignIn.tsx", "src/Authentication.tsx"],
        )
        self.assertIn(
            "signIn",
            {
                item["qualifiedName"]
                for item in result["dependencies"]["potentiallyAffectedFunctions"]
            },
        )
        self.assertEqual(result["summary"]["repositoryFileCount"], 4)
        self.assertFalse(result["isRiskPrediction"])

    def test_resolves_tsconfig_aliases_and_lists_every_importer_of_referenced_modules(self):
        head_sources = {
            "tsconfig.json": (
                '{\n  // path aliases\n  "compilerOptions": {\n'
                '    "baseUrl": ".", "paths": { "@/*": ["src/*"], },\n'
                "  },\n}\n"
            ),
            "src/config/api.ts": "export const API_URL = 'https://api.example';\n",
            "src/pages/SignIn.tsx": (
                "import { API_URL } from '@/config/api';\n"
                "export function signIn() { return API_URL; }\n"
            ),
            "src/pages/Unchanged.tsx": (
                "import { API_URL } from '@/config/api';\n"
                "export function load() { return API_URL; }\n"
            ),
        }
        result = analyze_repository_graph(
            [{
                "path": "src/pages/SignIn.tsx",
                "status": "modified",
                "patch": "@@ -1,0 +1 @@\n+import { API_URL } from '@/config/api';",
            }],
            head_sources,
            {"src/pages/SignIn.tsx": "export function signIn() { return 'old'; }\n"},
        )

        aliases = [
            edge for edge in result["edges"]
            if edge["sourceFile"] == "src/pages/SignIn.tsx"
        ]
        self.assertEqual(aliases[0]["targetFile"], "src/config/api.ts")
        module = next(item for item in result["referencedModules"] if item["path"] == "src/config/api.ts")
        self.assertEqual(
            {item["path"] for item in module["directDependents"]},
            {"src/pages/SignIn.tsx", "src/pages/Unchanged.tsx"},
        )
        self.assertEqual(
            next(item for item in result["dependencyChanges"] if item["specifier"] == "@/config/api")["action"],
            "added",
        )

    def test_classifies_resolved_and_unresolved_dynamic_imports(self):
        result = analyze_repository_graph(
            [{"path": "src/main.js", "status": "modified"}],
            {
                "src/main.js": (
                    "const load = () => import('./lazy.js');\n"
                    "const plugin = require(pluginName);\n"
                ),
                "src/lazy.js": "export const value = true;\n",
            },
            {},
        )

        self.assertEqual(len(result["dynamicImports"]), 2)
        resolved = next(item for item in result["dynamicImports"] if item["resolved"])
        self.assertEqual(resolved["targetFile"], "src/lazy.js")
        unresolved = next(item for item in result["dynamicImports"] if not item["resolved"])
        self.assertIn("not a string literal", unresolved["reason"])
        self.assertEqual(len(result["unresolvedImports"]), 1)

    def test_compares_changed_function_signatures_and_detects_python_and_java_imports(self):
        source = parse_source(
            "src/runner.py",
            "from .parser import parse\nfrom importlib import import_module\n",
        )
        java = parse_source(
            "src/Runner.java",
            "import com.example.parser.Parser;\npublic class Runner {}\n",
        )
        self.assertEqual(source["imports"][0]["specifier"], ".parser")
        self.assertEqual(source["imports"][0]["items"], ["parse"])
        self.assertEqual(java["imports"][0]["specifier"], "com.example.parser.Parser")

        wildcard_graph = analyze_repository_graph(
            [{"path": "src/Runner.java", "status": "modified"}],
            {
                "src/Runner.java": "import com.example.parser.*;\npublic class Runner {}\n",
                "com/example/parser/Parser.java": "package com.example.parser;\npublic class Parser {}\n",
                "com/example/parser/Token.java": "package com.example.parser;\npublic class Token {}\n",
            },
            {},
        )
        self.assertEqual(
            {edge["targetFile"] for edge in wildcard_graph["edges"]},
            {"com/example/parser/Parser.java", "com/example/parser/Token.java"},
        )

        graph = analyze_repository_graph(
            [{"path": "src/api.ts", "status": "modified"}],
            {"src/api.ts": "export function parse(input: string | undefined): string { return input ?? ''; }\n"},
            {"src/api.ts": "export function parse(input: string): string { return input; }\n"},
        )
        changes = graph["changedRecords"][0]["structureChanges"]
        self.assertEqual(changes[0]["action"], "signature-changed")
        self.assertEqual(changes[0]["name"], "parse")

    def test_detects_static_express_endpoint_changes(self):
        result = analyze_repository_graph(
            [{"path": "src/routes.ts", "status": "modified"}],
            {
                "src/routes.ts": (
                    "app.get('/health', healthHandler);\n"
                    "router.post('/users', createUser);\n"
                ),
            },
            {"src/routes.ts": "app.get('/health', healthHandler);\n"},
        )

        self.assertEqual(
            result["changedRecords"][0]["endpointChanges"],
            [{"action": "added", "method": "POST", "path": "/users", "line": 2}],
        )

    def test_reads_only_supported_repository_source_and_rejects_traversal_paths(self):
        archive_buffer = io.BytesIO()
        with tarfile.open(fileobj=archive_buffer, mode="w:gz") as archive:
            root = tarfile.TarInfo("repo-commit/")
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            for name, content in (
                ("repo-commit/src/main.ts", "export const value = 1;\n"),
                ("repo-commit/tsconfig.json", '{"compilerOptions":{"baseUrl":"."}}'),
                ("repo-commit/../outside.ts", "export const secret = true;\n"),
                ("repo-commit/package.json", '{"name":"example"}'),
            ):
                encoded = content.encode()
                member = tarfile.TarInfo(name)
                member.size = len(encoded)
                archive.addfile(member, io.BytesIO(encoded))

        sources, warnings = read_repository_archive(base64.b64encode(archive_buffer.getvalue()).decode())

        self.assertEqual(sources, {
            "src/main.ts": "export const value = 1;\n",
            "tsconfig.json": '{"compilerOptions":{"baseUrl":"."}}',
        })
        self.assertEqual(warnings, [])


if __name__ == "__main__":
    unittest.main()
