from collections import Counter
from pathlib import PurePosixPath

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    balanced_accuracy_score,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


MIN_TRAINING_COMMITS = 30
MIN_COMMITS_PER_OUTCOME = 5
MAX_EXPLANATION_FEATURES = 3

_SOURCE_EXTENSIONS = {".cjs", ".java", ".js", ".jsx", ".mjs", ".py", ".ts", ".tsx"}
_MANIFEST_NAMES = {
    "build.gradle",
    "build.gradle.kts",
    "package-lock.json",
    "package.json",
    "pipfile",
    "pom.xml",
    "pyproject.toml",
    "requirements.txt",
    "yarn.lock",
}
_FEATURES = (
    "changed_file_count",
    "source_file_count",
    "additions",
    "deletions",
    "test_file_count",
    "manifest_file_count",
    "renamed_file_count",
    "added_file_count",
    "deleted_file_count",
    "top_level_area_count",
    "language_count",
)
_FEATURE_LABELS = {
    "changed_file_count": "Changed files",
    "source_file_count": "Source files changed",
    "additions": "Added lines",
    "deletions": "Removed lines",
    "test_file_count": "Test files changed",
    "manifest_file_count": "Dependency manifests changed",
    "renamed_file_count": "Renamed files",
    "added_file_count": "Added files",
    "deleted_file_count": "Deleted files",
    "top_level_area_count": "Top-level areas touched",
    "language_count": "Languages changed",
}


def extract_commit_features(files: list[dict]) -> dict[str, float]:
    additions = 0
    deletions = 0
    test_file_count = 0
    manifest_file_count = 0
    renamed_file_count = 0
    added_file_count = 0
    deleted_file_count = 0
    source_file_count = 0
    top_level_areas = set()
    languages = set()

    for file in files:
        path = str(file.get("path", "")).replace("\\", "/")
        pure_path = PurePosixPath(path)
        name = pure_path.name.lower()
        parts = {part.lower() for part in pure_path.parts}
        extension = pure_path.suffix.lower()
        status = str(file.get("status", "")).lower()
        additions += max(0, int(file.get("additions", 0) or 0))
        deletions += max(0, int(file.get("deletions", 0) or 0))
        if extension in _SOURCE_EXTENSIONS:
            source_file_count += 1
            languages.add(extension)
        if (
            {"test", "tests", "__tests__"} & parts
            or ".test." in name
            or ".spec." in name
            or name.startswith("test_")
            or name.endswith("_test.py")
        ):
            test_file_count += 1
        if name in _MANIFEST_NAMES:
            manifest_file_count += 1
        if status == "renamed" or file.get("previousPath") or file.get("previous_filename"):
            renamed_file_count += 1
        if status == "added":
            added_file_count += 1
        if status == "removed":
            deleted_file_count += 1
        if pure_path.parts:
            top_level_areas.add(pure_path.parts[0].lower())

    return {
        "changed_file_count": float(len(files)),
        "source_file_count": float(source_file_count),
        "additions": float(additions),
        "deletions": float(deletions),
        "test_file_count": float(test_file_count),
        "manifest_file_count": float(manifest_file_count),
        "renamed_file_count": float(renamed_file_count),
        "added_file_count": float(added_file_count),
        "deleted_file_count": float(deleted_file_count),
        "top_level_area_count": float(len(top_level_areas)),
        "language_count": float(len(languages)),
    }


def _empty_prediction(
    status: str,
    reason: str,
    examples: list[dict],
    outcome_counts: Counter,
) -> dict:
    return {
        "status": status,
        "target": "completed GitHub CI/check failure",
        "model": "logistic_regression_baseline",
        "failureScore": None,
        "failureLikelihood": None,
        "reason": reason,
        "training": {
            "labeledCommitCount": len(examples),
            "successCount": outcome_counts["ci_pass"],
            "failureCount": outcome_counts["ci_failure"],
            "minimumCommitCount": MIN_TRAINING_COMMITS,
            "minimumPerOutcome": MIN_COMMITS_PER_OUTCOME,
        },
        "evaluation": None,
        "explanations": [],
    }


def predict_risk(current_files: list[dict], historical_commits: list[dict]) -> dict:
    deduplicated = {}
    for example in historical_commits:
        sha = example.get("commitSha")
        outcome = example.get("outcome")
        if (
            not isinstance(sha, str)
            or outcome not in {"ci_pass", "ci_failure"}
            or sha in deduplicated
            or not isinstance(example.get("files"), list)
            or not example["files"]
        ):
            continue
        deduplicated[sha] = example

    examples = list(deduplicated.values())
    outcome_counts = Counter(example["outcome"] for example in examples)
    if len(examples) < MIN_TRAINING_COMMITS:
        return _empty_prediction(
            "insufficient_data",
            (
                f"Only {len(examples)} labeled historical commits are available; "
                f"at least {MIN_TRAINING_COMMITS} are required."
            ),
            examples,
            outcome_counts,
        )
    if min(outcome_counts["ci_pass"], outcome_counts["ci_failure"]) < MIN_COMMITS_PER_OUTCOME:
        return _empty_prediction(
            "insufficient_data",
            (
                f"At least {MIN_COMMITS_PER_OUTCOME} successful and "
                f"{MIN_COMMITS_PER_OUTCOME} failed commits are required."
            ),
            examples,
            outcome_counts,
        )

    labels = np.array([1 if item["outcome"] == "ci_failure" else 0 for item in examples])
    feature_rows = [
        extract_commit_features(example["files"])
        for example in examples
    ]
    feature_names = list(_FEATURES)
    training_matrix = np.array([
        [features[name] for name in feature_names]
        for features in feature_rows
    ], dtype=float)
    current_features = extract_commit_features(current_files)
    current_vector = np.array(
        [[current_features[name] for name in feature_names]],
        dtype=float,
    )
    fold_count = min(5, outcome_counts["ci_pass"], outcome_counts["ci_failure"])
    cross_validation = StratifiedKFold(n_splits=fold_count, shuffle=True, random_state=42)
    classifier = make_pipeline(
        StandardScaler(),
        LogisticRegression(
            class_weight="balanced",
            max_iter=1000,
            random_state=42,
        ),
    )
    validation_probabilities = cross_val_predict(
        classifier,
        training_matrix,
        labels,
        cv=cross_validation,
        method="predict_proba",
    )[:, 1]
    validation_predictions = (validation_probabilities >= 0.5).astype(int)
    evaluation = {
        "method": f"{fold_count}-fold stratified cross-validation",
        "accuracy": round(float(accuracy_score(labels, validation_predictions)), 3),
        "balancedAccuracy": round(float(balanced_accuracy_score(labels, validation_predictions)), 3),
        "precision": round(float(precision_score(labels, validation_predictions, zero_division=0)), 3),
        "recall": round(float(recall_score(labels, validation_predictions, zero_division=0)), 3),
        "f1": round(float(f1_score(labels, validation_predictions, zero_division=0)), 3),
        "rocAuc": round(float(roc_auc_score(labels, validation_probabilities)), 3),
    }
    if evaluation["rocAuc"] <= 0.5:
        result = _empty_prediction(
            "not_predictive",
            "Cross-validated ROC-AUC did not exceed chance; the risk score is withheld.",
            examples,
            outcome_counts,
        )
        result["evaluation"] = evaluation
        return result

    classifier.fit(training_matrix, labels)
    estimator = classifier.named_steps["logisticregression"]
    scaler = classifier.named_steps["standardscaler"]
    scaled_current = scaler.transform(current_vector)[0]
    log_odds_contributions = scaled_current * estimator.coef_[0]
    ranked_features = sorted(
        zip(feature_names, log_odds_contributions, strict=True),
        key=lambda item: abs(item[1]),
        reverse=True,
    )
    explanations = [
        {
            "feature": _FEATURE_LABELS[name],
            "value": int(current_features[name]),
            "direction": "increases" if contribution > 0 else "lowers",
        }
        for name, contribution in ranked_features[:MAX_EXPLANATION_FEATURES]
        if abs(contribution) > 0.05
    ]

    failure_likelihood = float(classifier.predict_proba(current_vector)[0, 1])
    failure_score = round(failure_likelihood * 100, 1)
    return {
        "status": "evaluated",
        "target": "completed GitHub CI/check failure",
        "model": "logistic_regression_baseline",
        "failureScore": failure_score,
        "failureLikelihood": round(failure_likelihood, 3),
        "reason": (
            "Estimate uses completed historical GitHub check outcomes. "
            "The score is uncalibrated and is not a guaranteed failure."
        ),
        "training": {
            "labeledCommitCount": len(examples),
            "successCount": outcome_counts["ci_pass"],
            "failureCount": outcome_counts["ci_failure"],
            "minimumCommitCount": MIN_TRAINING_COMMITS,
            "minimumPerOutcome": MIN_COMMITS_PER_OUTCOME,
        },
        "evaluation": evaluation,
        "explanations": explanations,
    }
