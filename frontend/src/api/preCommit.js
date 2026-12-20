const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';
const companionBaseUrl = import.meta.env.VITE_LOCAL_COMPANION_URL || 'http://127.0.0.1:8731';

async function readJson(response, fallbackMessage) {
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(fallbackMessage);
  }
  if (!response.ok) {
    throw new Error(body.error?.message || body.error || fallbackMessage);
  }
  return body;
}

export async function companionRequest(path, pairingCode, options = {}) {
  const response = await fetch(`${companionBaseUrl}${path}`, {
    ...options,
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${pairingCode}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  return readJson(response, 'The local repository companion returned an invalid response.');
}

export async function preCommitRequest(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}/api/pre-commit${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  return readJson(response, 'The pre-commit analysis request could not be completed.');
}
