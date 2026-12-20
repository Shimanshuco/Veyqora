const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

export async function githubRequest(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}/api/github${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (response.status === 204) {
    return null;
  }

  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error?.message || 'The GitHub request could not be completed.');
  }

  return body;
}
