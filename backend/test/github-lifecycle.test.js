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
  { default: GitHubConnection },
  { default: AnalysisReport },
  { authCookieName, createSessionToken },
  { decryptGithubToken },
] = await Promise.all([
  import('../src/app.js'),
  import('../src/models/User.js'),
  import('../src/models/GitHubConnection.js'),
  import('../src/models/AnalysisReport.js'),
  import('../src/utils/auth.js'),
  import('../src/utils/githubTokenCrypto.js'),
]);

const originalFetch = globalThis.fetch;
const originalFindById = User.findById;
const originalFindOne = GitHubConnection.findOne;
const originalFindOneAndUpdate = GitHubConnection.findOneAndUpdate;
const originalDeleteOne = GitHubConnection.deleteOne;
const originalReportFind = AnalysisReport.find;
const originalReportFindOne = AnalysisReport.findOne;
const originalReportFindOneAndUpdate = AnalysisReport.findOneAndUpdate;
const storedConnections = new Map();
const storedReports = new Map();
const githubRequests = [];
const analysisRequests = [];
const userId = 'lifecycle-test-user';
const sessionCookie = `${authCookieName}=${createSessionToken(userId)}`;
let server;
let baseUrl;

function findStoredConnection(id) {
  return storedConnections.get(String(id));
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
  GitHubConnection.findOneAndUpdate = (filter, update) => {
    const id = String(filter.userId);
    const previous = findStoredConnection(id);
    const connection = {
      ...(previous ?? { userId: id, createdAt: new Date() }),
      ...update.$set,
      updatedAt: new Date(),
    };
    storedConnections.set(id, connection);
    return {
      select: async () => ({
        githubLogin: connection.githubLogin,
        createdAt: connection.createdAt,
      }),
    };
  };
  GitHubConnection.findOne = (filter) => ({
    select: async () => findStoredConnection(filter.userId) ?? null,
  });
  GitHubConnection.deleteOne = async (filter) => ({
    deletedCount: storedConnections.delete(String(filter.userId)) ? 1 : 0,
  });
  AnalysisReport.findOneAndUpdate = (filter, update) => {
    const id = 'a'.repeat(24);
    const report = {
      _id: id,
      ...update.$setOnInsert,
      ...update.$set,
    };
    storedReports.set(id, report);
    return { select: async () => ({ _id: id, analyzedAt: report.analyzedAt }) };
  };
  AnalysisReport.find = (filter) => {
    let limit = 20;
    const query = {
      sort() { return this; },
      limit(value) { limit = value; return this; },
      select() { return this; },
      lean: async () => [...storedReports.values()]
        .filter((report) => String(report.userId) === String(filter.userId))
        .slice(0, limit),
    };
    return query;
  };
  AnalysisReport.findOne = (filter) => ({
    lean: async () => [...storedReports.values()].find((report) => (
      report._id === String(filter._id)
      && String(report.userId) === String(filter.userId)
    )) ?? null,
  });

  globalThis.fetch = async (input, options) => {
    const url = String(input);
    if (url === 'http://analysis.test/analyze/commit') {
      const requestBody = JSON.parse(options.body);
      analysisRequests.push(requestBody);
      return new Response(JSON.stringify({
        commitSha: requestBody.commitSha,
        summary: {
          changedFileCount: requestBody.files.length,
          dependencyChangeCount: 1,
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
          dependencies: [],
          patchAvailable: Boolean(file.patch),
          isDependencyManifest: false,
        })),
        dependencies: {
          changes: [{
            sourceFile: 'src/Cart.jsx',
            specifier: '../utils/validation.js',
            action: 'added',
            kind: 'internal-module',
            targetFile: 'src/utils/validation.js',
          }],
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
          repositoryGraph: { sourceFileCount: 0, dependencyEdgeCount: 0, languages: [] },
        },
        warnings: ['Structural analysis only.'],
        isRiskPrediction: false,
        analysisLimitations: [],
        riskPrediction: {
          status: 'insufficient_data',
          target: 'completed GitHub CI/check failure',
          model: 'logistic_regression_baseline',
          failureScore: null,
          failureLikelihood: null,
          riskLevel: null,
          reason: 'No historical labels.',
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
      }), { status: 200 });
    }
    if (!url.startsWith('https://api.github.com/')) {
      return originalFetch(input, options);
    }

    const authorization = new Headers(options.headers).get('authorization');
    githubRequests.push({ url, authorization });
    if (url === 'https://api.github.com/user') {
      return new Response(JSON.stringify({ login: 'Himanshuco' }), { status: 200 });
    }
    if (url === `https://api.github.com/repos/Himanshuco/repository-1/commits/${'c'.repeat(40)}`) {
      return new Response(JSON.stringify({
        sha: 'c'.repeat(40),
        files: [{
          filename: 'src/Cart.jsx',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: "@@ -1 +1,2 @@\n+import { validate } from '../utils/validation.js';",
        }],
      }), { status: 200 });
    }
    if (url === 'https://api.github.com/repos/Himanshuco/repository-1/commits?per_page=50&page=1') {
      return new Response(JSON.stringify([{ sha: 'c'.repeat(40) }]), { status: 200 });
    }
    if (url === `https://api.github.com/repos/Himanshuco/repository-1/tarball/${'c'.repeat(40)}`) {
      return new Response(Buffer.from('test-archive'));
    }
    if (url.startsWith('https://api.github.com/user/repos?')) {
      return new Response(JSON.stringify(Array.from({ length: 14 }, (_, index) => ({
        id: index + 1,
        name: `repository-${index + 1}`,
        full_name: `Himanshuco/repository-${index + 1}`,
        private: index === 0,
        default_branch: 'main',
        updated_at: '2026-01-02T00:00:00.000Z',
        html_url: `https://github.com/Himanshuco/repository-${index + 1}`,
      }))), { status: 200 });
    }
    throw new Error('Unexpected mocked GitHub request.');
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
  GitHubConnection.findOne = originalFindOne;
  GitHubConnection.findOneAndUpdate = originalFindOneAndUpdate;
  GitHubConnection.deleteOne = originalDeleteOne;
  AnalysisReport.find = originalReportFind;
  AnalysisReport.findOne = originalReportFindOne;
  AnalysisReport.findOneAndUpdate = originalReportFindOneAndUpdate;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('GitHub connection lifecycle submits, replaces, analyzes, saves, and disconnects per-user data', async () => {
  const request = (path, method = 'GET', body, cookie = sessionCookie) => originalFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Cookie: cookie,
      Origin: process.env.FRONTEND_ORIGIN,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const initialToken = 'github_pat_initial_lifecycle_test_token';
  const replacementToken = 'github_pat_replacement_lifecycle_test_token';

  const initialConnectionResponse = await request('/api/github/connection', 'POST', {
    token: initialToken,
  });
  assert.equal(initialConnectionResponse.status, 200);
  const initialConnection = await initialConnectionResponse.json();
  assert.equal(initialConnection.connection.githubLogin, 'Himanshuco');
  assert.equal(JSON.stringify(initialConnection).includes(initialToken), false);
  assert.equal(storedConnections.size, 1);
  assert.equal(decryptGithubToken(findStoredConnection(userId)), initialToken);

  const initialRepositoriesResponse = await request('/api/github/repositories?page=1');
  assert.equal(initialRepositoriesResponse.status, 200);
  const initialRepositories = await initialRepositoriesResponse.json();
  assert.equal(initialRepositories.repositories.length, 14);
  assert.equal(initialRepositories.repositories[0].private, true);
  assert.equal(githubRequests.at(-1).authorization, `Bearer ${initialToken}`);

  const replacementResponse = await request('/api/github/connection', 'POST', {
    token: replacementToken,
  });
  assert.equal(replacementResponse.status, 200);
  assert.equal(storedConnections.size, 1);
  assert.equal(decryptGithubToken(findStoredConnection(userId)), replacementToken);

  const replacementRepositoriesResponse = await request('/api/github/repositories?page=1');
  assert.equal(replacementRepositoriesResponse.status, 200);
  assert.equal(githubRequests.at(-1).authorization, `Bearer ${replacementToken}`);

  const analysisSha = 'c'.repeat(40);
  const analysisResponse = await request(
    `/api/github/repositories/Himanshuco/repository-1/commits/${analysisSha}/analysis`,
    'POST',
  );
  assert.equal(analysisResponse.status, 200);
  const analysisReport = await analysisResponse.json();
  assert.equal(analysisReport.commitSha, analysisSha);
  assert.equal(analysisReport.files[0].path, 'src/Cart.jsx');
  assert.equal(analysisReport.dependencies.changes[0].targetFile, 'src/utils/validation.js');
  assert.equal(analysisReport.isRiskPrediction, false);
  assert.equal(analysisReport.analysisId, 'a'.repeat(24));
  assert.equal(githubRequests.at(-1).authorization, `Bearer ${replacementToken}`);
  assert.equal(analysisRequests.length, 1);
  assert.ok(analysisRequests[0].headArchiveBase64);
  assert.equal(JSON.stringify(analysisRequests[0]).includes(replacementToken), false);

  const reportsResponse = await request('/api/github/analyses');
  assert.equal(reportsResponse.status, 200);
  const reports = await reportsResponse.json();
  assert.equal(reports.reports.length, 1);
  assert.equal(reports.reports[0].repositoryFullName, 'Himanshuco/repository-1');
  const reportResponse = await request(`/api/github/analyses/${analysisReport.analysisId}`);
  assert.equal(reportResponse.status, 200);
  const savedReport = await reportResponse.json();
  assert.equal(savedReport.commitSha, analysisSha);
  assert.equal(savedReport.files[0].path, 'src/Cart.jsx');
  assert.equal('headArchiveBase64' in savedReport, false);
  assert.equal('patch' in savedReport.files[0], false);

  const otherCookie = `${authCookieName}=${createSessionToken('another-user')}`;
  const privateReportResponse = await request(
    `/api/github/analyses/${analysisReport.analysisId}`,
    'GET',
    undefined,
    otherCookie,
  );
  assert.equal(privateReportResponse.status, 404);
  const otherHistoryResponse = await request('/api/github/analyses', 'GET', undefined, otherCookie);
  assert.deepEqual(await otherHistoryResponse.json(), { reports: [] });

  const disconnectResponse = await request('/api/github/connection', 'DELETE');
  assert.equal(disconnectResponse.status, 204);
  assert.equal(storedConnections.size, 0);

  const disconnectedStatusResponse = await request('/api/github/connection');
  assert.deepEqual(await disconnectedStatusResponse.json(), { connection: null });
  const disconnectedRepositoriesResponse = await request('/api/github/repositories?page=1');
  assert.equal(disconnectedRepositoriesResponse.status, 404);
});
