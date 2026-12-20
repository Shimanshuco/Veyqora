import base64
import gzip
import json
import unittest

from fastapi import HTTPException

from app.main import PreCommitAnalysisRequest, analyze_precommit_request
from prediction_engine.risk_predictor import predict_risk


def encode_source_map(sources: dict[str, str]) -> str:
    encoded = json.dumps(sources, separators=(",", ":")).encode("utf-8")
    return base64.b64encode(gzip.compress(encoded)).decode("ascii")


def make_request(files: list[dict], sources: dict[str, str], base_files: dict[str, str]) -> PreCommitAnalysisRequest:
    base_sha = "a" * 40
    return PreCommitAnalysisRequest(
        commitSha=base_sha,
        baseCommitSha=base_sha,
        headCommitSha=base_sha,
        snapshotId="b" * 64,
        branch="feature/precommit",
        files=files,
        baseFiles=base_files,
        headSourcesBase64=encode_source_map(sources),
        repositoryWarnings=[],
    )


class PreCommitAnalysisTests(unittest.TestCase):
    def test_analyzes_uncommitted_shared_module_change_and_unchanged_dependents(self):
        files = [{
            "path": "src/config/api.ts",
            "status": "modified",
            "additions": 1,
            "deletions": 1,
            "patch": (
                "@@ -1 +1 @@\n"
                "-export const API_URL = '/old';\n"
                "+export const API_URL = '/new';\n"
            ),
        }]
        sources = {
            "src/config/api.ts": "export const API_URL = '/new';\n",
            "src/pages/SignIn.tsx": (
                "import { API_URL } from '../config/api';\n"
                "export function signIn() { return API_URL; }\n"
            ),
            "src/Authentication.tsx": (
                "import { signIn } from './pages/SignIn';\n"
                "export function authenticate() { return signIn(); }\n"
            ),
        }
        request = make_request(
            files,
            sources,
            {"src/config/api.ts": "export const API_URL = '/old';\n"},
        )

        report = analyze_precommit_request(request)

        self.assertEqual(report["analysisType"], "precommit")
        self.assertEqual(report["snapshotId"], "b" * 64)
        self.assertEqual(report["baseCommitSha"], request.baseCommitSha)
        self.assertEqual(report["headCommitSha"], request.headCommitSha)
        self.assertEqual(report["summary"]["changedFileCount"], 1)
        self.assertEqual(
            [finding["path"] for finding in report["dependencies"]["directAffectedFiles"]],
            ["src/pages/SignIn.tsx"],
        )
        self.assertEqual(
            report["dependencies"]["indirectAffectedFiles"][0]["dependencyPath"],
            ["src/config/api.ts", "src/pages/SignIn.tsx", "src/Authentication.tsx"],
        )
        self.assertTrue(report["dependencies"]["potentiallyAffectedFunctions"])
        self.assertEqual(report["riskPrediction"]["status"], "insufficient_data")
        self.assertIsNone(report["riskPrediction"]["failureLikelihood"])

    def test_detects_new_file_imports_and_function_signature_changes(self):
        files = [
            {
                "path": "src/lib/format.ts",
                "status": "modified",
                "additions": 1,
                "deletions": 1,
                "patch": "@@ -1 +1 @@\n-export function format(value: string): string;\n+export function format(value: string, locale?: string): string;\n",
            },
            {
                "path": "src/pages/NewPage.tsx",
                "status": "added",
                "additions": 2,
                "deletions": 0,
                "patch": "@@ -0,0 +1,2 @@\n+import { format } from '../lib/format';\n+export const title = format('hello');\n",
            },
        ]
        sources = {
            "src/lib/format.ts": "export function format(value: string, locale?: string): string { return value; }\n",
            "src/pages/NewPage.tsx": (
                "import { format } from '../lib/format';\n"
                "export const title = format('hello');\n"
            ),
        }
        request = make_request(
            files,
            sources,
            {"src/lib/format.ts": "export function format(value: string): string { return value; }\n"},
        )

        report = analyze_precommit_request(request)

        self.assertEqual(
            report["files"][0]["structureChanges"][0]["action"],
            "signature-changed",
        )
        self.assertEqual(report["files"][1]["status"], "added")
        self.assertTrue(any(
            change["action"] == "added"
            and change["specifier"] == "../lib/format"
            for change in report["dependencies"]["changes"]
        ))

    def test_precommit_uses_the_same_risk_features_and_gates_scores_without_history(self):
        files = [{
            "path": "src/tests/new.test.ts",
            "status": "added",
            "additions": 8,
            "deletions": 0,
        }]
        request = make_request(files, {"src/tests/new.test.ts": "export {};\n"}, {})

        report = analyze_precommit_request(request)

        self.assertEqual(report["riskPrediction"], predict_risk(files, []))
        self.assertEqual(report["riskPrediction"]["target"], "completed GitHub CI/check failure")
        self.assertIsNone(report["riskPrediction"]["failureScore"])

    def test_source_map_filters_environment_files_and_rejects_traversal(self):
        safe_request = make_request(
            [{"path": "src/main.ts", "status": "modified"}],
            {
                "src/main.ts": "export const value = 1;\n",
                ".env": "PRIVATE_VALUE=not-for-analysis\n",
            },
            {},
        )

        report = analyze_precommit_request(safe_request)

        self.assertEqual(report["summary"]["repositoryFileCount"], 1)
        self.assertTrue(any(".env" in warning for warning in report["warnings"]))

        unsafe_request = make_request(
            [{"path": "src/main.ts", "status": "modified"}],
            {"../outside.ts": "export const secret = true;\n"},
            {},
        )
        with self.assertRaises(HTTPException) as error:
            analyze_precommit_request(unsafe_request)
        self.assertEqual(error.exception.status_code, 400)

    def test_rejects_a_mismatched_base_commit_or_missing_snapshot_source_map(self):
        request = make_request(
            [{"path": "src/main.ts", "status": "modified"}],
            {"src/main.ts": "export const value = 1;\n"},
            {},
        )
        request.baseCommitSha = "c" * 40
        with self.assertRaises(HTTPException) as mismatch:
            analyze_precommit_request(request)
        self.assertEqual(mismatch.exception.status_code, 400)

        request = make_request(
            [{"path": "src/main.ts", "status": "modified"}],
            {"src/main.ts": "export const value = 1;\n"},
            {},
        )
        request.headSourcesBase64 = None
        with self.assertRaises(HTTPException) as missing_sources:
            analyze_precommit_request(request)
        self.assertEqual(missing_sources.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
