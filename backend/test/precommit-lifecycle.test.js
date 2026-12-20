import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-bytes';
process.env.GITHUB_TOKEN_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
process.env.ANALYSIS_ENGINE_URL = 'http://analysis.test';

const [
  { default: app },
  { default: User },
  { default: PreCommitReport },
  { authCookieName, createSessionToken },
] = await Promise.all([
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/PreCommitReport.js'),
  import('../src/utils/auth.js'),
]);

const originalFetch = globalThis.fetch;
const originalFindById = User.findById;
const originalFindOneAndUpdate = PreCommitReport.findOneAndUpdate;
const originalFind = PreCommitReport.find;
const originalFindOne = PreCommitReport.findOne;
const records = new Map();
const engineRequests = [];
const reportId = 'c'.repeat(24);
const firstUserId = 'a'.repeat(24);
const secondUserId = 'b'.repeat(24);
const authCookie = `${authCookieName}=${createSessionToken(firstUserId)}`;
let server;
let baseUrl;

const snapshot = {
  repository: { id: 'd'.repeat(64), name: 'sample-repo', remote: null },
  branch: 'feature/precommit',
  baseCommitSha: '1'.repeat(40),
  headCommitSha: '2'.repeat(40),
  snapshotId: 'e'.repeat(64),
  files: [{
    path: 'src/module.js',
    previousPath: null,
    status: 'modified',
    additions: 2,
    deletions: 1,
    patch: '@@ -1 +1,2 @@\n+export const changed = true;',
  }],
  headSourcesBase64: Buffer.from('{"src/module.js":"export const changed = true;"}').toString('base64'),
  baseFiles: { 'src/module.js': 'export const changed = false;' },
  repositoryWarnings: [],
};

function analysisResult(requestBody) {
  return {
    commitSha: requestBody.commitSha,
    analysisType: 'precommit',
    snapshotId: requestBody.snapshotId,
    baseCommitSha: requestBody.baseCommitSha,
    headCommitSha: requestBody.headCommitSha,
    branch: requestBody.branch,
    summary: {
      changedFileCount: requestBody.files.length,
      dependencyChangeCount: 0,
      internalLinkCount: 0,
      dependencyManifestCount: 0,
      languages: ['javascript'],
    },
    files: requestBody.files.map((file) => ({
      path: file.path,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      language: 'javascript',
      isDependencyManifest: false,
      structureChanges: [],
      exportChanges: [],
      endpointChanges: [],
    })),
    dependencies: {
      changes: [],
      links: [],
      manifests: [],
      directAffectedFiles: [],
      indirectAffectedFiles: [],
      potentiallyUnaffected: { count: 0, files: [], truncated: false },
      referencedModules: [],
      potentiallyAffectedFunctions: [],
      impactGraph: { nodes: [], edges: [], truncated: false },
      unresolvedImports: [],
      dynamicImports: [],
      repositoryGraph: { sourceFileCount: 1, dependencyEdgeCount: 0, languages: ['javascript'] },
    },
    warnings: [],
    isRiskPrediction: false,
    analysisLimitations: [],
    riskPrediction: {
      status: 'insufficient_data',
      target: 'completed GitHub CI/check failure',
      model: 'logistic_regression_baseline',
      failureScore: null,
      failureLikelihood: null,
      riskLevel: null,
      reason: 'Insufficient labeled history.',
      training: {
        labeledCommitCount: 0,
        successCount: 0,
        failureCount: 0,
        minimumCommitCount: 30,
        minimumPerOutcome: 5,
      },
      evaluation: null,
      explanations: [],
    },
  };
}

before(async () => {
  User.findById = (id) => ({
    select: async () => ({
      id: String(id),
      name: 'Test User',
      email: 'test@example.invalid',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
  });
  PreCommitReport.findOneAndUpdate = (filter, update) => {
    const record = {
      _id: reportId,
      ...update.$setOnInsert,
      ...update.$set,
    };
    records.set(reportId, record);
    return { select: async () => ({ _id: reportId, analyzedAt: record.analyzedAt }) };
  };
  PreCommitReport.find = (filter) => {
    let limit = 20;
    return {
      sort() { return this; },
      limit(value) { limit = value; return this; },
      select() { return this; },
      lean: async () => [...records.values()]
        .filter((record) => String(record.userId) === String(filter.userId))
        .slice(0, limit),
    };
  };
  PreCommitReport.findOne = (filter) => ({
    lean: async () => [...records.values()].find((record) => (
      record._id === String(filter._id)
      && String(record.userId) === String(filter.userId)
    )) ?? null,
  });
  globalThis.fetch = async (input, options) => {
    const url = String(input);
    if (url !== 'http://analysis.test/analyze/precommit') {
      throw new Error('Unexpected request in pre-commit lifecycle test.');
    }
    const requestBody = JSON.parse(options.body);
    engineRequests.push(requestBody);
    return new Response(JSON.stringify(analysisResult(requestBody)), { status: 200 });
  };

  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  User.findById = originalFindById;
  PreCommitReport.findOneAndUpdate = originalFindOneAndUpdate;
  PreCommitReport.find = originalFind;
  PreCommitReport.findOne = originalFindOne;
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test('pre-commit reports require authentication and the configured browser origin', async () => {
  const unauthenticated = await originalFetch(`${baseUrl}/api/pre-commit/reports`);
  assert.equal(unauthenticated.status, 401);

  const untrustedOrigin = await originalFetch(`${baseUrl}/api/pre-commit/analyses`, {
    method: 'POST',
    headers: {
      Cookie: authCookie,
      Origin: 'https://attacker.invalid',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(snapshot),
  });
  assert.equal(untrustedOrigin.status, 403);
});

test('analysis uses the exact local snapshot and persists a user-owned report', async () => {
  const response = await originalFetch(`${baseUrl}/api/pre-commit/analyses`, {
    method: 'POST',
    headers: {
      Cookie: authCookie,
      Origin: process.env.FRONTEND_ORIGIN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(snapshot),
  });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.snapshotId, snapshot.snapshotId);
  assert.equal(result.baseCommitSha, snapshot.baseCommitSha);
  assert.equal(result.headCommitSha, snapshot.headCommitSha);
  assert.equal(result.reportId, reportId);
  assert.equal(result.riskPrediction.status, 'insufficient_data');
  assert.equal(engineRequests.length, 1);
  assert.equal(engineRequests[0].headSourcesBase64, snapshot.headSourcesBase64);
  assert.equal(engineRequests[0].files[0].path, 'src/module.js');
  assert.equal('githubToken' in engineRequests[0], false);
  assert.equal(records.get(reportId).repositoryId, snapshot.repository.id);

  const historyResponse = await originalFetch(`${baseUrl}/api/pre-commit/reports`, {
    headers: { Cookie: authCookie },
  });
  assert.equal(historyResponse.status, 200);
  const history = await historyResponse.json();
  assert.equal(history.reports.length, 1);
  assert.equal(history.reports[0].id, reportId);

  const detailResponse = await originalFetch(`${baseUrl}/api/pre-commit/reports/${reportId}`, {
    headers: { Cookie: authCookie },
  });
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.snapshotId, snapshot.snapshotId);
  assert.equal(detail.dependencies.impactGraph.nodes.length, 0);

  const otherUserResponse = await originalFetch(`${baseUrl}/api/pre-commit/reports/${reportId}`, {
    headers: {
      Cookie: `${authCookieName}=${createSessionToken(secondUserId)}`,
    },
  });
  assert.equal(otherUserResponse.status, 404);
});

test('rejects unsafe paths and sensitive-file diffs before calling the analysis service', async () => {
  for (const invalidFile of [
    { ...snapshot.files[0], path: '../outside.js' },
    { ...snapshot.files[0], path: '.env.production', patch: 'TOKEN=secret' },
  ]) {
    const response = await originalFetch(`${baseUrl}/api/pre-commit/analyses`, {
      method: 'POST',
      headers: {
        Cookie: authCookie,
        Origin: process.env.FRONTEND_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...snapshot, files: [invalidFile] }),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(engineRequests.length, 1);
});
