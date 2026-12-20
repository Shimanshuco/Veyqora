import { config } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';

const analysisTimeoutMs = 120000;

async function analyzeAt(endpoint, commit, expectedCommitSha, preCommitSnapshot = null) {
  let response;
  try {
    response = await fetch(`${config.analysisEngineUrl.replace(/\/$/, '')}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(commit),
      signal: AbortSignal.timeout(analysisTimeoutMs),
    });
  } catch {
    throw new HttpError(503, 'Code analysis is unavailable. Start the analysis service and try again.');
  }

  if (response.status === 413) {
    throw new HttpError(413, 'This code-change snapshot exceeds the analysis service size limit.');
  }
  if (!response.ok) {
    throw new HttpError(502, 'The code analysis service could not analyze this code change.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, 'The code analysis service returned an invalid response.');
  }
  const riskPrediction = result.riskPrediction;
  if (
    result.commitSha !== expectedCommitSha
    || (preCommitSnapshot !== null
      && (
        result.analysisType !== 'precommit'
        || result.snapshotId !== preCommitSnapshot.snapshotId
        || result.baseCommitSha !== preCommitSnapshot.baseCommitSha
        || result.headCommitSha !== preCommitSnapshot.headCommitSha
        || result.branch !== preCommitSnapshot.branch
      ))
    || !Array.isArray(result.files)
    || !Array.isArray(result.warnings)
    || typeof result.summary !== 'object'
    || !result.dependencies
    || !Array.isArray(result.dependencies.changes)
    || !Array.isArray(result.dependencies.links)
    || !Array.isArray(result.dependencies.manifests)
    || !Array.isArray(result.dependencies.directAffectedFiles)
    || !Array.isArray(result.dependencies.indirectAffectedFiles)
    || !Array.isArray(result.dependencies.referencedModules)
    || !Array.isArray(result.dependencies.potentiallyAffectedFunctions)
    || !Array.isArray(result.dependencies.unresolvedImports)
    || !Array.isArray(result.dependencies.dynamicImports)
    || !Array.isArray(result.dependencies.impactGraph?.nodes)
    || !Array.isArray(result.dependencies.impactGraph?.edges)
    || !Array.isArray(result.analysisLimitations)
    || !riskPrediction
    || !['evaluated', 'insufficient_data', 'not_predictive'].includes(riskPrediction.status)
    || typeof riskPrediction.reason !== 'string'
    || !Array.isArray(riskPrediction.explanations)
    || !Number.isInteger(riskPrediction.training?.labeledCommitCount)
    || riskPrediction.training.labeledCommitCount < 0
    || !Number.isInteger(riskPrediction.training?.successCount)
    || riskPrediction.training.successCount < 0
    || !Number.isInteger(riskPrediction.training?.failureCount)
    || riskPrediction.training.failureCount < 0
    || typeof result.isRiskPrediction !== 'boolean'
  ) {
    throw new HttpError(502, 'The code analysis service returned an incomplete report.');
  }
  if (
    (riskPrediction.status === 'evaluated'
      && (
        !Number.isFinite(riskPrediction.failureScore)
        || riskPrediction.failureScore < 0
        || riskPrediction.failureScore > 100
        || !Number.isFinite(riskPrediction.failureLikelihood)
        || riskPrediction.failureLikelihood < 0
        || riskPrediction.failureLikelihood > 1
        || typeof riskPrediction.evaluation?.method !== 'string'
        || !['accuracy', 'balancedAccuracy', 'precision', 'recall', 'f1', 'rocAuc'].every((metric) => (
          Number.isFinite(riskPrediction.evaluation[metric])
          && riskPrediction.evaluation[metric] >= 0
          && riskPrediction.evaluation[metric] <= 1
        ))
      ))
    || (riskPrediction.status !== 'evaluated'
      && (riskPrediction.failureScore !== null || riskPrediction.failureLikelihood !== null))
    || result.isRiskPrediction !== (riskPrediction.status === 'evaluated')
  ) {
    throw new HttpError(502, 'The code analysis service returned an invalid risk prediction.');
  }

  return result;
}

export function analyzeCommitChanges(commit) {
  return analyzeAt('/analyze/commit', commit, commit.commitSha);
}

export function analyzePreCommitChanges(snapshot) {
  return analyzeAt('/analyze/precommit', {
    commitSha: snapshot.baseCommitSha,
    baseCommitSha: snapshot.baseCommitSha,
    headCommitSha: snapshot.headCommitSha,
    snapshotId: snapshot.snapshotId,
    branch: snapshot.branch,
    files: snapshot.files,
    filesTruncated: false,
    headSourcesBase64: snapshot.headSourcesBase64,
    baseFiles: snapshot.baseFiles,
    historicalCommits: snapshot.historicalCommits,
    repositoryWarnings: snapshot.repositoryWarnings,
  }, snapshot.baseCommitSha, snapshot);
}
