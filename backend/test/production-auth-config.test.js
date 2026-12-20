import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.NODE_ENV = 'production';
process.env.FRONTEND_ORIGIN = ' https://frontend.example.test/// , http://localhost:5173/ ';
process.env.JWT_SECRET = 'production-test-secret-with-more-than-thirty-two-bytes';

const [{ default: app }, { default: User }, { config }, auth] = await Promise.all([
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/config/env.js'),
  import('../src/utils/auth.js'),
]);

let server;
let baseUrl;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('production trusts the Render proxy and uses the normalized frontend allowlist for CORS', async () => {
  assert.equal(app.get('trust proxy'), 1);
  assert.deepEqual(config.frontendOrigins, [
    'https://frontend.example.test',
    'http://localhost:5173',
  ]);

  const allowedOrigins = [
    'https://frontend.example.test',
    'http://localhost:5173',
  ];

  for (const origin of allowedOrigins) {
    const response = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: origin },
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  }

  const denied = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://untrusted.example.test' },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('production session cookies are secure and logout clears the same cookie path and attributes', async () => {
  assert.equal(auth.authCookieOptions.httpOnly, true);
  assert.equal(auth.authCookieOptions.secure, true);
  assert.equal(auth.authCookieOptions.sameSite, 'none');
  assert.equal(auth.authCookieOptions.path, '/api');

  const originalFindById = User.findById;
  User.findById = () => ({
    select: async () => ({
      id: 'production-user',
      name: 'Test User',
      email: 'test@example.test',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
  });

  try {
    const token = auth.createSessionToken('production-user');
    const sessionResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `${auth.authCookieName}=${token}` },
    });
    const sessionCookie = sessionResponse.headers.get('set-cookie');

    assert.equal(sessionResponse.status, 200);
    assert.match(sessionCookie, /HttpOnly/);
    assert.match(sessionCookie, /Secure/);
    assert.match(sessionCookie, /SameSite=None/);
    assert.match(sessionCookie, /Path=\/api;/);

    const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'https://frontend.example.test' },
    });
    const clearedCookie = logoutResponse.headers.get('set-cookie');

    assert.equal(logoutResponse.status, 204);
    assert.match(clearedCookie, /HttpOnly/);
    assert.match(clearedCookie, /Secure/);
    assert.match(clearedCookie, /SameSite=None/);
    assert.match(clearedCookie, /Path=\/api;/);
    assert.doesNotMatch(clearedCookie, /Path=\/api\/auth/);
  } finally {
    User.findById = originalFindById;
  }
});

test('production trusted-origin middleware accepts configured origins and still rejects other origins', async () => {
  const allowed = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'http://localhost:5173' },
  });
  assert.equal(allowed.status, 204);

  const denied = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'https://untrusted.example.test' },
  });
  assert.equal(denied.status, 403);
});
