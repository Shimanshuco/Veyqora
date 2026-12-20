import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';

export const authCookieName = 'veyqora_session';
export const authCookieOptions = Object.freeze({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: config.isProduction ? 'none' : 'strict',
  path: '/api',
  maxAge: 60 * 60 * 1000,
});

export function createSessionToken(userId) {
  if (!config.jwtSecret || Buffer.byteLength(config.jwtSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }

  return jwt.sign({}, config.jwtSecret, {
    subject: userId.toString(),
    expiresIn: '1h',
    issuer: 'veyqora-api',
    audience: 'veyqora-web',
  });
}

export function verifySessionToken(token) {
  return jwt.verify(token, config.jwtSecret, {
    issuer: 'veyqora-api',
    audience: 'veyqora-web',
  });
}
