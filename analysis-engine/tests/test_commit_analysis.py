import unittest

from dependency_engine.commit_dependencies import analyze_commit_dependencies
from git_analyzer.commit_analysis import analyze_commit


class CommitAnalysisTests(unittest.TestCase):
    def test_extracts_added_and_removed_imports_and_links_changed_modules(self):
        result = analyze_commit(
            "a" * 40,
            [
                {
                    "path": "src/pages/Checkout.jsx",
                    "status": "modified",
                    "additions": 2,
                    "deletions": 1,
                    "patch": (
                        "@@ -1,2 +1,3 @@\n"
                        "-import { oldRule } from '../utils/validation';\n"
                        "+import { validate } from '../utils/validation.js';\n"
                        "+import { request } from 'axios';\n"
                    ),
                },
                {
                    "path": "src/utils/validation.js",
                    "status": "modified",
                    "additions": 1,
                    "deletions": 0,
                    "patch": "@@ -1 +1,2 @@\n+export function validate(value) { return value; }\n",
                },
            ],
        )

        self.assertEqual(result["summary"]["changedFileCount"], 2)
        self.assertEqual(result["summary"]["dependencyChangeCount"], 3)
        self.assertEqual(result["summary"]["internalLinkCount"], 2)
        self.assertEqual(result["dependencies"]["links"][0]["targetFile"], "src/utils/validation.js")
        self.assertEqual(result["files"][0]["dependencies"][1]["specifier"], "axios")
        self.assertFalse(result["isRiskPrediction"])
        self.assertTrue(any("unchanged dependents" in warning for warning in result["warnings"]))
        self.assertNotIn("patch", result["files"][0])

    def test_identifies_python_imports_and_dependency_manifests(self):
        result = analyze_commit_dependencies([
            {
                "path": "analysis/runner.py",
                "status": "modified",
                "additions": 1,
                "deletions": 0,
                "patch": "@@ -1 +1,2 @@\n+from .parser import parse_source\n",
            },
            {
                "path": "analysis/parser.py",
                "status": "added",
                "additions": 1,
                "deletions": 0,
                "patch": "@@ -0,0 +1 @@\n+import ast\n",
            },
            {
                "path": "requirements.txt",
                "status": "modified",
                "additions": 1,
                "deletions": 0,
                "patch": "@@ -1,0 +2 @@\n+fastapi>=0.115\n",
            },
        ])

        self.assertEqual(result["summary"]["dependencyManifestCount"], 1)
        self.assertEqual(result["dependencies"]["manifests"], ["requirements.txt"])
        self.assertTrue(any(
            dependency["targetFile"] == "analysis/parser.py"
            for dependency in result["dependencies"]["changes"]
            if dependency["sourceFile"] == "analysis/runner.py"
        ))
        self.assertTrue(any(
            dependency["specifier"] == "fastapi" and dependency["version"] == "0.115"
            for dependency in result["dependencies"]["changes"]
        ))

    def test_extracts_added_and_updated_package_json_dependencies(self):
        result = analyze_commit_dependencies([
            {
                "path": "frontend/package.json",
                "status": "modified",
                "additions": 2,
                "deletions": 1,
                "patch": (
                    "@@ -4,3 +4,4 @@\n"
                    "  \"dependencies\": {\n"
                    "-    \"react\": \"^18.2.0\"\n"
                    "+    \"react\": \"^19.0.0\",\n"
                    "+    \"axios\": \"^1.0.0\"\n"
                    "  }\n"
                ),
            },
        ])

        changes = result["dependencies"]["changes"]
        self.assertIn(
            {"sourceFile": "frontend/package.json", "action": "removed", "specifier": "react",
             "version": "^18.2.0", "kind": "package-manifest"},
            changes,
        )
        self.assertIn(
            {"sourceFile": "frontend/package.json", "action": "added", "specifier": "react",
             "version": "^19.0.0", "kind": "package-manifest"},
            changes,
        )
        self.assertIn(
            {"sourceFile": "frontend/package.json", "action": "added", "specifier": "axios",
             "version": "^1.0.0", "kind": "package-manifest"},
            changes,
        )

    def test_handles_files_without_text_patches_and_does_not_resolve_outside_paths(self):
        result = analyze_commit(
            "b" * 40,
            [
                {
                    "path": "src/app.js",
                    "status": "modified",
                    "additions": 1,
                    "deletions": 0,
                    "patch": "@@ -1 +1 @@\n+import secret from '../../../../outside';\n",
                },
                {
                    "path": "assets/logo.png",
                    "status": "modified",
                    "additions": 0,
                    "deletions": 0,
                    "patch": None,
                },
            ],
        )

        self.assertEqual(result["summary"]["changedFileCount"], 2)
        self.assertEqual(result["summary"]["internalLinkCount"], 0)
        self.assertFalse(result["files"][1]["patchAvailable"])
        self.assertTrue(any("could not be inspected" in warning for warning in result["warnings"]))


if __name__ == "__main__":
    unittest.main()
