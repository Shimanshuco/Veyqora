import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-bytes';
process.env.NODE_ENV = 'test';
process.env.FRONTEND_ORIGIN = 'http://localhost:5173';

const [
  { default: app },
  { default: User },
  { validateLoginInput, validateRegistrationInput },
  auth,
] = await Promise.all([
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/services/authService.js'),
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

test('registration normalizes email and enforces a strong password length', () => {
  const result = validateRegistrationInput({
    name: '  Ada Lovelace ',
    email: ' ADA@EXAMPLE.COM ',
    password: 'a secure password',
  });

  assert.deepEqual(result, {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    password: 'a secure password',
  });

  assert.throws(
    () => validateRegistrationInput({ name: 'Ada', email: 'ada@example.com', password: 'short' }),
    { statusCode: 400 },
  );
  assert.throws(
    () => validateRegistrationInput({
      name: 'Ada',
      email: 'ada@example.com',
      password: 'é'.repeat(37),
    }),
    { statusCode: 400 },
  );
});

test('login normalizes email and rejects malformed credentials', () => {
  assert.deepEqual(validateLoginInput({ email: ' ADA@EXAMPLE.COM ', password: 'password' }), {
    email: 'ada@example.com',
    password: 'password',
  });
  assert.throws(() => validateLoginInput({ email: 'invalid', password: 'password' }), {
    statusCode: 400,
  });
});

test('session tokens are signed for the expected user and audience', () => {
  const token = auth.createSessionToken('user-123');
  const payload = auth.verifySessionToken(token);

  assert.equal(payload.sub, 'user-123');
  assert.equal(payload.aud, 'veyqora-web');
  assert.equal(auth.authCookieOptions.httpOnly, true);
  assert.equal(auth.authCookieOptions.secure, false);
  assert.equal(auth.authCookieOptions.sameSite, 'lax');
  assert.equal(auth.authCookieOptions.path, '/api');
});

test('password hashes are excluded from normal user queries', () => {
  assert.equal(User.schema.path('passwordHash').options.select, false);
});

test('protected profile endpoint rejects unauthenticated requests', async () => {
  const response = await fetch(`${baseUrl}/api/auth/me`);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.error.message, 'Authentication required.');
});

test('current-user endpoint migrates an existing session to the shared API cookie path', async () => {
  const originalFindById = User.findById;
  User.findById = () => ({
    select: async () => ({
      id: 'user-123',
      name: 'Test User',
      email: 'test@example.com',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
  });

  try {
    const token = auth.createSessionToken('user-123');
    const response = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `veyqora_session=${token}` },
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.user.email, 'test@example.com');
    assert.match(response.headers.get('set-cookie'), /Path=\/api;/);
  } finally {
    User.findById = originalFindById;
  }
});

test('registration endpoint returns validation errors without touching the database', async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
    },
    body: JSON.stringify({ name: 'A', email: 'not-an-email', password: 'short' }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error.message, 'Name must be between 2 and 80 characters.');
});

test('malformed JSON receives a client error response', async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
    },
    body: '{',
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error.message, 'Request body must contain valid JSON.');
});

test('authentication mutations reject requests from untrusted origins', async () => {
  const response = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'https://attacker.example' },
  });
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.error.message, 'Request origin is not allowed.');
});

test('logout clears the session cookie', async () => {
  const response = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'http://localhost:5173' },
  });

  assert.equal(response.status, 204);
  assert.match(response.headers.get('set-cookie'), /veyqora_session=/);
  assert.match(response.headers.get('set-cookie'), /Expires=/);
  assert.match(response.headers.get('set-cookie'), /Path=\/api;/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Lax/);
  assert.doesNotMatch(response.headers.get('set-cookie'), /;\s*Secure(?:;|$)/);
});
