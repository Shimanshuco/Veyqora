import { HttpError } from '../utils/HttpError.js';

const apiUrl = 'https://api.github.com';
const apiVersion = '2022-11-28';
const pageSize = 100;
const diffMaxBytes = 2 * 1024 * 1024;
const commitAnalysisMaxBytes = 2 * 1024 * 1024;
const repositoryArchiveMaxBytes = 20 * 1024 * 1024;
const previousFileMaxBytes = 1024 * 1024;
const previousFilesTotalMaxBytes = 5 * 1024 * 1024;
const historicalCommitCount = 50;
const historicalCommitConcurrency = 6;
const supportedSourcePath = /\.(?:cjs|java|js|jsx|mjs|py|ts|tsx)$/i;

function githubError(status) {
  if (status === 401) {
    return new HttpError(
      401,
      'GitHub returned 401 (Bad credentials). Permissions do not cause this response. Confirm the token is active, unexpired, and for the selected GitHub account; then create a fresh token and paste its raw value.',
    );
  }
  if (status === 403) {
    return new HttpError(403, 'GitHub denied this request. Check token permissions or API limits.');
  }
  if (status === 404) {
    return new HttpError(404, 'Repository or commit not found, or the token cannot access it.');
  }
  return new HttpError(502, 'GitHub could not complete the request. Try again shortly.');
}

async function requestGithub(path, token, accept = 'application/vnd.github+json', timeoutMs = 15000) {
  let response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': apiVersion,
        'User-Agent': 'VEYQORA',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, 'Unable to reach GitHub. Try again shortly.');
  }

  if (!response.ok) {
    throw githubError(response.status);
  }

  return response;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, 'GitHub returned an invalid response.');
  }
}

async function readJsonWithLimit(response, maxBytes, message) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpError(413, message);
  }
  if (!response.body) {
    return readJson(response);
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, message);
    }
    chunks.push(Buffer.from(value));
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(502, 'GitHub returned an invalid response.');
  }
}

async function readBufferWithLimit(response, maxBytes, message) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpError(413, message);
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, message);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function validatePage(page) {
  const parsedPage = page === undefined ? 1 : Number(page);
  if (!Number.isInteger(parsedPage) || parsedPage < 1 || parsedPage > 10000) {
    throw new HttpError(400, 'Page must be a positive integer.');
  }
  return parsedPage;
}

function validateRepositoryPart(value) {
  if (typeof value !== 'string' || !/^[\w.-]{1,100}$/.test(value)) {
    throw new HttpError(400, 'Invalid GitHub repository identifier.');
  }
  return encodeURIComponent(value);
}

export async function getGithubUser(token) {
  const response = await requestGithub('/user', token);
  const profile = await readJson(response);
  if (typeof profile.login !== 'string' || !profile.login) {
    throw new HttpError(502, 'GitHub returned an invalid account profile.');
  }
  return { login: profile.login };
}

export async function listGithubRepositories(token, requestedPage) {
  const page = validatePage(requestedPage);
  const query = new URLSearchParams({
    affiliation: 'owner,collaborator,organization_member',
    per_page: String(pageSize),
    page: String(page),
    sort: 'updated',
  });
  const response = await requestGithub(`/user/repos?${query}`, token);
  const repositories = await readJson(response);

  if (!Array.isArray(repositories)) {
    throw new HttpError(502, 'GitHub returned an invalid repository list.');
  }

  return {
    repositories: repositories.map((repository) => ({
      id: repository.id,
      name: repository.name,
      fullName: repository.full_name,
      private: repository.private,
      description: repository.description,
      defaultBranch: repository.default_branch,
      updatedAt: repository.updated_at,
      htmlUrl: repository.html_url,
    })),
    page,
    hasMore: repositories.length === pageSize,
  };
}

export async function listGithubCommits(token, owner, repository, requestedPage) {
  const safeOwner = validateRepositoryPart(owner);
  const safeRepository = validateRepositoryPart(repository);
  const page = validatePage(requestedPage);
  const query = new URLSearchParams({ per_page: '30', page: String(page) });
  const response = await requestGithub(
    `/repos/${safeOwner}/${safeRepository}/commits?${query}`,
    token,
  );
  const commits = await readJson(response);

  if (!Array.isArray(commits)) {
    throw new HttpError(502, 'GitHub returned an invalid commit list.');
  }

  return {
    commits: commits.map((entry) => ({
      sha: entry.sha,
      message: entry.commit?.message ?? '',
      author: entry.author?.login ?? entry.commit?.author?.name ?? 'Unknown author',
      authoredAt: entry.commit?.author?.date ?? null,
      htmlUrl: entry.html_url,
    })),
    page,
    hasMore: commits.length === 30,
  };
}

export async function getGithubCommitDiff(token, owner, repository, sha) {
  const safeOwner = validateRepositoryPart(owner);
  const safeRepository = validateRepositoryPart(repository);
  if (typeof sha !== 'string' || !/^[\da-f]{7,64}$/i.test(sha)) {
    throw new HttpError(400, 'Commit SHA must be a hexadecimal commit identifier.');
  }

  const response = await requestGithub(
    `/repos/${safeOwner}/${safeRepository}/commits/${encodeURIComponent(sha)}`,
    token,
    'application/vnd.github.diff',
  );
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > diffMaxBytes) {
    throw new HttpError(413, 'This diff is larger than the 2 MB display limit.');
  }

  if (!response.body) {
    return { diff: '' };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > diffMaxBytes) {
      await reader.cancel();
      throw new HttpError(413, 'This diff is larger than the 2 MB display limit.');
    }
    chunks.push(Buffer.from(value));
  }

  return { diff: Buffer.concat(chunks).toString('utf8') };
}

export async function getGithubCommitChanges(token, owner, repository, sha) {
  const safeOwner = validateRepositoryPart(owner);
  const safeRepository = validateRepositoryPart(repository);
  if (typeof sha !== 'string' || !/^[\da-f]{7,64}$/i.test(sha)) {
    throw new HttpError(400, 'Commit SHA must be a hexadecimal commit identifier.');
  }

  const response = await requestGithub(
    `/repos/${safeOwner}/${safeRepository}/commits/${encodeURIComponent(sha)}`,
    token,
  );
  const commit = await readJsonWithLimit(
    response,
    commitAnalysisMaxBytes,
    'Commit details exceed the 2 MB analysis limit.',
  );
  if (typeof commit.sha !== 'string' || !Array.isArray(commit.files)) {
    throw new HttpError(502, 'GitHub returned incomplete commit details.');
  }

  return {
    commitSha: commit.sha,
    commitMessage: typeof commit.commit?.message === 'string' ? commit.commit.message : '',
    parentSha: typeof commit.parents?.[0]?.sha === 'string' ? commit.parents[0].sha : null,
    filesTruncated: commit.files.length >= 300,
    files: commit.files.slice(0, 300).map((file) => ({
      path: file.filename,
      previousPath: typeof file.previous_filename === 'string' ? file.previous_filename : null,
      status: file.status,
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
      patch: typeof file.patch === 'string' ? file.patch : null,
    })),
  };
}

export async function getGithubRepositorySnapshot(token, owner, repository, commit) {
  const safeOwner = validateRepositoryPart(owner);
  const safeRepository = validateRepositoryPart(repository);
  const archiveResponse = await requestGithub(
    `/repos/${safeOwner}/${safeRepository}/tarball/${encodeURIComponent(commit.commitSha)}`,
    token,
    'application/vnd.github+json',
    45000,
  );
  const archive = await readBufferWithLimit(
    archiveResponse,
    repositoryArchiveMaxBytes,
    'Repository source archive exceeds the 20 MB analysis limit.',
  );
  if (archive.length === 0) {
    throw new HttpError(502, 'GitHub returned an empty repository source archive.');
  }

  const oldSourceFiles = commit.parentSha
    ? commit.files.filter((file) => (
      file.status !== 'added'
      && supportedSourcePath.test(file.previousPath || file.path)
    ))
    : [];
  const baseFiles = {};
  const repositoryWarnings = [];
  let nextFileIndex = 0;
  let previousBytes = 0;

  async function loadPreviousFile(file) {
    const filePath = file.previousPath || file.path;
    const safePath = filePath.split('/').map((part) => encodeURIComponent(part)).join('/');
    const query = new URLSearchParams({ ref: commit.parentSha });
    const response = await requestGithub(
      `/repos/${safeOwner}/${safeRepository}/contents/${safePath}?${query}`,
      token,
    );
    const content = await readJsonWithLimit(
      response,
      previousFileMaxBytes * 2,
      `Previous version of ${filePath} exceeds the 1 MB analysis limit.`,
    );
    if (content.encoding !== 'base64' || typeof content.content !== 'string') {
      repositoryWarnings.push(`GitHub did not return base64 source content for ${filePath}.`);
      return;
    }
    const decoded = Buffer.from(content.content.replace(/\s/g, ''), 'base64');
    if (decoded.length > previousFileMaxBytes) {
      repositoryWarnings.push(`Previous version of ${filePath} exceeds the 1 MB analysis limit.`);
      return;
    }
    if (previousBytes + decoded.length > previousFilesTotalMaxBytes) {
      repositoryWarnings.push('Previous source files exceeded the 5 MB analysis limit; some comparisons were skipped.');
      return;
    }
    previousBytes += decoded.length;
    baseFiles[filePath] = decoded.toString('utf8');
  }

  async function worker() {
    while (nextFileIndex < oldSourceFiles.length && previousBytes < previousFilesTotalMaxBytes) {
      const currentIndex = nextFileIndex;
      nextFileIndex += 1;
      const file = oldSourceFiles[currentIndex];
      try {
        await loadPreviousFile(file);
      } catch (error) {
        if (error instanceof HttpError && error.statusCode === 404) {
          repositoryWarnings.push(`Previous version of ${file.previousPath || file.path} was not available.`);
          continue;
        }
        if (error instanceof HttpError && error.statusCode === 413) {
          repositoryWarnings.push(`Previous version of ${file.previousPath || file.path} exceeds the analysis limit.`);
          continue;
        }
        throw error;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, oldSourceFiles.length) }, () => worker()));
  if (nextFileIndex < oldSourceFiles.length) {
    repositoryWarnings.push('Previous source file retrieval stopped at the 5 MB analysis limit.');
  }

  return {
    headArchiveBase64: archive.toString('base64'),
    baseFiles,
    repositoryWarnings: [...new Set(repositoryWarnings)],
  };
}

function classifyCommitOutcome(checkRuns, combinedStatus) {
  const runs = Array.isArray(checkRuns?.check_runs) ? checkRuns.check_runs : [];
  const conclusions = runs
    .filter((run) => run.status === 'completed')
    .map((run) => run.conclusion);
  if (
    conclusions.some((conclusion) => (
      ['action_required', 'failure', 'startup_failure', 'timed_out'].includes(conclusion)
    ))
    || ['error', 'failure'].includes(combinedStatus?.state)
  ) {
    return 'ci_failure';
  }
  if (
    runs.length > 0
    && runs.length === conclusions.length
    && conclusions.every((conclusion) => conclusion === 'success')
  ) {
    return 'ci_pass';
  }
  if (
    (!checkRuns || runs.length === 0)
    && combinedStatus?.state === 'success'
  ) {
    return 'ci_pass';
  }
  return null;
}

async function readOptionalCheckData(path, token, warnings, missingPermissionMessage) {
  try {
    const response = await requestGithub(path, token);
    return await readJsonWithLimit(response, 2 * 1024 * 1024, 'GitHub check history exceeds the analysis limit.');
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 403) {
      warnings.add(missingPermissionMessage);
      return null;
    }
    if (error instanceof HttpError && error.statusCode === 404) {
      return null;
    }
    throw error;
  }
}

export async function getGithubHistoricalCommitExamples(token, owner, repository, currentSha) {
  const safeOwner = validateRepositoryPart(owner);
  const safeRepository = validateRepositoryPart(repository);
  if (typeof currentSha !== 'string' || !/^[\da-f]{7,64}$/i.test(currentSha)) {
    throw new HttpError(400, 'Commit SHA must be a hexadecimal commit identifier.');
  }

  const query = new URLSearchParams({
    per_page: String(historicalCommitCount),
    page: '1',
  });
  const historyResponse = await requestGithub(
    `/repos/${safeOwner}/${safeRepository}/commits?${query}`,
    token,
  );
  const commits = await readJson(historyResponse);
  if (!Array.isArray(commits)) {
    throw new HttpError(502, 'GitHub returned an invalid commit history.');
  }

  const candidates = commits
    .filter((commit) => (
      typeof commit.sha === 'string'
      && commit.sha.toLowerCase() !== currentSha.toLowerCase()
      && /^[\da-f]{7,64}$/i.test(commit.sha)
    ))
    .slice(0, historicalCommitCount - 1);
  const examples = new Array(candidates.length);
  const warnings = new Set();
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < candidates.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      const sha = candidates[currentIndex].sha;
      let details;
      try {
        const detailResponse = await requestGithub(
          `/repos/${safeOwner}/${safeRepository}/commits/${encodeURIComponent(sha)}`,
          token,
        );
        details = await readJsonWithLimit(
          detailResponse,
          commitAnalysisMaxBytes,
          'A historical commit exceeds the 2 MB analysis limit.',
        );
      } catch (error) {
        if (error instanceof HttpError && error.statusCode === 413) {
          warnings.add('Some historical commits exceeded the metadata limit and were skipped.');
          continue;
        }
        throw error;
      }
      if (!Array.isArray(details.files) || details.files.length === 0) continue;

      const commitPath = `/repos/${safeOwner}/${safeRepository}/commits/${encodeURIComponent(sha)}`;
      const [checkRuns, combinedStatus] = await Promise.all([
        readOptionalCheckData(
          `${commitPath}/check-runs?per_page=100`,
          token,
          warnings,
          'Grant read-only Actions permission to use workflow check history for training.',
        ),
        readOptionalCheckData(
          `${commitPath}/status`,
          token,
          warnings,
          'Grant read-only Commit statuses permission to use commit status history for training.',
        ),
      ]);
      const outcome = classifyCommitOutcome(checkRuns, combinedStatus);
      if (!outcome) continue;

      examples[currentIndex] = {
        commitSha: sha,
        outcome,
        files: details.files.slice(0, 300).map((file) => ({
          path: file.filename,
          previousPath: typeof file.previous_filename === 'string' ? file.previous_filename : null,
          status: file.status,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
        })),
      };
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(historicalCommitConcurrency, candidates.length) }, () => worker()),
  );
  const labeledExamples = examples.filter(Boolean);
  if (labeledExamples.length === 0) {
    warnings.add('No completed GitHub CI/check outcomes were available in the recent commit history.');
  }
  return {
    historicalCommits: labeledExamples,
    historyWarnings: [...warnings],
  };
}
