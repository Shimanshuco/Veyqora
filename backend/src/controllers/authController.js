import { loginUser, registerUser, toPublicUser } from '../services/authService.js';
import { authCookieName, authCookieOptions, createSessionToken } from '../utils/auth.js';

function sendSession(response, result, statusCode) {
  response.cookie(authCookieName, createSessionToken(result.id), authCookieOptions);
  response.status(statusCode).json({ user: result.user });
}

export async function register(request, response) {
  const result = await registerUser(request.body);
  sendSession(response, result, 201);
}

export async function login(request, response) {
  const result = await loginUser(request.body);
  sendSession(response, result, 200);
}

export function logout(_request, response) {
  const { maxAge, ...clearOptions } = authCookieOptions;
  response.clearCookie(authCookieName, clearOptions);
  response.clearCookie(authCookieName, { ...clearOptions, path: '/api/auth' });
  response.status(204).end();
}

export function currentUser(request, response) {
  response.cookie(authCookieName, request.sessionToken, authCookieOptions);
  response.status(200).json({ user: toPublicUser(request.user) });
}
