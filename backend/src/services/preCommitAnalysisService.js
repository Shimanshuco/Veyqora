import { getPreCommitHistoricalExamples } from './githubConnectionService.js';
import { analyzePreCommitChanges } from './analysisEngineService.js';
import { savePreCommitReport } from './preCommitReportService.js';
import { HttpError } from '../utils/HttpError.js';

const maxChangedFiles = 300;
const maxPatchBytes = 2 * 1024 * 1024;
const maxCompressedSourcesBase64Length = Math.floor((20 * 1024 * 1024 * 4) / 3) + 8;
const maxPreviousSourceBytes = 1024 * 1024;
const maxPreviousSourcesTotalBytes = 5 * 1024 * 1024;

function isSensitivePath(filePath) {
  const filename = filePath.split('/').pop()?.toLowerCase() ?? '';
  return filename.startsWith('.env')
    || filename === '.npmrc'
    || filename === 'credentials'
    || filename === 'id_rsa'
    || filename.includes('secret')
    || ['.key', '.pem', '.p12', '.pfx'].some((suffix) => filename.endsWith(suffix));
}

function isRepositoryPath(filePath) {
  return typeof filePath === 'string'
    && filePath.length > 0
    && filePath.length <= 1000
    && !/[\u0000-\u001f]/.test(filePath)
    && !filePath.startsWith('/')
    && !filePath.startsWith('\\')
    && !/^[A-Za-z]:/.test(filePath)
    && !filePath.split(/[\\/]/).includes('..')
    && filePath.replace(/\\/g, '/') === filePath
    && !filePath.startsWith('./')
    && !filePath.endsWith('/');
}

function validateChangedFiles(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > maxChangedFiles) {
    throw new HttpError(400, 'Working-tree changes must contain between 1 and 300 files.');
  }
  let patchBytes = 0;
  const validated = files.map((file) => {
    if (
      !file
      || !isRepositoryPath(file.path)
      || (file.previousPath !== null && file.previousPath !== undefined && !isRepositoryPath(file.previousPath))
      || !['added', 'modified', 'deleted', 'renamed'].includes(file.status)
      || !Number.isInteger(file.additions)
      || file.additions < 0
      || !Number.isInteger(file.deletions)
      || file.deletions < 0
      || (file.patch !== null && typeof file.patch !== 'string')
    ) {
      throw new HttpError(400, 'A changed file entry is invalid.');
    }
    if ((isSensitivePath(file.path) || (file.previousPath && isSensitivePath(file.previousPath))) && file.patch) {
      throw new HttpError(400, 'Sensitive environment or key-file diffs must be withheld.');
    }
    patchBytes += Buffer.byteLength(file.patch ?? '');
    if (patchBytes > maxPatchBytes) {
      throw new HttpError(413, 'Working-tree patches exceed the 2 MB analysis limit.');
    }
    return {
      path: file.path,
      previousPath: file.previousPath || null,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: file.patch,
    };
  });
  return validated;
}

function validateBaseFiles(baseFiles) {
  if (!baseFiles || typeof baseFiles !== 'object' || Array.isArray(baseFiles)) {
    throw new HttpError(400, 'Previous source files must be an object.');
  }
  const entries = Object.entries(baseFiles);
  if (entries.length > maxChangedFiles) {
    throw new HttpError(400, 'Previous source files exceed the file-count limit.');
  }
  let totalBytes = 0;
  for (const [filePath, source] of entries) {
    if (!isRepositoryPath(filePath) || isSensitivePath(filePath) || typeof source !== 'string') {
      throw new HttpError(400, 'Previous source paths must be safe repository-relative source files.');
    }
    const bytes = Buffer.byteLength(source);
    if (bytes > maxPreviousSourceBytes) {
      throw new HttpError(413, 'A previous source file exceeds the 1 MB analysis limit.');
    }
    totalBytes += bytes;
    if (totalBytes > maxPreviousSourcesTotalBytes) {
      throw new HttpError(413, 'Previous source files exceed the 5 MB analysis limit.');
    }
  }
  return baseFiles;
}

function validateSnapshot(input) {
  if (
    !input
    || typeof input !== 'object'
    || !/^[\da-f]{64}$/i.test(input.repository?.id ?? '')
    || typeof input.repository.name !== 'string'
    || !input.repository.name.trim()
    || input.repository.name.length > 200
    || !/^[\da-f]{40}$/i.test(input.baseCommitSha ?? '')
    || !/^[\da-f]{40}$/i.test(input.headCommitSha ?? '')
    || !/^[\da-f]{64}$/i.test(input.snapshotId ?? '')
    || typeof input.branch !== 'string'
    || !input.branch
    || input.branch.length > 255
    || /[\u0000-\u001f]/.test(input.branch)
    || typeof input.headSourcesBase64 !== 'string'
    || input.headSourcesBase64.length === 0
    || input.headSourcesBase64.length > maxCompressedSourcesBase64Length
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.headSourcesBase64)
  ) {
    throw new HttpError(400, 'The local repository snapshot metadata is invalid.');
  }

  const remote = input.repository.remote;
  if (
    remote !== null
    && remote !== undefined
    && (
      !remote
      || typeof remote.owner !== 'string'
      || !/^[\w.-]{1,100}$/.test(remote.owner)
      || typeof remote.repository !== 'string'
      || !/^[\w.-]{1,100}$/.test(remote.repository)
    )
  ) {
    throw new HttpError(400, 'The repository GitHub remote is invalid.');
  }
  if (!Array.isArray(input.repositoryWarnings) || input.repositoryWarnings.length > 50) {
    throw new HttpError(400, 'Repository analysis warnings are invalid.');
  }
  const repositoryWarnings = input.repositoryWarnings.map((warning) => {
    if (typeof warning !== 'string') {
      throw new HttpError(400, 'Repository analysis warnings must be text.');
    }
    return warning.slice(0, 1000);
  });

  return {
    repository: {
      id: input.repository.id,
      name: input.repository.name.trim(),
      remote: remote
        ? { owner: remote.owner, repository: remote.repository }
        : null,
    },
    branch: input.branch,
    baseCommitSha: input.baseCommitSha,
    headCommitSha: input.headCommitSha,
    snapshotId: input.snapshotId,
    files: validateChangedFiles(input.files),
    headSourcesBase64: input.headSourcesBase64,
    baseFiles: validateBaseFiles(input.baseFiles ?? {}),
    repositoryWarnings,
  };
}

export async function analyzePreCommitSnapshot(userId, input) {
  const snapshot = validateSnapshot(input);
  if (snapshot.repository.remote) {
    const history = await getPreCommitHistoricalExamples(
      userId,
      snapshot.repository.remote.owner,
      snapshot.repository.remote.repository,
      snapshot.headCommitSha,
    );
    snapshot.historicalCommits = history.historicalCommits;
    snapshot.repositoryWarnings.push(...history.historyWarnings);
  } else {
    snapshot.historicalCommits = [];
    snapshot.repositoryWarnings.push(
      'No supported GitHub origin is configured; historical CI/check outcomes are unavailable.',
    );
  }

  const analysis = await analyzePreCommitChanges(snapshot);
  const saved = await savePreCommitReport(userId, snapshot, analysis);
  return {
    ...analysis,
    repository: {
      ...snapshot.repository,
      branch: snapshot.branch,
    },
    baseCommitSha: snapshot.baseCommitSha,
    headCommitSha: snapshot.headCommitSha,
    snapshotId: snapshot.snapshotId,
    reportId: saved.reportId,
    analyzedAt: saved.analyzedAt,
  };
}
