import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { authRequest } from '../api/auth.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    authRequest('/me')
      .then(({ user: currentUser }) => {
        if (active) setUser(currentUser);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  async function login(credentials) {
    const result = await authRequest('/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
    setUser(result.user);
    return result.user;
  }

  async function signup(account) {
    const result = await authRequest('/register', {
      method: 'POST',
      body: JSON.stringify(account),
    });
    setUser(result.user);
    return result.user;
  }

  async function logout() {
    await authRequest('/logout', { method: 'POST' });
    setUser(null);
  }

  const value = useMemo(
    () => ({ user, loading, login, signup, logout }),
    [user, loading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return context;
}
