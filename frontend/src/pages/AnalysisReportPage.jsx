import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import RiskScoreGauge from '../components/RiskScoreGauge.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { githubRequest } from '../api/github.js';

function formatDate(value) {
  if (!value) return 'Date unavailable';
  return new Date(value).toLocaleString();
}

function formatMetric(value) {
  return `${Math.round(value * 100)}%`;
}

function FindingList({ title, findings, emptyMessage }) {
  return (
    <section className="report-section">
      <h2>{title}</h2>
      {findings.length === 0 ? (
        <p className="muted-message">{emptyMessage}</p>
      ) : (
        <ul className="report-finding-list">
          {findings.map((finding, index) => (
            <li key={`${finding.path}:${index}`}>
              <code>{finding.path}</code>
              {finding.dependencyPath?.length > 0 && (
                <p>
                  {finding.dependencyPath.join(' → ')}
                  {finding.dependencyPathTruncated ? ' → … (path shortened)' : ''}
                </p>
              )}
              {finding.evidence?.map((evidence, evidenceIndex) => (
                <p key={`${finding.path}:evidence:${evidenceIndex}`}>
                  {evidence.fromFile && evidence.toFile
                    ? `${evidence.fromFile} imports ${evidence.toFile}`
                    : `Imports ${evidence.specifier || 'module'}${evidence.line ? ` at line ${evidence.line}` : ''}`}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function AnalysisReportPage() {
  const { analysisId } = useParams();
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    async function loadReport() {
      try {
        const result = await githubRequest(`/analyses/${encodeURIComponent(analysisId)}`);
        if (
          !Array.isArray(result?.files)
          || !result.dependencies
          || !Array.isArray(result.dependencies.changes)
          || !Array.isArray(result.dependencies.directAffectedFiles)
          || !Array.isArray(result.dependencies.indirectAffectedFiles)
          || !Array.isArray(result.dependencies.potentiallyAffectedFunctions)
          || !Array.isArray(result.warnings)
          || !Array.isArray(result.analysisLimitations)
          || !result.riskPrediction
        ) {
          throw new Error('The saved analysis report is incomplete.');
        }
        if (active) setReport(result);
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }

    loadReport();
    return () => {
      active = false;
    };
  }, [analysisId]);

  const prediction = report?.riskPrediction;
  const evaluation = prediction?.evaluation;

  return (
    <main className="dashboard-page report-page">
      <header className="topbar print-hidden">
        <Brand />
        <div className="header-actions">
          <ThemeToggle />
          <Link className="text-link" to="/dashboard">Back to dashboard</Link>
          <button className="button button-quiet" onClick={() => window.print()} type="button">
            Print report
          </button>
        </div>
      </header>

      <section className="report-page-content">
        {loading ? (
          <p className="muted-message" role="status">Loading saved risk report…</p>
        ) : error ? (
          <div className="report-error" role="alert">
            <h1>Report unavailable</h1>
            <p>{error}</p>
            <Link className="text-link" to="/dashboard">Return to dashboard</Link>
          </div>
        ) : report ? (
          <>
            <p className="eyebrow print-hidden">VISUAL RISK REPORT</p>
            <div className="report-title-row">
              <div>
                <p className="report-repository">{report.repositoryFullName}</p>
                <h1>{report.commitSummary || 'Code change analysis'}</h1>
                <p className="report-meta">
                  Commit {report.commitSha.slice(0, 7)} · Analyzed {formatDate(report.analyzedAt)}
                </p>
              </div>
              <span className="count-badge">{report.summary.changedFileCount} changed files</span>
            </div>

            <section className="report-hero dashboard-panel" aria-labelledby="report-risk-title">
              <div className="report-hero-copy">
                <p className="eyebrow">MODEL OUTPUT</p>
                <h2 id="report-risk-title">Completed CI/check failure estimate</h2>
                {prediction.status === 'evaluated' ? (
                  <>
                    <p>
                      Based on {prediction.training.labeledCommitCount} labeled commits
                      {' '}({prediction.training.successCount} passed, {prediction.training.failureCount} failed).
                    </p>
                    <p className="report-caveat">
                      This score is uncalibrated. It is not a guaranteed failure or a prediction of every possible side effect.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="report-no-score">
                      {prediction.status === 'not_predictive'
                        ? 'No score: cross-validation did not find predictive signal above chance.'
                        : 'No score: the repository does not yet have enough labeled history.'}
                    </p>
                    <p>{prediction.reason}</p>
                    <p>
                      Available labels: {prediction.training.labeledCommitCount}
                      {' '}({prediction.training.successCount} passed, {prediction.training.failureCount} failed).
                    </p>
                  </>
                )}
              </div>
              {prediction.status === 'evaluated' && (
                <RiskScoreGauge score={prediction.failureScore} />
              )}
            </section>

            {evaluation && (
              <section className="report-section" aria-labelledby="validation-title">
                <div className="report-section-heading">
                  <div>
                    <p className="eyebrow">MODEL CHECK</p>
                    <h2 id="validation-title">Cross-validation metrics</h2>
                  </div>
                  <span className="count-badge">{evaluation.method}</span>
                </div>
                <div className="report-metrics">
                  {[
                    ['ROC-AUC', evaluation.rocAuc],
                    ['Accuracy', evaluation.accuracy],
                    ['Balanced accuracy', evaluation.balancedAccuracy],
                    ['Precision', evaluation.precision],
                    ['Recall', evaluation.recall],
                    ['F1', evaluation.f1],
                  ].map(([label, value]) => (
                    <article className="report-metric" key={label}>
                      <span>{label}</span>
                      <strong>{formatMetric(value)}</strong>
                    </article>
                  ))}
                </div>
                <p className="report-caveat">
                  These are validation metrics on this limited history, not a guarantee of future performance.
                  Related commits may appear in both training and validation folds.
                </p>
              </section>
            )}

            {prediction.explanations?.length > 0 && (
              <section className="report-section">
                <h2>Features influencing this estimate</h2>
                <ul className="report-explanation-list">
                  {prediction.explanations.map((item) => (
                    <li key={item.feature}>
                      <strong>{item.feature}</strong>
                      <span>{item.value}</span>
                      <span>This feature {item.direction} the estimate.</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="report-section">
              <div className="report-section-heading">
                <div>
                  <p className="eyebrow">CHANGE SURFACE</p>
                  <h2>Impact summary</h2>
                </div>
              </div>
              <div className="report-metrics">
                {[
                  ['Changed files', report.summary.changedFileCount],
                  ['Import changes', report.summary.dependencyChangeCount],
                  ['Direct dependents', report.summary.directAffectedFileCount ?? 0],
                  ['Indirect dependents', report.summary.indirectAffectedFileCount ?? 0],
                  ['Source files scanned', report.summary.repositoryFileCount ?? 0],
                ].map(([label, value]) => (
                  <article className="report-metric" key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </article>
                ))}
              </div>
            </section>

            <section className="report-section">
              <h2>Changed files</h2>
              <ul className="report-file-list">
                {report.files.map((file) => (
                  <li key={file.path}>
                    <div>
                      <code>{file.path}</code>
                      <span className={`analysis-status status-${file.status}`}>{file.status}</span>
                    </div>
                    <span>{file.language} · +{file.additions} / -{file.deletions}</span>
                  </li>
                ))}
              </ul>
            </section>

            <FindingList
              emptyMessage="No direct dependents were found."
              findings={report.dependencies.directAffectedFiles}
              title="Directly affected files"
            />
            <FindingList
              emptyMessage="No transitive dependents were found."
              findings={report.dependencies.indirectAffectedFiles}
              title="Indirectly affected files"
            />

            {report.dependencies.potentiallyAffectedFunctions.length > 0 && (
              <section className="report-section">
                <h2>Potentially affected functions</h2>
                <ul className="report-finding-list">
                  {report.dependencies.potentiallyAffectedFunctions.map((finding, index) => (
                    <li key={`${finding.file}:${finding.qualifiedName}:${index}`}>
                      <code>{finding.file}:{finding.line} · {finding.qualifiedName}</code>
                      <p>
                        Uses {finding.evidence.symbols.join(', ')} imported from {finding.relatedModule}
                        {finding.dependencyPath.length > 0
                          ? ` via ${finding.dependencyPath.join(' → ')}`
                          : ''}.
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {report.dependencies.changes.length > 0 && (
              <section className="report-section">
                <h2>Import and dependency changes</h2>
                <ul className="report-file-list">
                  {report.dependencies.changes.map((change, index) => (
                    <li key={`${change.sourceFile}:${change.specifier}:${index}`}>
                      <div>
                        <code>{change.specifier || 'Dynamic import'}</code>
                        <span className={`analysis-status action-${change.action}`}>{change.action}</span>
                      </div>
                      <span>
                        {change.sourceFile}
                        {change.targetFile ? ` → ${change.targetFile}` : ''}
                        {change.line ? ` · line ${change.line}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {(report.warnings.length > 0 || report.analysisLimitations.length > 0) && (
              <section className="report-section">
                <h2>Limitations and warnings</h2>
                <ul className="report-warning-list">
                  {[...report.analysisLimitations, ...report.warnings].map((warning, index) => (
                    <li key={`${index}:${warning}`}>{warning}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : null}
      </section>
    </main>
  );
}
