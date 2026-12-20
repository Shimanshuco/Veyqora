import 'dotenv/config';

const parsedPort = Number.parseInt(process.env.PORT ?? '5000', 10);

if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

export function normalizeOrigin(origin) {
  return typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';
}

const frontendOrigins = [
  ...new Set(
    (process.env.FRONTEND_ORIGIN ?? '')
      .split(',')
      .map(normalizeOrigin)
      .filter(Boolean),
  ),
];

export const config = Object.freeze({
  port: parsedPort,
  frontendOrigins: Object.freeze(frontendOrigins),
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  githubTokenEncryptionKey: process.env.GITHUB_TOKEN_ENCRYPTION_KEY,
  analysisEngineUrl: process.env.ANALYSIS_ENGINE_URL ?? 'http://127.0.0.1:8000',
  isProduction: process.env.NODE_ENV === 'production',
});

export function assertRuntimeConfig() {
  if (config.frontendOrigins.length === 0) {
    throw new Error('FRONTEND_ORIGIN must contain at least one allowed origin.');
  }

  if (!config.mongoUri) {
    throw new Error('MONGODB_URI is required to start the API.');
  }

  if (!config.jwtSecret || Buffer.byteLength(config.jwtSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }

  if (!/^[\da-f]{64}$/i.test(config.githubTokenEncryptionKey ?? '')) {
    throw new Error('GITHUB_TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }
}
