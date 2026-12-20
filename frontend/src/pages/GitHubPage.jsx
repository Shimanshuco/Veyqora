import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import DependencyGraph from '../components/DependencyGraph.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { githubRequest } from '../api/github.js';
import { useAuth } from '../context/AuthContext.jsx';

function formatDate(value) {
  if (!value) return 'Date unavailable';
  return new Date(value).toLocaleString();
}

export default function GitHubPage() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [connection, setConnection] = useState(null);
  const [connectionLoading, setConnectionLoading] = useState(true);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [repositories, setRepositories] = useState([]);
  const [repositoryPage, setRepositoryPage] = useState(1);
  const [repositoriesHaveMore, setRepositoriesHaveMore] = useState(false);
  const [repositoriesLoading, setRepositoriesLoading] = useState(false);
  const [selectedRepository, setSelectedRepository] = useState(null);
  const [commits, setCommits] = useState([]);
  const [commitPage, setCommitPage] = useState(1);
  const [commitsHaveMore, setCommitsHaveMore] = useState(false);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [selectedSha, setSelectedSha] = useState(null);
  const [diff, setDiff] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [refreshingSession, setRefreshingSession] = useState(false);
  const [error, setError] = useState('');
  const requiresLogin = error === 'Authentication required.';

  async function refreshSession() {
    setRefreshingSession(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
      setRefreshingSession(false);
    }
  }

  useEffect(() => {
    let active = true;

    async function loadConnection() {
      try {
        const result = await githubRequest('/connection');
        if (!active) return;
        setConnection(result.connection);

        if (result.connection) {
          setRepositoriesLoading(true);
          const repositoryResult = await githubRequest('/repositories?page=1');
          if (active) {
            setRepositories(repositoryResult.repositories);
            setRepositoryPage(repositoryResult.page);
            setRepositoriesHaveMore(repositoryResult.hasMore);
          }
        }
      } catch (requestError) {
        if (active) {
          setError(requestError.message);
          if (requestError.message.includes('GitHub returned 401')) {
            setShowTokenForm(true);
          }
        }
      } finally {
        if (active) {
          setConnectionLoading(false);
          setRepositoriesLoading(false);
        }
      }
    }

    loadConnection();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedRepository) return undefined;
    let active = true;

    async function loadCommits() {
      const [owner, repository] = selectedRepository.split('/');
      setCommitsLoading(true);
      setCommits([]);
      setCommitPage(1);
      setCommitsHaveMore(false);
      setSelectedSha(null);
      setDiff('');
      setAnalysis(null);
      setError('');

      try {
        const result = await githubRequest(
          `/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commits?page=1`,
        );
        if (active) {
          setCommits(result.commits);
          setCommitPage(result.page);
          setCommitsHaveMore(result.hasMore);
        }
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setCommitsLoading(false);
      }
    }

    loadCommits();
    return () => {
      active = false;
    };
  }, [selectedRepository]);

  async function handleConnect(event) {
    event.preventDefault();
    setError('');
    setConnecting(true);
    const submittedToken = token;
    setToken('');

    try {
      const result = await githubRequest('/connection', {
        method: 'POST',
        body: JSON.stringify({ token: submittedToken }),
      });
      setConnection(result.connection);
      setShowTokenForm(false);
      setRepositoriesLoading(true);
      setError('');
      const repositoryResult = await githubRequest('/repositories?page=1');
      setRepositories(repositoryResult.repositories);
      setRepositoryPage(repositoryResult.page);
      setRepositoriesHaveMore(repositoryResult.hasMore);
    } catch (requestError) {
      setError(requestError.message);
      if (requestError.message.includes('GitHub returned 401')) {
        setShowTokenForm(true);
      }
    } finally {
      setConnecting(false);
      setRepositoriesLoading(false);
    }
  }

  async function loadMoreRepositories() {
    setError('');
    setRepositoriesLoading(true);
    try {
      const nextPage = repositoryPage + 1;
      const result = await githubRequest(`/repositories?page=${nextPage}`);
      setRepositories((current) => [...current, ...result.repositories]);
      setRepositoryPage(result.page);
      setRepositoriesHaveMore(result.hasMore);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setRepositoriesLoading(false);
    }
  }

  async function loadMoreCommits() {
    if (!selectedRepository) return;
    const [owner, repository] = selectedRepository.split('/');
    setError('');
    setCommitsLoading(true);
    try {
      const nextPage = commitPage + 1;
      const result = await githubRequest(
        `/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commits?page=${nextPage}`,
      );
      setCommits((current) => [...current, ...result.commits]);
      setCommitPage(result.page);
      setCommitsHaveMore(result.hasMore);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setCommitsLoading(false);
    }
  }

  async function selectCommit(sha) {
    if (!selectedRepository) return;
    const [owner, repository] = selectedRepository.split('/');
    setSelectedSha(sha);
    setDiff('');
    setAnalysis(null);
    setError('');
    setDiffLoading(true);

    try {
      const result = await githubRequest(
        `/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commits/${encodeURIComponent(sha)}/diff`,
      );
      setDiff(result.diff);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setDiffLoading(false);
    }
  }

  async function analyzeSelectedCommit() {
    if (!selectedRepository || !selectedSha) return;
    const [owner, repository] = selectedRepository.split('/');
    setAnalysis(null);
    setAnalysisLoading(true);
    setError('');

    try {
      const result = await githubRequest(
        `/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/commits/${encodeURIComponent(selectedSha)}/analysis`,
        { method: 'POST' },
      );
      setAnalysis(result);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setAnalysisLoading(false);
    }
  }

  async function handleDisconnect() {
    setError('');
    setDisconnecting(true);
    try {
      await githubRequest('/connection', { method: 'DELETE' });
      setConnection(null);
      setRepositories([]);
      setSelectedRepository(null);
      setCommits([]);
      setSelectedSha(null);
      setDiff('');
      setAnalysis(null);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <main className="github-page">
      <header className="topbar">
        <Brand />
        <div className="header-actions">
          <ThemeToggle />
          <Link className="text-link" to="/dashboard">Back to dashboard</Link>
        </div>
      </header>

      <section className="github-content">
        <p className="eyebrow">REPOSITORY EXPLORER</p>
        <h1>Connect GitHub.</h1>
        <p className="intro">
          Browse repository history, inspect commit diffs, and trace structural dependencies across the repository.
        </p>

        {error && (
          <div className="github-error" role="alert">
            <p className="form-error">
              {requiresLogin
                ? 'Your sign-in session needs refreshing before GitHub can connect.'
                : error}
            </p>
            {requiresLogin && (
              <button
                className="text-button"
                disabled={refreshingSession}
                onClick={refreshSession}
                type="button"
              >
                {refreshingSession ? 'Signing out…' : 'Sign out and sign in again'}
              </button>
            )}
          </div>
        )}

        {connectionLoading ? (
          <p className="muted-message" role="status">Checking GitHub connection…</p>
        ) : connection ? (
          <section className="github-panel connection-panel" aria-label="GitHub account connection">
            <div className="connection-copy">
              <span className="status-dot online" />
              <div>
                <h2>Connected as {connection.githubLogin}</h2>
                <p>Access token is encrypted before it is stored. Replace it if GitHub revoked it.</p>
              </div>
            </div>
            <div className="connection-actions">
              <button
                className="button button-quiet"
                disabled={disconnecting || connecting}
                onClick={() => setShowTokenForm((visible) => !visible)}
                type="button"
              >
                {showTokenForm ? 'Cancel replacement' : 'Replace token'}
              </button>
              <button
                className="button button-quiet"
                disabled={disconnecting || connecting}
                onClick={handleDisconnect}
                type="button"
              >
                {disconnecting ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </div>
          </section>
        ) : null}

        {(!connection || showTokenForm) && !connectionLoading && (
          <section className="github-panel connect-panel">
            <h2>{connection ? 'Replace GitHub access token' : 'Connect a GitHub account'}</h2>
            <p>
              Use a fine-grained personal access token with read-only Metadata and Contents
              permissions for repository analysis. Read-only Actions and Commit statuses
              permissions are also needed to train the experimental CI outcome estimate.
            </p>
            <a
              className="text-link token-link"
              href="https://github.com/settings/personal-access-tokens/new"
              rel="noreferrer"
              target="_blank"
            >
              Create a fine-grained token on GitHub ↗
            </a>
            <form className="token-form" onSubmit={handleConnect}>
              <label htmlFor="github-token">Personal access token</label>
              <input
                autoComplete="off"
                id="github-token"
                maxLength={500}
                onChange={(event) => setToken(event.target.value)}
                placeholder="github_pat_…"
                required
                type="password"
                value={token}
              />
              <button className="button" disabled={connecting} type="submit">
                {connecting ? 'Verifying token…' : connection ? 'Replace access token' : 'Connect account'}
              </button>
            </form>
            <p className="privacy-note">
              Paste the raw token. It is sent only to this backend, encrypted at rest, and never returned to the browser.
            </p>
          </section>
        )}

        {connection && (
          <div className="github-columns">
            <section className="github-panel repository-panel" aria-labelledby="repositories-title">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">YOUR ACCESSIBLE PROJECTS</p>
                  <h2 id="repositories-title">Repositories</h2>
                </div>
                <span className="count-badge">{repositories.length}</span>
              </div>
              {repositoriesLoading && repositories.length === 0 ? (
                <p className="muted-message" role="status">Loading repositories…</p>
              ) : repositories.length === 0 ? (
                <p className="muted-message">No repositories were returned for this token.</p>
              ) : (
                <div className="repository-list">
                  {repositories.map((repository) => (
                    <button
                      aria-pressed={selectedRepository === repository.fullName}
                      className={`repository-item ${selectedRepository === repository.fullName ? 'selected' : ''}`}
                      key={repository.id}
                      onClick={() => setSelectedRepository(repository.fullName)}
                      type="button"
                    >
                      <span className="repository-name">{repository.fullName}</span>
                      <span className="repository-meta">
                        {repository.private ? 'Private' : 'Public'} · Updated {formatDate(repository.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {repositoriesHaveMore && (
                <button
                  className="text-button"
                  disabled={repositoriesLoading}
                  onClick={loadMoreRepositories}
                  type="button"
                >
                  {repositoriesLoading ? 'Loading…' : 'Load more repositories'}
                </button>
              )}
            </section>

            <section className="github-panel commit-panel" aria-labelledby="commits-title">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">RECENT HISTORY</p>
                  <h2 id="commits-title">Commits</h2>
                </div>
                {selectedRepository && <span className="repository-context">{selectedRepository}</span>}
              </div>
              {!selectedRepository ? (
                <p className="muted-message">Select a repository to load its latest commits.</p>
              ) : commitsLoading && commits.length === 0 ? (
                <p className="muted-message" role="status">Loading commits…</p>
              ) : commits.length === 0 ? (
                <p className="muted-message">No commits found for this repository.</p>
              ) : (
                <div className="commit-list">
                  {commits.map((commit) => (
                    <button
                      aria-pressed={selectedSha === commit.sha}
                      className={`commit-item ${selectedSha === commit.sha ? 'selected' : ''}`}
                      key={commit.sha}
                      onClick={() => selectCommit(commit.sha)}
                      type="button"
                    >
                      <span className="commit-message">{commit.message.split('\n')[0]}</span>
                      <span className="repository-meta">
                        {commit.author} · {formatDate(commit.authoredAt)} · {commit.sha.slice(0, 7)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {commitsHaveMore && (
                <button
                  className="text-button"
                  disabled={commitsLoading}
                  onClick={loadMoreCommits}
                  type="button"
                >
                  {commitsLoading ? 'Loading…' : 'Load older commits'}
                </button>
              )}
            </section>
          </div>
        )}

        {selectedSha && (
          <section className="github-panel diff-panel" aria-labelledby="diff-title">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">COMMIT {selectedSha.slice(0, 7)}</p>
                <h2 id="diff-title">Change diff</h2>
              </div>
              <div className="analysis-tools">
                <span className="count-badge">2 MB diff limit</span>
                <button
                  className="button button-quiet"
                  disabled={analysisLoading || diffLoading}
                  onClick={analyzeSelectedCommit}
                  type="button"
                >
                  {analysisLoading ? 'Analyzing…' : 'Analyze changes'}
                </button>
              </div>
            </div>
            {diffLoading ? (
              <p className="muted-message" role="status">Retrieving commit diff…</p>
            ) : diff ? (
              <pre className="diff-view"><code>{diff}</code></pre>
            ) : (
              <p className="muted-message">This commit has no text diff to display.</p>
            )}
            {analysisLoading && (
              <p className="muted-message" role="status">Scanning repository source and dependency paths…</p>
            )}
            {analysis && (
              <section className="analysis-report" aria-labelledby="analysis-title">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">STRUCTURAL ANALYSIS</p>
                    <h3 id="analysis-title">Changed files and dependencies</h3>
                  </div>
                  <div className="report-actions">
                    <span className="count-badge">
                      {analysis.summary.changedFileCount} files
                    </span>
                    {analysis.analysisId && (
                      <Link className="text-link" to={`/reports/${analysis.analysisId}`}>
                        Open visual report
                      </Link>
                    )}
                  </div>
                </div>
                <p className="analysis-disclaimer">
                  {analysis.commitSummary || 'Commit summary unavailable.'}
                  {' '}Structural impacts are estimates, not guaranteed failures. A CI/check failure estimate is shown only when supported by historical data and cross-validation.
                </p>
                <section className="risk-prediction" aria-labelledby="risk-prediction-title">
                  <div className="risk-prediction-heading">
                    <div>
                      <p className="eyebrow">EXPERIMENTAL BASELINE</p>
                      <h4 id="risk-prediction-title">Historical CI/check outcome estimate</h4>
                    </div>
                    {analysis.riskPrediction.status === 'evaluated' && (
                      <span className="risk-level">Score available</span>
                    )}
                  </div>
                  {analysis.riskPrediction.status === 'evaluated' ? (
                    <>
                      <div className="risk-score">
                        <strong>{analysis.riskPrediction.failureScore}%</strong>
                        <span>uncalibrated estimated likelihood of completed CI/check failure</span>
                      </div>
                      <p className="analysis-disclaimer">
                        Trained on {analysis.riskPrediction.training.labeledCommitCount} labeled commits
                        {' '}({analysis.riskPrediction.training.successCount} passed, {analysis.riskPrediction.training.failureCount} failed).
                        {' '}{analysis.riskPrediction.evaluation.method}; this is a small baseline, not a guarantee or a prediction of every possible side effect.
                        {' '}Related commits may appear in both validation folds, so these metrics do not establish future performance.
                      </p>
                      <div className="risk-metrics" aria-label="Cross-validation metrics">
                        {[
                          ['ROC-AUC', analysis.riskPrediction.evaluation.rocAuc],
                          ['Balanced accuracy', analysis.riskPrediction.evaluation.balancedAccuracy],
                          ['Precision', analysis.riskPrediction.evaluation.precision],
                          ['Recall', analysis.riskPrediction.evaluation.recall],
                          ['F1', analysis.riskPrediction.evaluation.f1],
                        ].map(([label, value]) => (
                          <span key={label}>{label}: {Math.round(value * 100)}%</span>
                        ))}
                      </div>
                      {analysis.riskPrediction.explanations.length > 0 && (
                        <ul className="risk-explanations">
                          {analysis.riskPrediction.explanations.map((item) => (
                            <li key={item.feature}>
                              {item.feature}: {item.value}; this feature {item.direction} the estimate.
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  ) : (
                    <p className="analysis-disclaimer" role="status">
                      {analysis.riskPrediction.status === 'not_predictive'
                        ? 'No score shown: cross-validation did not find predictive signal above chance.'
                        : 'No score shown: there is not enough labeled historical CI/check data yet.'}
                      {' '}{analysis.riskPrediction.reason}
                      {' '}Observed labels: {analysis.riskPrediction.training.labeledCommitCount}
                      {' '}({analysis.riskPrediction.training.successCount} passed, {analysis.riskPrediction.training.failureCount} failed).
                    </p>
                  )}
                </section>
                <div className="analysis-summary">
                  <span>{analysis.summary.dependencyChangeCount} dependency changes</span>
                  <span>{analysis.summary.repositoryFileCount ?? 0} source files scanned</span>
                  <span>{analysis.summary.dependencyEdgeCount ?? 0} repository import relationships</span>
                  <span>{analysis.summary.directAffectedFileCount ?? 0} direct dependents</span>
                  <span>{analysis.summary.indirectAffectedFileCount ?? 0} indirect dependents</span>
                  <span>{analysis.summary.dynamicImportCount ?? 0} dynamic imports</span>
                  <span>{analysis.summary.dependencyManifestCount} dependency manifests changed</span>
                </div>
                <h4>Changed files</h4>
                {analysis.files.length === 0 ? (
                  <p className="muted-message">GitHub returned no changed files for this commit.</p>
                ) : (
                  <ul className="analysis-file-list">
                    {analysis.files.map((file) => (
                      <li className="analysis-file" key={file.path}>
                        <div className="analysis-file-heading">
                          <code>{file.path}</code>
                          <span className={`analysis-status status-${file.status}`}>{file.status}</span>
                        </div>
                        <p>
                          {file.language} · +{file.additions} / -{file.deletions}
                          {file.isDependencyManifest ? ' · dependency manifest' : ''}
                          {!file.patchAvailable ? ' · no text patch available' : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
                <h4>Import and dependency changes</h4>
                {analysis.dependencies.changes.length === 0 ? (
                  <p className="muted-message">No import or manifest changes were found.</p>
                ) : (
                  <ul className="analysis-dependency-list">
                    {analysis.dependencies.changes.map((dependency, index) => (
                      <li key={`${dependency.sourceFile}:${dependency.action}:${dependency.specifier}:${index}`}>
                        <span className={`dependency-action action-${dependency.action}`}>
                          {dependency.action}
                        </span>
                        <code>
                          {dependency.specifier || 'dynamic import'}
                          {dependency.version ? ` @ ${dependency.version}` : ''}
                        </code>
                        <span className="dependency-source">in {dependency.sourceFile}</span>
                        {dependency.targetFile && (
                          <span className="dependency-target">-&gt; {dependency.targetFile}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <h4>Function and export changes</h4>
                {analysis.files.some((file) => file.structureChanges?.length || file.exportChanges?.length) ? (
                  <ul className="analysis-dependency-list">
                  {analysis.files.flatMap((file) => [
                    ...(file.structureChanges ?? []).map((change, index) => ({
                      ...change,
                      file: file.path,
                      key: `${file.path}:structure:${index}`,
                      type: 'function',
                    })),
                    ...(file.exportChanges ?? []).map((change, index) => ({
                      ...change,
                      file: file.path,
                      key: `${file.path}:export:${index}`,
                      type: 'export',
                    })),
                  ]).map((change) => (
                    <li key={change.key}>
                      <span className={`dependency-action action-${change.action === 'removed' ? 'removed' : 'added'}`}>
                        {change.action}
                      </span>
                      <code>{change.type} {change.name}</code>
                      <span className="dependency-source">in {change.file}</span>
                      {change.oldSignature && (
                        <span className="dependency-source">before: {change.oldSignature}</span>
                      )}
                      {change.newSignature && (
                        <span className="dependency-target">after: {change.newSignature}</span>
                      )}
                    </li>
                  ))}
                  </ul>
                ) : (
                  <p className="muted-message">No function signatures or exports changed in the available snapshots.</p>
                )}
                <h4>API endpoint changes</h4>
                {analysis.files.some((file) => file.endpointChanges?.length) ? (
                  <ul className="analysis-dependency-list">
                    {analysis.files.flatMap((file) => (
                      file.endpointChanges ?? []
                    ).map((change, index) => ({
                      ...change,
                      file: file.path,
                      key: `${file.path}:endpoint:${index}`,
                    }))).map((change) => (
                      <li key={change.key}>
                        <span className={`dependency-action action-${change.action === 'removed' ? 'removed' : 'added'}`}>
                          {change.action}
                        </span>
                        <code>{change.method} {change.path}</code>
                        <span className="dependency-source">in {change.file}:{change.line}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-message">No static Express-style endpoints changed in these files.</p>
                )}
                <h4>Dependency graph</h4>
                <DependencyGraph graph={analysis.dependencies.impactGraph} />
                {analysis.dependencies.referencedModules?.length > 0 && (
                  <>
                  <h4>Repository files importing changed modules</h4>
                  <ul className="analysis-file-list">
                    {analysis.dependencies.referencedModules.map((module) => (
                      <li className="analysis-file" key={module.path}>
                        <div className="analysis-file-heading">
                          <code>{module.path}</code>
                          <span className="analysis-status">
                            {module.directDependents.length} direct · {module.transitiveDependents.length} indirect
                          </span>
                        </div>
                        {[...module.directDependents, ...module.transitiveDependents].map((dependent) => (
                          <p key={`${module.path}:${dependent.path}`}>
                            {dependent.depth === 1 ? 'Direct' : `Depth ${dependent.depth}`}:
                            {' '}{dependent.dependencyPath.join(' → ')}
                            {dependent.evidence.length > 0
                              ? ` (import at line ${dependent.evidence.at(-1).line})`
                              : ''}
                          </p>
                        ))}
                      </li>
                    ))}
                  </ul>
                  </>
                )}
                <h4>Directly affected files</h4>
                {analysis.dependencies.directAffectedFiles?.length ? (
                  <ul className="analysis-file-list">
                  {analysis.dependencies.directAffectedFiles.map((finding) => (
                    <li className="analysis-file" key={finding.path}>
                      <code>{finding.path}</code>
                      <p>{finding.dependencyPath.join(' → ')}</p>
                      {finding.evidence.map((evidence, index) => (
                        <p key={`${finding.path}:${index}`}>
                          Imports {evidence.specifier} at line {evidence.line}
                        </p>
                      ))}
                    </li>
                  ))}
                  </ul>
                ) : <p className="muted-message">No direct dependents of changed files were found.</p>}
                <h4>Indirectly affected files</h4>
                {analysis.dependencies.indirectAffectedFiles?.length ? (
                  <ul className="analysis-file-list">
                  {analysis.dependencies.indirectAffectedFiles.map((finding) => (
                    <li className="analysis-file" key={finding.path}>
                      <code>{finding.path}</code>
                      <p>Dependency depth {finding.depth}: {finding.dependencyPath.join(' → ')}</p>
                      {finding.evidence.map((evidence, index) => (
                        <p key={`${finding.path}:${index}`}>
                          {evidence.fromFile} → {evidence.toFile} imports {evidence.specifier} at line {evidence.line}
                        </p>
                      ))}
                    </li>
                  ))}
                  </ul>
                ) : <p className="muted-message">No transitive dependents of changed files were found.</p>}
                <h4>Potentially affected functions</h4>
                {analysis.dependencies.potentiallyAffectedFunctions?.length ? (
                  <ul className="analysis-file-list">
                  {analysis.dependencies.potentiallyAffectedFunctions.map((finding, index) => (
                    <li className="analysis-file" key={`${finding.file}:${finding.qualifiedName}:${index}`}>
                      <code>{finding.file}:{finding.line} · {finding.qualifiedName}</code>
                      <p>
                        Uses {finding.evidence.symbols.join(', ')} imported from {finding.relatedModule}
                        {' '}via {finding.dependencyPath.join(' → ')}.
                      </p>
                    </li>
                  ))}
                  </ul>
                ) : <p className="muted-message">No function-level symbol usages were identified in affected files.</p>}
                {analysis.dependencies.potentiallyUnaffected && (
                  <>
                  <h4>Potentially unaffected files</h4>
                  <p className="analysis-disclaimer">
                    {analysis.dependencies.potentiallyUnaffected.count} scanned source files are outside the discovered dependency paths.
                  </p>
                  {analysis.dependencies.potentiallyUnaffected.files.length > 0 && (
                    <ul className="analysis-file-list">
                      {analysis.dependencies.potentiallyUnaffected.files.map((path) => (
                        <li className="analysis-file" key={path}><code>{path}</code></li>
                      ))}
                    </ul>
                  )}
                  </>
                )}
                {analysis.dependencies.dynamicImports?.length > 0 && (
                  <>
                    <h4>Dynamic imports</h4>
                    <ul className="analysis-file-list">
                      {analysis.dependencies.dynamicImports.map((item, index) => (
                        <li className="analysis-file" key={`${item.sourceFile}:${item.line}:${index}`}>
                          <code>{item.sourceFile}:{item.line} · {item.specifier || 'dynamic expression'}</code>
                          <p>
                            {item.resolved
                              ? `Resolved to ${item.targetFile}.`
                              : `Unresolved: ${item.reason}.`}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {analysis.dependencies.unresolvedImports?.length > 0 && (
                  <>
                  <h4>Unresolved or dynamic imports</h4>
                  <ul className="analysis-file-list">
                    {analysis.dependencies.unresolvedImports.map((item, index) => (
                      <li className="analysis-file" key={`${item.sourceFile}:${item.line}:${index}`}>
                        <code>{item.sourceFile}:{item.line} · {item.specifier || 'dynamic expression'}</code>
                        <p>{item.reason}</p>
                      </li>
                    ))}
                  </ul>
                  </>
                )}
                {analysis.dependencies.manifests.length > 0 && (
                  <p className="analysis-manifests">
                    Changed manifests: {analysis.dependencies.manifests.join(', ')}
                  </p>
                )}
                <h4>Analysis limitations</h4>
                <ul className="analysis-warnings">
                  {(analysis.analysisLimitations ?? []).map((limitation) => (
                  <li key={limitation}>{limitation}</li>
                  ))}
                </ul>
                <ul className="analysis-warnings">
                  {analysis.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              </section>
            )}
          </section>
        )}
      </section>
    </main>
  );
}
