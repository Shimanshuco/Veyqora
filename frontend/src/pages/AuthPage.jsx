import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Brand from '../components/Brand.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export default function AuthPage({ mode }) {
  const isSignup = mode === 'signup';
  const { login, signup } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (isSignup) {
        await signup({ name, email, password });
      } else {
        await login({ email, password });
      }
      navigate('/dashboard', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <header className="topbar">
        <Brand />
        <div className="header-actions">
          <ThemeToggle />
          <Link className="text-link" to="/">Back to home</Link>
        </div>
      </header>

      <section className="auth-card" aria-labelledby="auth-title">
        <p className="eyebrow">{isSignup ? 'START BUILDING WITH CONFIDENCE' : 'WELCOME BACK'}</p>
        <h1 id="auth-title">{isSignup ? 'Create your account' : 'Sign in to VEYQORA'}</h1>
        <p className="auth-subtitle">
          {isSignup
            ? 'Your workspace for understanding code-change impact.'
            : 'Continue to your code-change intelligence workspace.'}
        </p>

        <form className="auth-form" onSubmit={handleSubmit}>
          {isSignup && (
            <label>
              Full name
              <input
                autoComplete="name"
                maxLength={80}
                minLength={2}
                name="name"
                onChange={(event) => setName(event.target.value)}
                placeholder="Your name"
                required
                value={name}
              />
            </label>
          )}
          <label>
            Email address
            <input
              autoComplete="email"
              maxLength={254}
              name="email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              required
              type="email"
              value={email}
            />
          </label>
          <label>
            Password
            <input
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              maxLength={72}
              minLength={isSignup ? 12 : 1}
              name="password"
              onChange={(event) => setPassword(event.target.value)}
              placeholder={isSignup ? 'At least 12 characters' : 'Your password'}
              required
              type="password"
              value={password}
            />
          </label>

          {error && <p className="form-error" role="alert">{error}</p>}

          <button className="button auth-submit" disabled={submitting} type="submit">
            {submitting ? 'Please wait…' : isSignup ? 'Create account' : 'Log in'}
          </button>
        </form>

        <p className="auth-switch">
          {isSignup ? 'Already have an account?' : 'New to VEYQORA?'}{' '}
          <Link to={isSignup ? '/login' : '/signup'}>
            {isSignup ? 'Log in' : 'Create an account'}
          </Link>
        </p>
        <p className="privacy-note">Your session is protected with a secure, HTTP-only cookie.</p>
      </section>
    </main>
  );
}
