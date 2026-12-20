import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config/env.js';

function getEncryptionKey() {
  if (!/^[\da-f]{64}$/i.test(config.githubTokenEncryptionKey ?? '')) {
    throw new Error('GITHUB_TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }

  return Buffer.from(config.githubTokenEncryptionKey, 'hex');
}

export function encryptGithubToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);

  return {
    tokenCiphertext: ciphertext.toString('base64'),
    tokenIv: iv.toString('base64'),
    tokenAuthTag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptGithubToken(connection) {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(connection.tokenIv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(connection.tokenAuthTag, 'base64'));

  return Buffer.concat([
    decipher.update(Buffer.from(connection.tokenCiphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
