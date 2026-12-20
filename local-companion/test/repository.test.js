import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, test } from 'node:test';
import { getAnalysisContext, getSnapshot, resolveRepository } from '../src/repository.js';
import { createCompanionServer } from '../src/server.js';

const temporaryDirectories = [];

async function createRepository() {
  const root = await mkdtemp(path.join(tmpdir(), 'veyqora-precommit-'));
  temporaryDirectories.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'VEYQORA Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'veyqora@example.test'], { cwd: root });
  await mkdir(path.join(root, 'src', 'config'), { recursive: true });
  await mkdir(path.join(root, 'src', 'pages'), { recursive: true });
  await writeFile(path.join(root, 'src', 'config', 'api.ts'), "export const API_URL = '/old';\n");
  await writeFile(path.join(root, 'src', 'pages', 'Home.tsx'), "import { API_URL } from '../config/api';\nexport const home = API_URL;\n");
  await writeFile(path.join(root, 'src', 'old.ts'), 'export const originalName = true;\n');
  await writeFile(path.join(root, 'src', 'obsolete.ts'), 'export const removed = true;\n');
  await writeFile(path.join(root, '.env'), 'API_KEY=initial-secret\n');
  await mkdir(path.join(root, 'node_modules', 'fake'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'fake', 'index.ts'), 'export const ignored = true;\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'Initial fixture'], { cwd: root });
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

test('reads staged, unstaged, untracked, deleted, renamed, and redacted changes without committing', async () => {
  const root = await createRepository();
  const repository = await resolveRepository(root);
  const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

  await writeFile(path.join(root, 'src', 'config', 'api.ts'), "export const API_URL = '/new';\n");
  execFileSync('git', ['add', 'src/config/api.ts'], { cwd: root });
  await writeFile(path.join(root, 'src', 'pages', 'Home.tsx'), "import { API_URL } from '../config/api';\nexport const home = `${API_URL}/v2`;\n");
  await writeFile(path.join(root, 'src', 'new.ts'), "import { API_URL } from './config/api';\nexport const endpoint = API_URL;\n");
  await rm(path.join(root, 'src', 'obsolete.ts'));
  await writeFile(path.join(root, 'src', 'renamed.ts'), await readFile(path.join(root, 'src', 'old.ts')));
  await rm(path.join(root, 'src', 'old.ts'));
  await writeFile(path.join(root, '.env'), 'API_KEY=updated-secret\n');

  const snapshot = await getSnapshot(repository);
  const byPath = new Map(snapshot.files.map((file) => [file.path, file]));

  assert.equal(snapshot.baseCommitSha, headBefore);
  assert.equal(snapshot.headCommitSha, headBefore);
  assert.equal(byPath.get('src/config/api.ts').status, 'modified');
  assert.equal(byPath.get('src/pages/Home.tsx').status, 'modified');
  assert.equal(byPath.get('src/new.ts').status, 'added');
  assert.equal(byPath.get('src/new.ts').additions, 2);
  assert.equal(byPath.get('src/obsolete.ts').status, 'deleted');
  assert.equal(byPath.get('src/renamed.ts').status, 'renamed');
  assert.equal(byPath.get('src/renamed.ts').previousPath, 'src/old.ts');
  assert.equal(byPath.get('.env').redacted, true);
  assert.equal(byPath.get('.env').patch, null);
  assert.equal(snapshot.files.some((file) => file.path.includes('node_modules')), false);
  assert.ok(snapshot.summary.additions > 0);

  const context = await getAnalysisContext(repository, snapshot.snapshotId, snapshot.baseCommitSha);
  const headSources = JSON.parse(
    gunzipSync(Buffer.from(context.headSourcesBase64, 'base64')).toString('utf8'),
  );
  assert.equal(headSources['src/config/api.ts'], "export const API_URL = '/new';\n");
  assert.equal(headSources['src/renamed.ts'], 'export const originalName = true;\n');
  assert.equal(headSources['src/pages/Home.tsx'].includes('/v2'), true);
  assert.equal(headSources['node_modules/fake/index.ts'], undefined);
  assert.equal(headSources['.env'], undefined);
  assert.equal(context.baseFiles['src/config/api.ts'], "export const API_URL = '/old';\n");
  assert.equal(context.baseFiles['src/old.ts'], 'export const originalName = true;\n');
  assert.match(snapshot.warnings.join(' '), /sensitive file/);

  const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(headAfter, headBefore);
});

test('working-tree snapshot changes after edits and stale analysis contexts are rejected', async () => {
  const root = await createRepository();
  const repository = await resolveRepository(root);
  await writeFile(path.join(root, 'src', 'config', 'api.ts'), "export const API_URL = '/first';\n");
  const previous = await getSnapshot(repository);

  await writeFile(path.join(root, 'src', 'config', 'api.ts'), "export const API_URL = '/second';\n");
  const current = await getSnapshot(repository);

  assert.notEqual(current.snapshotId, previous.snapshotId);
  await assert.rejects(
    getAnalysisContext(repository, previous.snapshotId, previous.baseCommitSha),
    (error) => error.statusCode === 409,
  );
});

test('companion requires the approved origin and process pairing code', async () => {
  const root = await createRepository();
  const repository = await resolveRepository(root);
  const { server } = createCompanionServer({
    repository,
    origin: 'http://localhost:5173',
    pairingToken: 'test-pairing-token',
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const deniedOrigin = await fetch(`${baseUrl}/api/v1/snapshot`, {
      headers: { Origin: 'https://untrusted.example' },
    });
    assert.equal(deniedOrigin.status, 403);

    const deniedPairing = await fetch(`${baseUrl}/api/v1/snapshot`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(deniedPairing.status, 401);

    const privateNetworkPreflight = await fetch(`${baseUrl}/api/v1/snapshot`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(privateNetworkPreflight.status, 204);
    assert.equal(privateNetworkPreflight.headers.get('access-control-allow-private-network'), 'true');

    const response = await fetch(`${baseUrl}/api/v1/snapshot`, {
      headers: {
        Authorization: 'Bearer test-pairing-token',
        Origin: 'http://localhost:5173',
      },
    });
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.repository.name, path.basename(root));
    assert.equal(snapshot.files.length, 0);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('rejects invalid base commit references', async () => {
  const root = await createRepository();
  const repository = await resolveRepository(root);
  await assert.rejects(
    getSnapshot(repository, 'HEAD; git status'),
    (error) => error.statusCode === 400,
  );
});
