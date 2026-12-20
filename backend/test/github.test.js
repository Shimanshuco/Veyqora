import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-bytes';
process.env.GITHUB_TOKEN_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
process.env.ANALYSIS_ENGINE_URL = 'http://analysis.test';

const [
  { default: app },
  { decryptGithubToken, encryptGithubToken },
  { normalizeGithubToken },
  {
    getGithubCommitChanges,
    getGithubCommitDiff,
    getGithubHistoricalCommitExamples,
    getGithubRepositorySnapshot,
    getGithubUser,
    listGithubCommits,
    listGithubRepositories,
  },
  { analyzeCommitChanges },
] = await Promise.all([
  import('../src/app.js'),
  import('../src/utils/githubTokenCrypto.js'),
  import('../src/services/githubConnectionService.js'),
  import('../src/services/githubApiService.js'),
  import('../src/services/analysisEngineService.js'),
]);

let server;
let baseUrl;
const originalFetch = globalThis.fetch;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test('GitHub tokens encrypt and decrypt without storing plaintext', () => {
  const token = 'github_pat_test_access_token_value';
  const encrypted = encryptGithubToken(token);

  assert.notEqual(encrypted.tokenCiphertext, token);
  assert.equal(decryptGithubToken(encrypted), token);
  assert.throws(() => decryptGithubToken({ ...encrypted, tokenAuthTag: 'invalid' }));
});

test('GitHub token input accepts a raw token or a Bearer-prefixed value', () => {
  assert.equal(normalizeGithubToken('  github_pat_example_token  '), 'github_pat_example_token');
  assert.equal(normalizeGithubToken('Bearer github_pat_example_token'), 'github_pat_example_token');
  assert.equal(normalizeGithubToken('"Bearer github_pat_example_token"'), 'github_pat_example_token');
  assert.equal(normalizeGithubToken('Authorization: Bearer github_pat_example_token'), 'github_pat_example_token');
  assert.equal(normalizeGithubToken(undefined), '');
});

test('encrypted GitHub token fields are excluded from normal database reads', async () => {
  const { default: GitHubConnection } = await import('../src/models/GitHubConnection.js');

  for (const field of ['tokenCiphertext', 'tokenIv', 'tokenAuthTag']) {
    assert.equal(GitHubConnection.schema.path(field).options.select, false);
  }
});

test('GitHub profile lookup uses a bearer token without returning it', async () => {
  let requestUrl;
  let requestHeaders;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestHeaders = new Headers(options.headers);
    return new Response(JSON.stringify({ login: 'octocat' }), { status: 200 });
  };

  const profile = await getGithubUser('github_pat_never_return_this');

  assert.equal(requestUrl, 'https://api.github.com/user');
  assert.equal(requestHeaders.get('authorization'), 'Bearer github_pat_never_return_this');
  assert.deepEqual(profile, { login: 'octocat' });
  assert.equal(JSON.stringify(profile).includes('github_pat_'), false);
});

test('invalid GitHub credentials return actionable guidance without echoing the token', async () => {
  const secret = 'github_pat_never_return_this';
  globalThis.fetch = async () => new Response(
    JSON.stringify({ message: 'Bad credentials' }),
    { status: 401 },
  );

  await assert.rejects(getGithubUser(secret), (error) => {
    assert.equal(error.statusCode, 401);
    assert.match(error.message, /Bad credentials/);
    assert.equal(error.message.includes(secret), false);
    return true;
  });
});

test('repository and commit responses are reduced to safe fields', async () => {
  const requestedUrls = [];
  const authorizationHeaders = [];
  globalThis.fetch = async (url, options) => {
    requestedUrls.push(url);
    authorizationHeaders.push(new Headers(options.headers).get('authorization'));
    if (url.includes('/user/repos?')) {
      return new Response(JSON.stringify([{
        id: 8,
        name: 'project',
        full_name: 'octocat/project',
        private: true,
        default_branch: 'main',
        updated_at: '2026-01-01T00:00:00Z',
        html_url: 'https://github.com/octocat/project',
        access_token: 'must-not-be-returned',
      }]), { status: 200 });
    }

    return new Response(JSON.stringify([{
      sha: 'a'.repeat(40),
      commit: {
        message: 'Improve tests\nDetails',
        author: { name: 'Octo Cat', date: '2026-01-02T00:00:00Z' },
      },
      author: { login: 'octocat' },
      html_url: 'https://github.com/octocat/project/commit',
    }]), { status: 200 });
  };

  const repositories = await listGithubRepositories('token', '2');
  const commits = await listGithubCommits('token', 'octocat', 'project', '1');

  assert.equal(new URL(requestedUrls[0]).searchParams.get('page'), '2');
  assert.deepEqual(authorizationHeaders, ['Bearer token', 'Bearer token']);
  assert.deepEqual(repositories.repositories[0], {
    id: 8,
    name: 'project',
    fullName: 'octocat/project',
    private: true,
    description: undefined,
    defaultBranch: 'main',
    updatedAt: '2026-01-01T00:00:00Z',
    htmlUrl: 'https://github.com/octocat/project',
  });
  assert.equal(JSON.stringify(repositories).includes('must-not-be-returned'), false);
  assert.equal(commits.commits[0].author, 'octocat');
  assert.equal(commits.commits[0].message, 'Improve tests\nDetails');
});

test('commit diff response is bounded and invalid repository paths are rejected', async () => {
  globalThis.fetch = async () => new Response('x'.repeat(2 * 1024 * 1024 + 1));

  await assert.rejects(
    getGithubCommitDiff('token', 'octocat', 'project', 'a'.repeat(40)),
    { statusCode: 413 },
  );
  await assert.rejects(
    listGithubCommits('token', 'octocat/other', 'project', '1'),
    { statusCode: 400 },
  );
  await assert.rejects(
    listGithubRepositories('token', '1garbage'),
    { statusCode: 400 },
  );
});

test('commit details are bounded and mapped to the analysis input contract', async () => {
  const sha = 'a'.repeat(40);
  let requestHeaders;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `https://api.github.com/repos/octocat/project/commits/${sha}`);
    requestHeaders = new Headers(options.headers);
    return new Response(JSON.stringify({
      sha,
      commit: { message: 'Update source' },
      parents: [{ sha: 'd'.repeat(40) }],
      files: [{
        filename: 'src/index.js',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-import oldModule from "./old.js";\n+import newModule from "./new.js";',
      }],
    }), { status: 200 });
  };

  const changes = await getGithubCommitChanges('test-token', 'octocat', 'project', sha);

  assert.equal(requestHeaders.get('authorization'), 'Bearer test-token');
  assert.equal(changes.commitSha, sha);
  assert.equal(changes.commitMessage, 'Update source');
  assert.equal(changes.parentSha, 'd'.repeat(40));
  assert.equal(changes.filesTruncated, false);
  assert.deepEqual(changes.files[0], {
    path: 'src/index.js',
    previousPath: null,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-import oldModule from "./old.js";\n+import newModule from "./new.js";',
  });

  globalThis.fetch = async () => new Response(JSON.stringify({
    sha,
    files: [{
      filename: 'src/large.js',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: 'x'.repeat(2 * 1024 * 1024),
    }],
  }), { status: 200 });
  await assert.rejects(
    getGithubCommitChanges('test-token', 'octocat', 'project', sha),
    { statusCode: 413 },
  );
});

test('repository snapshot sends only bounded source data to analysis', async () => {
  const sha = 'a'.repeat(40);
  const parentSha = 'd'.repeat(40);
  const archive = Buffer.from('fake-gzip-archive');
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, authorization: new Headers(options.headers).get('authorization') });
    if (url === `https://api.github.com/repos/octocat/project/tarball/${sha}`) {
      return new Response(archive);
    }
    if (url === `https://api.github.com/repos/octocat/project/contents/src/index.js?ref=${parentSha}`) {
      return new Response(JSON.stringify({
        encoding: 'base64',
        content: Buffer.from('export const oldValue = 1;').toString('base64'),
      }));
    }
    throw new Error(`Unexpected mocked GitHub request: ${url}`);
  };

  const snapshot = await getGithubRepositorySnapshot('private-test-token', 'octocat', 'project', {
    commitSha: sha,
    parentSha,
    files: [
      { path: 'src/index.js', status: 'modified' },
      { path: 'src/new.js', status: 'added' },
    ],
  });

  assert.equal(snapshot.headArchiveBase64, archive.toString('base64'));
  assert.deepEqual(snapshot.baseFiles, {
    'src/index.js': 'export const oldValue = 1;',
  });
  assert.deepEqual(snapshot.repositoryWarnings, []);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.authorization === 'Bearer private-test-token'));
});

test('historical check outcomes become bounded, token-free training examples', async () => {
  const currentSha = 'a'.repeat(40);
  const passingSha = 'b'.repeat(40);
  const failingSha = 'c'.repeat(40);
  const authorizations = [];
  globalThis.fetch = async (url, options) => {
    authorizations.push(new Headers(options.headers).get('authorization'));
    if (url === 'https://api.github.com/repos/octocat/project/commits?per_page=50&page=1') {
      return new Response(JSON.stringify([
        { sha: currentSha },
        { sha: passingSha },
        { sha: failingSha },
      ]));
    }
    if (url === `https://api.github.com/repos/octocat/project/commits/${passingSha}`) {
      return new Response(JSON.stringify({
        sha: passingSha,
        files: [{ filename: 'src/feature.js', status: 'modified', additions: 2, deletions: 1 }],
      }));
    }
    if (url === `https://api.github.com/repos/octocat/project/commits/${failingSha}`) {
      return new Response(JSON.stringify({
        sha: failingSha,
        files: [{ filename: 'tests/feature.test.js', status: 'modified', additions: 12, deletions: 2 }],
      }));
    }
    if (url === `https://api.github.com/repos/octocat/project/commits/${passingSha}/check-runs?per_page=100`) {
      return new Response(JSON.stringify({
        check_runs: [{ status: 'completed', conclusion: 'success' }],
      }));
    }
    if (url === `https://api.github.com/repos/octocat/project/commits/${failingSha}/check-runs?per_page=100`) {
      return new Response(JSON.stringify({
        check_runs: [{ status: 'completed', conclusion: 'failure' }],
      }));
    }
    if (url.endsWith(`/commits/${passingSha}/status`)) {
      return new Response(JSON.stringify({ state: 'success' }));
    }
    if (url.endsWith(`/commits/${failingSha}/status`)) {
      return new Response(JSON.stringify({ state: 'failure' }));
    }
    throw new Error(`Unexpected mocked GitHub request: ${url}`);
  };

  const history = await getGithubHistoricalCommitExamples(
    'private-test-token',
    'octocat',
    'project',
    currentSha,
  );

  assert.deepEqual(
    history.historicalCommits.map((example) => [example.commitSha, example.outcome]),
    [[passingSha, 'ci_pass'], [failingSha, 'ci_failure']],
  );
  assert.equal(history.historicalCommits[0].files[0].path, 'src/feature.js');
  assert.equal('patch' in history.historicalCommits[0].files[0], false);
  assert.deepEqual(history.historyWarnings, []);
  assert.ok(authorizations.every((authorization) => authorization === 'Bearer private-test-token'));
});

test('analysis service receives only commit change data and validates its report', async () => {
  const commit = {
    commitSha: 'b'.repeat(40),
    filesTruncated: false,
    files: [],
  };
  const report = {
    ...commit,
    summary: { changedFileCount: 0 },
    files: [],
    dependencies: {
      changes: [],
      links: [],
      manifests: [],
      directAffectedFiles: [],
      indirectAffectedFiles: [],
      referencedModules: [],
      potentiallyAffectedFunctions: [],
      unresolvedImports: [],
      dynamicImports: [],
      impactGraph: { nodes: [], edges: [] },
    },
    warnings: [],
    isRiskPrediction: false,
    analysisLimitations: [],
    riskPrediction: {
      status: 'insufficient_data',
      training: { labeledCommitCount: 0, successCount: 0, failureCount: 0 },
      failureScore: null,
      failureLikelihood: null,
      reason: 'No history.',
      explanations: [],
    },
  };
  let responseReport = report;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'http://analysis.test/analyze/commit');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).has('authorization'), false);
    assert.deepEqual(JSON.parse(options.body), commit);
    return new Response(JSON.stringify(responseReport), { status: 200 });
  };

  assert.deepEqual(await analyzeCommitChanges(commit), report);
  responseReport = {
    ...report,
    isRiskPrediction: true,
    riskPrediction: {
      ...report.riskPrediction,
      status: 'evaluated',
      failureScore: 61,
      failureLikelihood: 0.61,
      evaluation: {
        method: '5-fold stratified cross-validation',
        accuracy: 0.8,
        balancedAccuracy: 0.8,
        precision: 0.75,
        recall: 0.8,
        f1: 0.77,
        rocAuc: 0.82,
      },
    },
  };
  assert.deepEqual(await analyzeCommitChanges(commit), responseReport);
  responseReport = {
    ...report,
    isRiskPrediction: true,
    riskPrediction: {
      ...report.riskPrediction,
      status: 'evaluated',
      failureScore: 101,
      failureLikelihood: 1.01,
      evaluation: { method: '5-fold stratified cross-validation' },
    },
  };
  await assert.rejects(
    analyzeCommitChanges(commit),
    (error) => error.statusCode === 502 && /invalid risk prediction/.test(error.message),
  );
});

test('GitHub connection endpoints require an authenticated Veyqora session', async () => {
  globalThis.fetch = originalFetch;
  const response = await fetch(`${baseUrl}/api/github/connection`);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.error.message, 'Authentication required.');
});
