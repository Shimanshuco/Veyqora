import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import RiskTrendChart from '../components/RiskTrendChart.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { githubRequest } from '../api/github.js';
import { useAuth } from '../context/AuthContext.jsx';

function formatDate(value) {
  if (!value) return 'Date unavailable';
  return new Date(value).toLocaleString();
}

function predictionLabel(prediction) {
  if (prediction?.status === 'evaluated') return 'Estimate available';
  if (prediction?.status === 'not_predictive') return 'No predictive signal';
  return 'Insufficient history';
}

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [reports, setReports] = useState([]);
  const [connection, setConnection] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      try {
        const [history, github] = await Promise.all([
          githubRequest('/analyses'),
          githubRequest('/connection'),
        ]);
        if (!Array.isArray(history?.reports) || !github || !('connection' in github)) {
          throw new Error('The dashboard returned an incomplete report summary.');
        }
        if (active) {
          setReports(history.reports);
          setConnection(github.connection);
        }
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }

    loadDashboard();
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    setError('');
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
      setLoggingOut(false);
    }
  }

  const scoredReports = reports.filter((report) => report.riskPrediction?.status === 'evaluated');
  const latestReport = reports[0];
  const latestPrediction = latestReport?.riskPrediction;

  return (
    <main className="dashboard-page">
      <header className="topbar">
        <Brand />
        <div className="header-actions">
          <ThemeToggle />
          <Link className="text-link" to="/pre-commit">Pre-Commit Analyzer</Link>
          <Link className="text-link" to="/repositories">Repository explorer</Link>
          <button className="button button-quiet" disabled={loggingOut} onClick={handleLogout} type="button">
            {loggingOut ? 'Signing out…' : 'Log out'}
          </button>
        </div>
      </header>

      <section className="dashboard-content">
        <div className="dashboard-heading">
          <div>
            <p className="eyebrow">YOUR WORKSPACE</p>
            <h1>Risk reports.</h1>
            <p className="intro">
              Welcome, {user.name}. Review saved code-change analyses and historical CI/check estimates.
            </p>
          </div>
          <div className="dashboard-cta-group">
            <Link className="button" to="/pre-commit">Analyze before commit</Link>
            <Link className="button button-quiet" to="/repositories">Analyze a GitHub commit</Link>
          </div>
        </div>

        {error && <p className="dashboard-error" role="alert">{error}</p>}

        <section className="dashboard-metrics" aria-label="Analysis overview">
          <article className="dashboard-metric">
            <span className="metric-label">Saved reports</span>
            <strong>{loading ? '—' : reports.length}</strong>
            <span className="metric-detail">Most recent 20 analyses</span>
          </article>
          <article className="dashboard-metric">
            <span className="metric-label">Estimates available</span>
            <strong>{loading ? '—' : scoredReports.length}</strong>
            <span className="metric-detail">With cross-validation above chance</span>
          </article>
          <article className="dashboard-metric metric-wide">
            <span className="metric-label">Latest CI/check estimate</span>
            <strong>
              {loading
                ? '—'
                : latestPrediction?.status === 'evaluated'
                  ? `${latestPrediction.failureScore}%`
                  : 'No score'}
            </strong>
            <span className="metric-detail">
              {loading
                ? 'Loading reports…'
                : latestPrediction
                  ? predictionLabel(latestPrediction)
                  : 'Analyze a commit to create your first report'}
            </span>
          </article>
        </section>

        <div className="dashboard-grid">
          <section className="dashboard-panel trend-panel" aria-labelledby="risk-trend-title">
            <div className="dashboard-panel-heading">
              <div>
                <p className="eyebrow">MODEL OUTPUT</p>
                <h2 id="risk-trend-title">Recent estimate trend</h2>
              </div>
              <span className="count-badge">CI/check failure</span>
            </div>
            {loading ? (
              <p className="muted-message" role="status">Loading report history…</p>
            ) : (
              <RiskTrendChart reports={reports} />
            )}
          </section>

          <section className="dashboard-panel connection-summary" aria-labelledby="connection-title">
            <div className="dashboard-panel-heading">
              <div>
                <p className="eyebrow">GITHUB</p>
                <h2 id="connection-title">Repository access</h2>
              </div>
              <span className={`connection-indicator ${connection ? 'connected' : ''}`}>
                {connection ? 'Connected' : 'Not connected'}
              </span>
            </div>
            <p className="connection-account">
              {connection
                ? `Authorized as ${connection.githubLogin}`
                : 'Connect a read-only GitHub token to inspect repositories and analyze commits.'}
            </p>
            <Link className="text-link" to="/repositories">
              {connection ? 'Browse repositories' : 'Connect GitHub'} <span aria-hidden="true">→</span>
            </Link>
          </section>
        </div>

        <section className="dashboard-panel report-history" aria-labelledby="report-history-title">
          <div className="dashboard-panel-heading">
            <div>
              <p className="eyebrow">ANALYSIS HISTORY</p>
              <h2 id="report-history-title">Recent reports</h2>
            </div>
            <span className="count-badge">{loading ? '…' : `${reports.length} reports`}</span>
          </div>

          {loading ? (
            <p className="muted-message" role="status">Retrieving saved reports…</p>
          ) : reports.length === 0 ? (
            <div className="reports-empty">
              <h3>No saved analyses yet</h3>
              <p>Choose a repository and run an analysis to create your first visual report.</p>
              <Link className="button" to="/repositories">Open repository explorer</Link>
            </div>
          ) : (
            <div className="report-history-list">
              {reports.map((report) => (
                <Link className="report-history-item" key={report.id} to={`/reports/${report.id}`}>
                  <div className="report-history-copy">
                    <span className="report-repository">{report.repositoryFullName}</span>
                    <strong>{report.commitSummary || 'Commit summary unavailable'}</strong>
                    <span className="report-meta">
                      {report.commitSha.slice(0, 7)} · {formatDate(report.analyzedAt)}
                    </span>
                  </div>
                  <div className="report-history-stats">
                    <span className={`report-status status-${report.riskPrediction?.status}`}>
                      {predictionLabel(report.riskPrediction)}
                    </span>
                    <strong>
                      {report.riskPrediction?.status === 'evaluated'
                        ? `${report.riskPrediction.failureScore}%`
                        : '—'}
                    </strong>
                    <span className="report-meta">
                      {report.summary?.changedFileCount ?? 0} files changed
                    </span>
                  </div>
                  <span className="report-open" aria-hidden="true">→</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <p className="dashboard-footnote">
          Scores are uncalibrated estimates of completed GitHub CI/check failure, not guaranteed failures.
          No score is shown when history or validation is insufficient.
        </p>
      </section>
    </main>
  );
}
