import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { CompanionError, getAnalysisContext, getSnapshot } from './repository.js';

const MAX_REQUEST_BYTES = 4096;

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  try {
    const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    return hostname === '127.0.0.1' || hostname === 'localhost';
  } catch {
    return false;
  }
}

function hasValidPairingCode(request, pairingToken) {
  const authorization = request.headers.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return false;
  const received = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(pairingToken);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function readJsonBody(request) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_REQUEST_BYTES) {
      throw new CompanionError(413, 'The local companion request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new CompanionError(400, 'Request body must contain valid JSON.');
  }
}

export function createCompanionServer({
  repository,
  origin,
  pairingToken = randomBytes(32).toString('base64url'),
}) {
  const server = createServer(async (request, response) => {
    const requestOrigin = request.headers.origin;
    if (requestOrigin !== origin || !isLoopbackHost(request.headers.host)) {
      sendJson(response, 403, { error: 'Request origin or host is not allowed.' });
      return;
    }

    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Max-Age', '600');
    response.setHeader('Vary', 'Origin, Access-Control-Request-Private-Network');
    if (request.method === 'OPTIONS') {
      if (request.headers['access-control-request-private-network'] === 'true') {
        response.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      response.writeHead(204, { 'Cache-Control': 'no-store' });
      response.end();
      return;
    }

    let url;
    try {
      url = new URL(request.url, 'http://127.0.0.1');
    } catch {
      sendJson(response, 400, { error: 'Invalid request URL.' });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, { service: 'veyqora-local-companion', status: 'ok' });
      return;
    }

    if (!hasValidPairingCode(request, pairingToken)) {
      sendJson(response, 401, { error: 'Pair this browser with the local companion.' });
      return;
    }

    try {
      if (request.method === 'GET' && url.pathname === '/api/v1/snapshot') {
        sendJson(response, 200, await getSnapshot(repository, url.searchParams.get('baseCommit') ?? undefined));
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/analysis-context') {
        const body = await readJsonBody(request);
        if (
          !body
          || typeof body.snapshotId !== 'string'
          || !/^[\da-f]{64}$/i.test(body.snapshotId)
          || typeof body.baseCommitSha !== 'string'
          || !/^[\da-f]{40}$/i.test(body.baseCommitSha)
        ) {
          sendJson(response, 400, { error: 'A valid snapshot ID and base commit are required.' });
          return;
        }
        sendJson(
          response,
          200,
          await getAnalysisContext(repository, body.snapshotId, body.baseCommitSha),
        );
        return;
      }

      sendJson(response, 404, { error: 'Local companion endpoint not found.' });
    } catch (error) {
      if (error instanceof CompanionError) {
        sendJson(response, error.statusCode, { error: error.message });
        return;
      }
      console.error('The local companion could not complete the repository operation.');
      sendJson(response, 500, { error: 'The local companion could not inspect the selected repository.' });
    }
  });

  return { server, pairingToken };
}

function parseArguments(argumentsList) {
  const options = {
    origin: process.env.VEYQORA_ORIGIN ?? 'http://localhost:5173',
    port: Number(process.env.VEYQORA_LOCAL_PORT ?? '8731'),
    repositoryPath: '',
  };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const key = argumentsList[index];
    const value = argumentsList[index + 1];
    if (key === '--repo' || key === '--origin' || key === '--port') {
      if (!value) throw new Error(`Missing value for ${key}.`);
      if (key === '--repo') options.repositoryPath = value;
      if (key === '--origin') options.origin = value;
      if (key === '--port') options.port = Number(value);
      index += 1;
    } else {
      throw new Error(`Unknown option ${key}.`);
    }
  }
  if (!options.repositoryPath) {
    throw new Error('Select a local Git repository with --repo <path>.');
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) {
    throw new Error('Port must be an integer between 1024 and 65535.');
  }
  let origin;
  try {
    const parsedOrigin = new URL(options.origin);
    if (
      !['http:', 'https:'].includes(parsedOrigin.protocol)
      || parsedOrigin.origin !== options.origin
      || parsedOrigin.username
      || parsedOrigin.password
    ) {
      throw new Error();
    }
    origin = parsedOrigin.origin;
  } catch {
    throw new Error('Origin must be an exact HTTP(S) frontend origin without a path.');
  }
  return { ...options, origin };
}

async function startFromCommandLine() {
  try {
    const { repositoryPath, origin, port } = parseArguments(process.argv.slice(2));
    const { resolveRepository } = await import('./repository.js');
    const repository = await resolveRepository(repositoryPath);
    const { server, pairingToken } = createCompanionServer({ repository, origin });
    server.on('error', () => {
      console.error('The local companion could not bind to the selected loopback port.');
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(`VEYQORA local companion listening on http://127.0.0.1:${port}`);
      console.log(`Selected repository: ${repository.name}`);
      console.log(`Allowed VEYQORA origin: ${origin}`);
      console.log(`Pairing code (valid until this process exits): ${pairingToken}`);
      console.log('The companion only reads Git state and source files; it never creates commits.');
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startFromCommandLine();
}
