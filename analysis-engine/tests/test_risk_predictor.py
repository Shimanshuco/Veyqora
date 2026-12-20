import unittest

from app.main import CommitAnalysisRequest, analyze_commit_request
from prediction_engine.risk_predictor import extract_commit_features, predict_risk


class RiskPredictorTests(unittest.TestCase):
    def test_returns_no_score_when_labeled_history_is_insufficient(self):
        prediction = predict_risk(
            [{"path": "src/main.ts", "status": "modified", "additions": 2, "deletions": 1}],
            [],
        )

        self.assertEqual(prediction["status"], "insufficient_data")
        self.assertIsNone(prediction["failureScore"])
        self.assertIn("at least 30", prediction["reason"])

    def test_withholds_score_when_cross_validation_is_at_chance(self):
        history = [
            {
                "commitSha": f"{index:040x}",
                "outcome": "ci_failure" if index % 2 else "ci_pass",
                "files": [{"path": "src/main.js", "status": "modified", "additions": 1, "deletions": 1}],
            }
            for index in range(30)
        ]

        prediction = predict_risk(
            [{"path": "src/main.js", "status": "modified", "additions": 1, "deletions": 1}],
            history,
        )

        self.assertEqual(prediction["status"], "not_predictive")
        self.assertIsNone(prediction["failureScore"])
        self.assertEqual(prediction["evaluation"]["rocAuc"], 0.5)

    def test_trains_evaluates_and_explains_a_baseline_on_labeled_history(self):
        history = []
        for index in range(30):
            is_failure = index >= 15
            file_count = 5 if is_failure else 1
            history.append({
                "commitSha": f"{index:040x}",
                "outcome": "ci_failure" if is_failure else "ci_pass",
                "files": [
                    {
                        "path": f"src/{'tests' if is_failure and file_index == 0 else 'app'}/file-{file_index}.ts",
                        "status": "modified",
                        "additions": 80 if is_failure else 1,
                        "deletions": 30 if is_failure else 0,
                    }
                    for file_index in range(file_count)
                ],
            })

        prediction = predict_risk(
            [
                {"path": "src/tests/new.test.ts", "status": "modified", "additions": 100, "deletions": 20},
                {"path": "src/app/service.ts", "status": "modified", "additions": 60, "deletions": 10},
            ],
            history,
        )

        self.assertEqual(prediction["status"], "evaluated")
        self.assertIsInstance(prediction["failureScore"], float)
        self.assertGreater(prediction["evaluation"]["rocAuc"], 0.5)
        self.assertEqual(prediction["training"]["labeledCommitCount"], 30)
        self.assertTrue(prediction["explanations"])

    def test_extracts_only_bounded_change_metadata_features(self):
        features = extract_commit_features([
            {
                "path": "frontend/src/components/SignIn.test.tsx",
                "status": "modified",
                "additions": 4,
                "deletions": 2,
            },
            {
                "path": "frontend/package.json",
                "status": "renamed",
                "previousPath": "package.json",
                "additions": 1,
                "deletions": 1,
            },
        ])

        self.assertEqual(features["changed_file_count"], 2)
        self.assertEqual(features["source_file_count"], 1)
        self.assertEqual(features["additions"], 5)
        self.assertEqual(features["test_file_count"], 1)
        self.assertEqual(features["manifest_file_count"], 1)
        self.assertEqual(features["renamed_file_count"], 1)

    def test_analysis_endpoint_includes_the_evaluated_prediction(self):
        history = []
        for index in range(30):
            is_failure = index >= 15
            history.append({
                "commitSha": f"{index:040x}",
                "outcome": "ci_failure" if is_failure else "ci_pass",
                "files": [
                    {
                        "path": f"src/{'tests' if is_failure else 'app'}/file-{file_index}.ts",
                        "status": "modified",
                        "additions": 50 if is_failure else 1,
                        "deletions": 10 if is_failure else 0,
                    }
                    for file_index in range(4 if is_failure else 1)
                ],
            })
        request = CommitAnalysisRequest(
            commitSha="a" * 40,
            files=[{
                "path": "src/tests/new.test.ts",
                "status": "modified",
                "additions": 30,
                "deletions": 4,
            }],
            historicalCommits=history,
        )

        report = analyze_commit_request(request)

        self.assertEqual(report["riskPrediction"]["status"], "evaluated")
        self.assertTrue(report["isRiskPrediction"])
        self.assertIn("cross-validation", report["riskPrediction"]["evaluation"]["method"])


if __name__ == "__main__":
    unittest.main()
