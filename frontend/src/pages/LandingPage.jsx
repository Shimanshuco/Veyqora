import { Link } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { useAuth } from '../context/AuthContext.jsx';

const workflowSteps = [
  ['01', 'Review the change', 'Start from a commit and its diff.'],
  ['02', 'Trace dependencies', 'Follow direct and indirect import paths.'],
  ['03', 'Explain the impact', 'See evidence, limitations, and any supported estimate.'],
];

const capabilities = [
  {
    number: '01',
    title: 'Repository-aware analysis',
    description: 'Map imports across the repository, including unchanged files that may depend on the change.',
    accent: 'blue',
  },
  {
    number: '02',
    title: 'Evidence you can inspect',
    description: 'Review changed files, dependency paths, and the supporting details behind each finding.',
    accent: 'violet',
  },
  {
    number: '03',
    title: 'Predictions with guardrails',
    description: 'Show a CI/check estimate only when historical labels and validation support one.',
    accent: 'orange',
  },
];

export default function LandingPage() {
  const { user, loading } = useAuth();

  return (
    <main className="landing-page">
      <header className="topbar landing-topbar">
        <Brand />
        <nav className="landing-nav" aria-label="Main navigation">
          <a className="landing-nav-link landing-nav-guide" href="#how-it-works">How it works</a>
          <ThemeToggle />
          {!loading && (user ? (
            <>
              <Link className="landing-nav-link" to="/dashboard">Dashboard</Link>
              <Link className="landing-nav-link landing-nav-analyzer" to="/pre-commit">Pre-Commit Analyzer</Link>
              <Link className="button button-small" to="/dashboard">Open workspace</Link>
            </>
          ) : (
            <>
              <Link className="landing-nav-link" to="/login">Log in</Link>
              <Link className="button button-small" to="/signup">Create account</Link>
            </>
          ))}
        </nav>
      </header>

      <section className="landing-hero">
        <div className="landing-copy">
          <p className="eyebrow landing-kicker">
            <span className="kicker-signal" aria-hidden="true" />
            CODE CHANGE INTELLIGENCE
          </p>
          <h1>
            Ship changes
            <br />
            <span>with context.</span>
          </h1>
          <p className="intro">
            Understand what a commit may affect before it reaches production.
            VEYQORA connects code changes to repository dependencies and explains
            its findings with evidence.
          </p>
          <div className="landing-actions">
            {loading ? (
              <span className="landing-session-status" role="status">Restoring your session…</span>
            ) : (
              <Link className="button landing-primary" to={user ? '/dashboard' : '/signup'}>
                {user ? 'Open dashboard' : 'Get started'}
                <span aria-hidden="true">→</span>
              </Link>
            )}
            <a className="landing-secondary" href="#how-it-works">
              Explore the workflow <span aria-hidden="true">↓</span>
            </a>
          </div>
          <p className="estimate-note">
            Predictions are estimates, not guarantees. No score is shown when history is insufficient.
          </p>
        </div>

        <div className="landing-visual" aria-label="Illustration of the VEYQORA analysis workflow">
          <div className="visual-orbit orbit-one" />
          <div className="visual-orbit orbit-two" />
          <div className="visual-glow" />
          <div className="console-chrome" aria-hidden="true">
            <span className="console-window-dots"><i /><i /><i /></span>
            <span>VEYQORA / IMPACT WORKSPACE</span>
            <span className="console-indicator"><i /> READY</span>
          </div>
          <img alt="VEYQORA — Code Change Risk Predictor" src="/veyqora-logo.png" />
          <div className="workflow-preview">
            <p className="preview-label">FROM COMMIT TO CONTEXT</p>
            <ol>
              {workflowSteps.map(([number, title, description]) => (
                <li key={number}>
                  <span className="workflow-number">{number}</span>
                  <span className="workflow-copy">
                    <strong>{title}</strong>
                    <small>{description}</small>
                  </span>
                  <span className="workflow-check" aria-hidden="true">✓</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="visual-guardrail">
            <span className="guardrail-icon" aria-hidden="true">!</span>
            <span>
              <strong>Evidence first</strong>
              <small>Risk estimates stay gated by data quality.</small>
            </span>
          </div>
        </div>
      </section>

      <section className="landing-capabilities" id="how-it-works" aria-labelledby="capabilities-title">
        <div className="capabilities-heading">
          <p className="eyebrow">HOW VEYQORA HELPS</p>
          <h2 id="capabilities-title">More signal.<br /><span>Less guesswork.</span></h2>
          <p>One place to inspect the change surface, follow the evidence, and understand what the model can—and cannot—say.</p>
        </div>
        <div className="capability-grid">
          {capabilities.map((capability) => (
            <article className={`capability-card accent-${capability.accent}`} key={capability.number}>
              <span className="capability-number">{capability.number}</span>
              <h3>{capability.title}</h3>
              <p>{capability.description}</p>
              <span className="capability-mark" aria-hidden="true">↗</span>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-bottom-cta" aria-label="Start analyzing a repository">
        <div>
          <p className="eyebrow">READY WHEN YOU ARE</p>
          <h2>
            {loading
              ? 'Checking your workspace.'
              : user
                ? 'Your workspace is one click away.'
                : 'Start with one repository.'}
          </h2>
          <p>Connect GitHub, choose a commit, and explore an explainable impact report.</p>
        </div>
        {loading ? (
          <span className="landing-session-status" role="status">Restoring your session…</span>
        ) : (
          <Link className="button" to={user ? '/dashboard' : '/signup'}>
            {user ? 'Go to dashboard' : 'Create your account'}
            <span aria-hidden="true">→</span>
          </Link>
        )}
      </section>

      <footer className="landing-footer">
        <span>Build confidence in every change.</span>
        <span className="landing-footer-note">Structural findings are estimates. Model scores are uncalibrated.</span>
        {user && <Link to="/dashboard">Dashboard</Link>}
      </footer>
    </main>
  );
}
