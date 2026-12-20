import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { ThemeProvider } from './context/ThemeContext.jsx';
import AnalysisReportPage from './pages/AnalysisReportPage.jsx';
import AuthPage from './pages/AuthPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import GitHubPage from './pages/GitHubPage.jsx';
import LandingPage from './pages/LandingPage.jsx';
import PreCommitPage from './pages/PreCommitPage.jsx';

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <main className="loading-screen" aria-live="polite">Restoring your session…</main>;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return children || <DashboardPage />;
}

function PublicAuthRoute({ mode }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <main className="loading-screen" aria-live="polite">Restoring your session…</main>;
  }

  return user ? <Navigate to="/dashboard" replace /> : <AuthPage mode={mode} />;
}

export default function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<PublicAuthRoute mode="login" />} />
            <Route path="/signup" element={<PublicAuthRoute mode="signup" />} />
            <Route path="/dashboard" element={<ProtectedRoute />} />
            <Route path="/github" element={<Navigate to="/repositories" replace />} />
            <Route
              path="/repositories"
              element={(
                <ProtectedRoute>
                  <GitHubPage />
                </ProtectedRoute>
              )}
            />
            <Route
              path="/pre-commit"
              element={(
                <ProtectedRoute>
                  <PreCommitPage />
                </ProtectedRoute>
              )}
            />
            <Route
              path="/reports/:analysisId"
              element={(
                <ProtectedRoute>
                  <AnalysisReportPage />
                </ProtectedRoute>
              )}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
