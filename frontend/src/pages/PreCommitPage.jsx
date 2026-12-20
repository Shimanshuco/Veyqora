import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import DependencyGraph from '../components/DependencyGraph.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { companionRequest, preCommitRequest } from '../api/preCommit.js';

const companionUrl = import.meta.env.VITE_LOCAL_COMPANION_URL || 'http://127.0.0.1:8731';

function formatTime(value) {
  return value ? new Date(value).toLocaleTimeString() : 'Not refreshed yet';
}

function statusLabel(status) {
  return status === 'renamed' ? 'Renamed' : status[0].toUpperCase() + status.slice(1);
}

function FindingList({ findings, emptyText }) {
  if (findings.length === 0) return <p className="muted-message">{emptyText}</p>;
  return (
    <ul className="precommit-findings">
      {findings.map((finding, index) => (
        <li key={`${finding.path}:${index}`}>
          <code>{finding.path}</code>
          {finding.depth !== undefined && <span className="precommit-depth">Depth {finding.depth}</span>}
          {finding.dependencyPath?.length > 0 && (
            <p className="precommit-path">{finding.dependencyPath.join(' → ')}</p>
          )}
          {finding.evidence?.map((evidence, evidenceIndex) => (
            <p className="precommit-evidence" key={`${finding.path}:evidence:${evidenceIndex}`}>
              {evidence.fromFile && evidence.toFile
                ? `${evidence.fromFile} imports ${evidence.toFile}`
                : `Imports ${evidence.specifier || 'module'}${evidence.line ? ` at line ${evidence.line}` : ''}`}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

export default function PreCommitPage() {
  const [pairingCode, setPairingCode] = useState('');
  const [pairingInput, setPairingInput] = useState('');
  const [baseCommitInput, setBaseCommitInput] = useState('');
  const [snapshot, setSnapshot] = useState(null);
  const [selectedPath, setSelectedPath] = useState('');
  const [report, setReport] = useState(null);
  const [reportStale, setReportStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');

  const selectedFile = useMemo(
    () => snapshot?.files.find((file) => file.path === selectedPath) ?? snapshot?.files[0] ?? null,
    [snapshot, selectedPath],
  );

  const loadSnapshot = useCallback(async (code, baseCommit = '') => {
    const query = baseCommit ? `?baseCommit=${encodeURIComponent(baseCommit)}` : '';
    const response = await companionRequest(`/api/v1/snapshot${query}`, code);
    const nextSnapshot = { ...response, capturedAt: new Date().toISOString() };
    setSnapshot(nextSnapshot);
    setSelectedPath((currentPath) => (
      nextSnapshot.files.some((file) => file.path === currentPath)
        ? currentPath
        : nextSnapshot.files[0]?.path ?? ''
    ));
    setReportStale((currentStale) => (
      currentStale || Boolean(report && report.snapshotId !== nextSnapshot.snapshotId)
    ));
    setBaseCommitInput(nextSnapshot.baseCommitSha);
    return nextSnapshot;
  }, [report]);

  async function handlePair(event) {
    event.preventDefault();
    setError('');
    setRefreshing(true);
    const code = pairingInput.trim();
    try {
      await loadSnapshot(code);
      setPairingCode(code);
      setPairingInput('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setRefreshing(false);
    }
  }

  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!pairingCode) return null;
    if (!quiet) {
      setError('');
      setRefreshing(true);
    }
    try {
      return await loadSnapshot(pairingCode, baseCommitInput);
    } catch (requestError) {
      if (!quiet) setError(requestError.message);
      return null;
    } finally {
      if (!quiet) setRefreshing(false);
    }
  }, [baseCommitInput, loadSnapshot, pairingCode]);

  useEffect(() => {
    if (!pairingCode) return undefined;
    const timer = window.setInterval(() => {
      refresh({ quiet: true });
    }, 30000);
    return () => window.clearInterval(timer);
  }, [pairingCode, refresh]);

  async function analyzeBeforeCommit() {
    if (!snapshot || !pairingCode || snapshot.files.length === 0) return;
    setError('');
    setAnalyzing(true);
    setReportStale(false);
    try {
      const currentSnapshot = await loadSnapshot(pairingCode, baseCommitInput);
      if (!currentSnapshot || currentSnapshot.files.length === 0) {
        setReport(null);
        return;
      }
      const context = await companionRequest('/api/v1/analysis-context', pairingCode, {
        method: 'POST',
        body: JSON.stringify({
          snapshotId: currentSnapshot.snapshotId,
          baseCommitSha: currentSnapshot.baseCommitSha,
        }),
      });
      if (context.snapshotId !== currentSnapshot.snapshotId) {
        throw new Error('The local working tree changed. Refresh and retry the analysis.');
      }
      const result = await preCommitRequest('/analyses', {
        method: 'POST',
        body: JSON.stringify(context),
      });
      setReport(result);
      setReportStale(false);
    } catch (requestError) {
      setError(requestError.message);
      if (requestError.message.toLowerCase().includes('working tree changed')) {
        setReportStale(true);
        await refresh();
      }
    } finally {
      setAnalyzing(false);
    }
  }

  function disconnectCompanion() {
    setPairingCode('');
    setPairingInput('');
    setSnapshot(null);
    setSelectedPath('');
    setReport(null);
    setReportStale(false);
    setError('');
  }

  const summary = snapshot?.summary;
  const dependencies = report?.dependencies;
  const directAffected = dependencies?.directAffectedFiles ?? [];
  const indirectAffected = dependencies?.indirectAffectedFiles ?? [];
  const affectedTests = [...directAffected, ...indirectAffected]
    .filter((finding) => /(^|[/_.-])(test|tests|spec|specs)([/_.-]|$)/i.test(finding.path));
  const prediction = report?.riskPrediction;

  return (
    <main className="dashboard-page precommit-page">
      <header className="topbar">
        <Brand />
        <div className="header-actions">
          <ThemeToggle />
          <Link className="text-link" to="/dashboard">Back to dashboard</Link>
        </div>
      </header>

      <section className="precommit-content">
        <div className="precommit-heading">
          <div>
            <p className="eyebrow">WORKING-TREE ANALYSIS</p>
            <h1>Pre-Commit Analyzer</h1>
            <p className="intro">
              Review local Git changes and their potential impact before making a commit.
              VEYQORA reads your selected repository; it never commits or pushes.
            </p>
          </div>
          {pairingCode && (
            <span className="precommit-live-badge"><span /> Companion paired</span>
          )}
        </div>

        <section className="precommit-privacy-note" aria-label="Local repository data handling">
          <strong>Local-first, explicit analysis</strong>
          <span>
            The companion is restricted to the repository you launch it with. Clicking Analyze sends
            supported source files and module config needed for the repository-wide dependency graph—not
            Git history, binaries, or dependency folders. Secrets and environment files are withheld.
          </span>
        </section>

        {!pairingCode ? (
          <section className="dashboard-panel precommit-pair-panel">
            <div className="precommit-section-heading">
              <div>
                <p className="eyebrow">CONNECT LOCAL REPOSITORY</p>
                <h2>Pair with the companion</h2>
              </div>
              <span className="precommit-step">01</span>
            </div>
            <p className="muted-message">
              Start the companion for one local Git repository, then paste its one-time pairing code.
              It listens only on your computer at <code>{companionUrl}</code>.
            </p>
            <div className="precommit-command">
              <code>cd .\local-companion<br />npm start -- --repo "C:\path\to\your\repository"</code>
            </div>
            <form className="precommit-pair-form" onSubmit={handlePair}>
              <label htmlFor="precommit-pairing-code">One-time pairing code</label>
              <input
                autoComplete="off"
                id="precommit-pairing-code"
                onChange={(event) => setPairingInput(event.target.value)}
                placeholder="Paste code printed by the local companion"
                required
                type="password"
                value={pairingInput}
              />
              <button className="button" disabled={refreshing} type="submit">
                {refreshing ? 'Connecting…' : 'Connect local repository'}
              </button>
            </form>
            <p className="precommit-pair-footnote">
              Pairing code is kept in memory only and cleared when you disconnect or close this page.
            </p>
          </section>
        ) : (
          <>
            <section className="dashboard-panel precommit-repository-panel">
              <div className="precommit-repository-identity">
                <span className="precommit-repo-icon" aria-hidden="true">⌘</span>
                <div>
                  <p className="eyebrow">SELECTED LOCAL REPOSITORY</p>
                  <h2>{snapshot?.repository.name ?? 'Repository'}</h2>
                  <p className="precommit-repository-meta">
                    Branch <code>{snapshot?.branch ?? '—'}</code>
                    {snapshot?.repository.remote && (
                      <> · GitHub origin <code>{snapshot.repository.remote.owner}/{snapshot.repository.remote.repository}</code></>
                    )}
                  </p>
                </div>
              </div>
              <div className="precommit-repository-actions">
                <span className="precommit-refresh-time">Updated {formatTime(snapshot?.capturedAt)}</span>
                <button className="button button-quiet" disabled={refreshing} onClick={() => refresh()} type="button">
                  {refreshing ? 'Refreshing…' : 'Refresh changes'}
                </button>
                <button className="text-button" onClick={disconnectCompanion} type="button">Disconnect</button>
              </div>
              <div className="precommit-base-selector">
                <label htmlFor="precommit-base-sha">Compare against base commit</label>
                <input
                  autoComplete="off"
                  id="precommit-base-sha"
                  maxLength={64}
                  onChange={(event) => setBaseCommitInput(event.target.value)}
                  placeholder="Defaults to current HEAD"
                  value={baseCommitInput}
                />
                <p>Leave unchanged for pre-commit analysis against HEAD. Any custom base includes all changes since that commit.</p>
              </div>
            </section>

            {summary && (
              <section className="precommit-metrics" aria-label="Working-tree change summary">
                {[
                  ['Changed files', summary.changedFileCount],
                  ['Added', summary.addedFileCount],
                  ['Modified', summary.modifiedFileCount],
                  ['Deleted / renamed', `${summary.deletedFileCount} / ${summary.renamedFileCount}`],
                  ['Lines added', summary.additions],
                  ['Lines removed', summary.deletions],
                ].map(([label, value]) => (
                  <article className="precommit-metric" key={label}>
                    <span>{label}</span><strong>{value}</strong>
                  </article>
                ))}
              </section>
            )}

            {reportStale && (
              <div className="precommit-stale" role="status">
                Working-tree changes differ from the last report. Refresh and analyze again for an up-to-date estimate.
              </div>
            )}

            <div className="precommit-workspace">
              <section className="dashboard-panel precommit-file-panel" aria-labelledby="precommit-files-title">
                <div className="precommit-section-heading">
                  <div>
                    <p className="eyebrow">WORKING TREE</p>
                    <h2 id="precommit-files-title">Changed files</h2>
                  </div>
                  <span className="count-badge">{snapshot?.files.length ?? 0}</span>
                </div>
                {snapshot?.files.length ? (
                  <div className="precommit-file-list">
                    {snapshot.files.map((file) => (
                      <button
                        aria-pressed={selectedFile?.path === file.path}
                        className={`precommit-file-row ${selectedFile?.path === file.path ? 'selected' : ''}`}
                        key={`${file.status}:${file.path}`}
                        onClick={() => setSelectedPath(file.path)}
                        type="button"
                      >
                        <span className={`precommit-status status-${file.status}`}>{file.status[0].toUpperCase()}</span>
                        <span className="precommit-file-copy">
                          <code>{file.path}</code>
                          {file.previousPath && <small>from {file.previousPath}</small>}
                        </span>
                        <span className="precommit-line-count">
                          <b>+{file.additions}</b> <i>−{file.deletions}</i>
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="precommit-empty">
                    <strong>No changes against the selected base</strong>
                    <p>Save your changes in the local repository, then refresh to detect them.</p>
                  </div>
                )}
              </section>

              <section className="dashboard-panel precommit-diff-panel" aria-labelledby="precommit-diff-title">
                <div className="precommit-section-heading">
                  <div>
                    <p className="eyebrow">UNIFIED DIFF</p>
                    <h2 id="precommit-diff-title">{selectedFile?.path ?? 'Select a changed file'}</h2>
                  </div>
                  {selectedFile && <span className={`precommit-file-status status-${selectedFile.status}`}>{statusLabel(selectedFile.status)}</span>}
                </div>
                {selectedFile?.redacted ? (
                  <p className="precommit-redacted">Sensitive-file contents are withheld from the diff and analysis context.</p>
                ) : selectedFile?.patch ? (
                  <pre className="precommit-diff" aria-label={`Diff for ${selectedFile.path}`}>
                    {selectedFile.patch.split('\n').map((line, index) => (
                      <span
                        className={`precommit-diff-line ${line.startsWith('+') && !line.startsWith('+++') ? 'line-added' : ''} ${line.startsWith('-') && !line.startsWith('---') ? 'line-removed' : ''} ${line.startsWith('@@') ? 'line-hunk' : ''}`}
                        key={`${index}:${line.slice(0, 24)}`}
                      >{line || ' '}</span>
                    ))}
                  </pre>
                ) : (
                  <p className="muted-message">No text diff is available for this file.</p>
                )}
              </section>
            </div>

            <section className="precommit-action-bar">
              <div>
                <strong>Ready to review impact?</strong>
                <span>Analyze the exact working-tree snapshot; no commit is created.</span>
              </div>
              <button
                className="button precommit-analyze-button"
                disabled={analyzing || refreshing || !snapshot?.files.length}
                onClick={analyzeBeforeCommit}
                type="button"
              >
                {analyzing ? 'Analyzing snapshot…' : 'Analyze Before Commit'}
              </button>
            </section>

            {snapshot?.repositoryWarnings?.length > 0 && (
              <ul className="precommit-warning-list" aria-label="Repository scan notes">
                {snapshot.repositoryWarnings.map((warning, index) => <li key={`${index}:${warning}`}>{warning}</li>)}
              </ul>
            )}

            {report && (
              <section className="precommit-report" aria-labelledby="precommit-report-title">
                <div className="precommit-report-heading">
                  <div>
                    <p className="eyebrow">SNAPSHOT {report.snapshotId.slice(0, 12)}</p>
                    <h2 id="precommit-report-title">Potential impact report</h2>
                    <p>Base {report.baseCommitSha.slice(0, 12)} · Head {report.headCommitSha.slice(0, 12)} · Branch {report.repository.branch}</p>
                  </div>
                  <span className="precommit-estimate-label">Estimate, not a guarantee</span>
                </div>

                <div className="precommit-report-overview">
                  <article className="dashboard-panel precommit-risk-card">
                    <p className="eyebrow">CI / CHECK FAILURE PROBABILITY</p>
                    {prediction?.status === 'evaluated' ? (
                      <>
                        <strong className="precommit-probability">{prediction.failureScore}%</strong>
                        <p>Estimated probability of a completed GitHub CI/check failure for changes with these characteristics.</p>
                        <p className="precommit-model-meta">
                          {prediction.training.labeledCommitCount} labeled commits · {prediction.evaluation?.method ?? 'validated model'}
                        </p>
                      </>
                    ) : (
                      <>
                        <strong className="precommit-no-score">
                          {prediction?.status === 'not_predictive' ? 'No predictive signal' : 'Estimate unavailable'}
                        </strong>
                        <p>{prediction?.reason ?? 'No validated model estimate is available for this snapshot.'}</p>
                        <p className="precommit-model-meta">
                          {prediction?.training?.labeledCommitCount ?? 0} labeled commits; the model is withheld until validation requirements are met.
                        </p>
                      </>
                    )}
                    {prediction?.explanations?.length > 0 && (
                      <ul className="precommit-explanations">
                        {prediction.explanations.map((item, index) => (
                          <li key={`${item.feature ?? item.name ?? index}`}>
                            {item.description ?? item.explanation ?? `${item.feature ?? item.name}: ${item.contribution ?? ''}`}
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                  <article className="dashboard-panel precommit-summary-card">
                    <p className="eyebrow">STRUCTURAL SUMMARY</p>
                    <strong>{report.summary.changedFileCount} changed files</strong>
                    <span>{report.summary.dependencyChangeCount} import / dependency changes detected</span>
                    <span>{dependencies?.repositoryGraph?.sourceFileCount ?? 0} source files scanned</span>
                    <span>{dependencies?.repositoryGraph?.dependencyEdgeCount ?? 0} repository dependency links</span>
                  </article>
                </div>

                <div className="precommit-report-grid">
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Import and export changes</h3>
                    {dependencies?.changes?.length ? (
                      <ul className="precommit-change-list">
                        {dependencies.changes.map((change, index) => (
                          <li key={`${change.sourceFile}:${change.specifier}:${index}`}>
                            <span className={`precommit-change-action action-${change.action}`}>{change.action}</span>
                            <code>{change.sourceFile}</code>
                            <span> {change.specifier} {change.targetFile ? `→ ${change.targetFile}` : ''}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="muted-message">No import/export changes were resolved.</p>}
                  </section>
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Directly affected files</h3>
                    <FindingList findings={directAffected} emptyText="No direct dependent files were found." />
                  </section>
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Indirectly affected files</h3>
                    <FindingList findings={indirectAffected} emptyText="No transitive dependent files were found." />
                  </section>
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Potentially affected functions</h3>
                    {dependencies?.potentiallyAffectedFunctions?.length ? (
                      <ul className="precommit-findings">
                        {dependencies.potentiallyAffectedFunctions.map((finding, index) => (
                          <li key={`${finding.file}:${finding.qualifiedName}:${index}`}>
                            <code>{finding.file} · {finding.qualifiedName}</code>
                            {finding.dependencyPath?.length > 0 && <p className="precommit-path">{finding.dependencyPath.join(' → ')}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="muted-message">No affected function declarations were identified.</p>}
                  </section>
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Test files to review</h3>
                    {affectedTests.length ? (
                      <FindingList findings={affectedTests} emptyText="" />
                    ) : <p className="muted-message">No test paths were identified among dependent files. Run your usual test suite before committing.</p>}
                  </section>
                  <section className="dashboard-panel precommit-report-section">
                    <h3>Potential API endpoint changes</h3>
                    {report.files.some((file) => file.endpointChanges?.length) ? (
                      <ul className="precommit-change-list">
                        {report.files.flatMap((file) => file.endpointChanges.map((endpoint, index) => (
                          <li key={`${file.path}:${endpoint.method}:${endpoint.path}:${index}`}>
                            <span className={`precommit-change-action action-${endpoint.action}`}>{endpoint.action}</span>
                            <code>{endpoint.method} {endpoint.path}</code>
                            <span> · {file.path}</span>
                          </li>
                        )))}
                      </ul>
                    ) : <p className="muted-message">No static API endpoint changes were identified.</p>}
                  </section>
                </div>

                <section className="dashboard-panel precommit-graph-section">
                  <div className="precommit-section-heading">
                    <div><p className="eyebrow">REVERSE DEPENDENCIES</p><h3>Impact paths</h3></div>
                    <span className="count-badge">{dependencies?.impactGraph?.nodes?.length ?? 0} nodes</span>
                  </div>
                  <DependencyGraph graph={dependencies?.impactGraph} />
                </section>

                {(report.warnings?.length > 0 || report.analysisLimitations?.length > 0) && (
                  <section className="dashboard-panel precommit-limitations">
                    <h3>Analysis limitations and warnings</h3>
                    <ul>
                      {[...(report.analysisLimitations ?? []), ...(report.warnings ?? [])].map((item, index) => (
                        <li key={`${index}:${item}`}>{item}</li>
                      ))}
                    </ul>
                  </section>
                )}
              </section>
            )}
          </>
        )}

        {error && <div className="precommit-error" role="alert">{error}</div>}
      </section>
    </main>
  );
}
