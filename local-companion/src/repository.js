import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const execFileAsync = promisify(execFile);
const MAX_CHANGED_FILES = 300;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_TOTAL_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_SOURCE_FILES = 5000;
const MAX_COMPRESSED_SOURCE_BYTES = 20 * 1024 * 1024;
const SOURCE_EXTENSIONS = new Set(['.cjs', '.java', '.js', '.jsx', '.mjs', '.py', '.ts', '.tsx']);
const DISPLAY_EXTENSIONS = new Set([
  ...SOURCE_EXTENSIONS,
  '.css',
  '.html',
  '.json',
  '.md',
  '.properties',
  '.scss',
  '.sql',
  '.toml',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
]);
const MANIFEST_NAMES = new Set([
  'build.gradle',
  'build.gradle.kts',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pipfile',
  'pom.xml',
  'pyproject.toml',
  'requirements.txt',
  'yarn.lock',
]);
const EXCLUDED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.venv',
  '__pycache__',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'target',
  'vendor',
  'venv',
]);

export class CompanionError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'CompanionError';
    this.statusCode = statusCode;
  }
}

async function runGit(repositoryRoot, args, maxBuffer = 1024 * 1024) {
  try {
    const result = await execFileAsync('git', args, {
      cwd: repositoryRoot,
      encoding: 'buffer',
      maxBuffer,
      timeout: 30000,
      windowsHide: true,
    });
    return result.stdout;
  } catch (error) {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new CompanionError(413, 'The working-tree diff exceeds the 2 MB analysis limit.');
    }
    throw new CompanionError(400, 'Could not inspect the selected Git repository.');
  }
}

function decodeText(buffer) {
  return buffer.toString('utf8').replace(/\r?\n$/, '');
}

function isSafeRepositoryPath(filePath) {
  if (
    typeof filePath !== 'string'
    || !filePath
    || filePath.length > 1000
    || /[\u0000-\u001f]/.test(filePath)
    || filePath.startsWith('/')
    || /^[A-Za-z]:/.test(filePath)
  ) {
    return false;
  }
  const slashedPath = filePath.replace(/\\/g, '/');
  const normalized = path.posix.normalize(slashedPath);
  return normalized === slashedPath
    && normalized !== '..'
    && !normalized.startsWith('../')
    && normalized !== '.'
    && !normalized.startsWith('/');
}

function isSensitivePath(filePath) {
  const filename = path.posix.basename(filePath).toLowerCase();
  return filename.startsWith('.env')
    || filename === '.npmrc'
    || filename === 'credentials'
    || filename === 'id_rsa'
    || filename.includes('secret')
    || ['.key', '.pem', '.p12', '.pfx'].some((suffix) => filename.endsWith(suffix));
}

function isDisplayablePath(filePath) {
  if (!isSafeRepositoryPath(filePath) || isSensitivePath(filePath)) return false;
  const filename = path.posix.basename(filePath).toLowerCase();
  return DISPLAY_EXTENSIONS.has(path.posix.extname(filename))
    || MANIFEST_NAMES.has(filename)
    || ['tsconfig.json', 'jsconfig.json'].includes(filename);
}

function isSourcePath(filePath) {
  if (!isSafeRepositoryPath(filePath) || isSensitivePath(filePath)) return false;
  const filename = path.posix.basename(filePath).toLowerCase();
  if (filename.endsWith('.min.js')) return false;
  return SOURCE_EXTENSIONS.has(path.posix.extname(filename))
    || ['tsconfig.json', 'jsconfig.json'].includes(filename);
}

function parseNameStatus(output) {
  const values = output.toString('utf8').split('\0');
  const files = [];
  let index = 0;
  while (index < values.length - 1) {
    const statusCode = values[index++];
    if (!statusCode) continue;
    if (statusCode.startsWith('R') || statusCode.startsWith('C')) {
      const previousPath = values[index++];
      const filePath = values[index++];
      if (!isSafeRepositoryPath(previousPath) || !isSafeRepositoryPath(filePath)) {
        throw new CompanionError(400, 'Git reported a path outside the selected repository.');
      }
      files.push({ path: filePath, previousPath, status: 'renamed', untracked: false });
      continue;
    }

    const filePath = values[index++];
    if (!isSafeRepositoryPath(filePath)) {
      throw new CompanionError(400, 'Git reported a path outside the selected repository.');
    }
    const status = statusCode[0] === 'A'
      ? 'added'
      : statusCode[0] === 'D'
        ? 'deleted'
        : 'modified';
    files.push({ path: filePath, previousPath: null, status, untracked: false });
  }
  return files;
}

function parseUntracked(output) {
  const values = output.toString('utf8').split('\0');
  const files = [];
  let index = 0;
  while (index < values.length - 1) {
    const record = values[index++];
    if (!record) continue;
    const statusCode = record.slice(0, 2);
    const filePath = record.slice(3);
    if (statusCode === '??') {
      if (!isSafeRepositoryPath(filePath)) {
        throw new CompanionError(400, 'Git reported a path outside the selected repository.');
      }
      files.push({ path: filePath, previousPath: null, status: 'added', untracked: true });
    } else if (statusCode.includes('R') || statusCode.includes('C')) {
      index += 1;
    }
  }
  return files;
}

function splitDiffSections(diff) {
  if (!diff) return [];
  return diff.split(/(?=^diff --git )/m).filter((section) => section.startsWith('diff --git '));
}

function countPatchLines(patch) {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

function lineCount(source) {
  if (!source) return 0;
  const lines = source.split(/\r?\n/);
  return source.endsWith('\n') || source.endsWith('\r') ? lines.length - 1 : lines.length;
}

function addedFilePatch(filePath, source) {
  const lines = source
    ? source.replace(/\r\n/g, '\n').split('\n')
    : [];
  if (source.endsWith('\n') || source.endsWith('\r')) lines.pop();
  return [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');
}

function exactRenamePatch(previousPath, filePath) {
  return [
    `diff --git a/${previousPath} b/${filePath}`,
    'similarity index 100%',
    `rename from ${previousPath}`,
    `rename to ${filePath}`,
    '',
  ].join('\n');
}

function parseRemote(remoteUrl) {
  const value = remoteUrl.trim();
  const sshMatch = value.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i);
  let owner;
  let repository;
  if (sshMatch) {
    [, owner, repository] = sshMatch;
  } else {
    try {
      const url = new URL(value);
      if (url.hostname.toLowerCase() !== 'github.com') return null;
      const parts = url.pathname.split('/').filter(Boolean);
      [owner, repository] = parts;
    } catch {
      return null;
    }
  }
  repository = repository?.replace(/\.git$/i, '');
  if (!/^[\w.-]{1,100}$/.test(owner ?? '') || !/^[\w.-]{1,100}$/.test(repository ?? '')) {
    return null;
  }
  return { owner, repository };
}

export async function resolveRepository(selectedPath) {
  let resolvedSelection;
  try {
    resolvedSelection = await fs.realpath(path.resolve(selectedPath));
  } catch {
    throw new CompanionError(400, 'The selected repository directory does not exist.');
  }
  const rootOutput = await runGit(resolvedSelection, ['rev-parse', '--show-toplevel']);
  let root;
  try {
    root = await fs.realpath(decodeText(rootOutput));
  } catch {
    throw new CompanionError(400, 'Could not resolve the selected Git working directory.');
  }
  const headCommitSha = decodeText(await runGit(root, ['rev-parse', '--verify', 'HEAD']));
  if (!/^[\da-f]{40}$/i.test(headCommitSha)) {
    throw new CompanionError(400, 'The selected repository does not have a base commit yet.');
  }

  let remote = null;
  try {
    remote = parseRemote(decodeText(await runGit(root, ['remote', 'get-url', 'origin'])));
  } catch {
    remote = null;
  }

  return {
    root,
    name: path.basename(root),
    id: createHash('sha256').update(root.toLowerCase()).digest('hex'),
    remote,
  };
}

async function resolveBaseCommit(repositoryRoot, requestedBase) {
  if (requestedBase === undefined || requestedBase === '') {
    return decodeText(await runGit(repositoryRoot, ['rev-parse', '--verify', 'HEAD']));
  }
  if (typeof requestedBase !== 'string' || !/^[\da-f]{7,64}$/i.test(requestedBase)) {
    throw new CompanionError(400, 'Base commit must be a hexadecimal commit identifier.');
  }
  const resolved = decodeText(await runGit(
    repositoryRoot,
    ['rev-parse', '--verify', `${requestedBase}^{commit}`],
  ));
  if (!/^[\da-f]{40}$/i.test(resolved)) {
    throw new CompanionError(400, 'The selected base commit was not found in this repository.');
  }
  return resolved;
}

async function currentHead(repositoryRoot) {
  return decodeText(await runGit(repositoryRoot, ['rev-parse', '--verify', 'HEAD']));
}

async function currentBranch(repositoryRoot) {
  try {
    const branch = decodeText(await runGit(repositoryRoot, ['branch', '--show-current']));
    return branch || 'Detached HEAD';
  } catch {
    return 'Detached HEAD';
  }
}

async function changedFiles(repositoryRoot, baseCommitSha) {
  const tracked = parseNameStatus(await runGit(
    repositoryRoot,
    ['diff', '--find-renames=50%', '--name-status', '-z', baseCommitSha, '--'],
  ));
  const untracked = parseUntracked(await runGit(
    repositoryRoot,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all'],
  ));
  const deletedFiles = tracked.filter((file) => file.status === 'deleted' && isDisplayablePath(file.path));
  const untrackedFiles = untracked.filter((file) => isDisplayablePath(file.path));
  for (const addedFile of untrackedFiles) {
    const newSource = await readFileForPatch(repositoryRoot, addedFile.path);
    if (newSource === null) continue;
    const newHash = createHash('sha256').update(newSource).digest('hex');
    let renamedFrom;
    for (const deletedFile of deletedFiles) {
      if (isSensitivePath(deletedFile.path)) continue;
      try {
        const oldSource = await runGit(
          repositoryRoot,
          ['show', `${baseCommitSha}:${deletedFile.path}`],
          MAX_SOURCE_BYTES + 1,
        );
        if (
          oldSource.length <= MAX_SOURCE_BYTES
          && createHash('sha256').update(oldSource).digest('hex') === newHash
        ) {
          renamedFrom = deletedFile;
          break;
        }
      } catch {
        continue;
      }
    }
    if (renamedFrom) {
      tracked.splice(tracked.indexOf(renamedFrom), 1);
      untracked.splice(untracked.indexOf(addedFile), 1);
      tracked.push({
        path: addedFile.path,
        previousPath: renamedFrom.path,
        status: 'renamed',
        untracked: true,
        exactUntrackedRename: true,
      });
      deletedFiles.splice(deletedFiles.indexOf(renamedFrom), 1);
    }
  }
  const byPath = new Map(tracked.map((file) => [file.path, file]));
  for (const file of untracked) {
    if (!byPath.has(file.path)) byPath.set(file.path, file);
  }
  const files = [...byPath.values()].sort((first, second) => first.path.localeCompare(second.path));
  if (files.length > MAX_CHANGED_FILES) {
    throw new CompanionError(413, 'This working tree has more than 300 changed files.');
  }
  return files;
}

async function getWorkingDiff(repositoryRoot, baseCommitSha, files) {
  const tracked = files.filter((file) => !file.untracked && isDisplayablePath(file.path));
  const paths = [...new Set(tracked.flatMap((file) => (
    file.previousPath ? [file.previousPath, file.path] : [file.path]
  )))];
  if (paths.length === 0) return new Map();

  const raw = await runGit(
    repositoryRoot,
    [
      '--literal-pathspecs',
      'diff',
      '--no-ext-diff',
      '--no-color',
      '--find-renames=50%',
      '--unified=3',
      baseCommitSha,
      '--',
      ...paths,
    ],
    MAX_DIFF_BYTES + 1,
  );
  if (raw.length > MAX_DIFF_BYTES) {
    throw new CompanionError(413, 'The working-tree diff exceeds the 2 MB analysis limit.');
  }
  const sections = splitDiffSections(raw.toString('utf8'));
  if (sections.length !== tracked.length) {
    throw new CompanionError(500, 'Could not map Git diff sections to the changed files.');
  }
  return new Map(tracked.map((file, index) => [file.path, sections[index]]));
}

async function readFileForPatch(repositoryRoot, filePath) {
  const absolutePath = path.join(repositoryRoot, ...filePath.split('/'));
  let stat;
  try {
    stat = await fs.lstat(absolutePath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SOURCE_BYTES) return null;
  return fs.readFile(absolutePath, 'utf8');
}

async function hashChangedFiles(repositoryRoot, files) {
  const existingPaths = [];
  for (const file of files) {
    if (file.status === 'deleted') continue;
    try {
      const stat = await fs.lstat(path.join(repositoryRoot, ...file.path.split('/')));
      if (stat.isFile() && !stat.isSymbolicLink()) existingPaths.push(file.path);
    } catch {
      continue;
    }
  }
  const hashes = new Map();
  for (let index = 0; index < existingPaths.length; index += 25) {
    const batch = existingPaths.slice(index, index + 25);
    try {
      const output = decodeText(await runGit(
        repositoryRoot,
        ['hash-object', '--no-filters', '--', ...batch],
      ));
      const values = output.split(/\r?\n/).filter(Boolean);
      batch.forEach((filePath, valueIndex) => {
        if (/^[\da-f]{40}$/i.test(values[valueIndex] ?? '')) {
          hashes.set(filePath, values[valueIndex]);
        }
      });
    } catch {
      continue;
    }
  }
  return hashes;
}

function createFileRecords(files, patches) {
  const warnings = new Set();
  const records = files.map((file) => {
    const redacted = isSensitivePath(file.path)
      || (file.previousPath && isSensitivePath(file.previousPath));
    const patch = redacted ? null : patches.get(file.path) ?? null;
    if (file.untracked && !redacted && isDisplayablePath(file.path) && !patch) {
      warnings.add(`Diff for ${file.path} is unavailable.`);
    }
    if (redacted) {
      warnings.add(`Content for sensitive file ${file.path} was withheld from analysis.`);
    }
    if (!patch) return { file, redacted, patch: null, additions: 0, deletions: 0 };
    const counts = countPatchLines(patch);
    return { file, redacted, patch, ...counts };
  });
  return { records, warnings };
}

async function assembleSnapshot(repository, requestedBase) {
  const { root } = repository;
  const [baseCommitSha, headCommitSha, branch] = await Promise.all([
    resolveBaseCommit(root, requestedBase),
    currentHead(root),
    currentBranch(root),
  ]);
  const changes = await changedFiles(root, baseCommitSha);
  const patches = await getWorkingDiff(root, baseCommitSha, changes);

  for (const file of changes) {
    if (!file.untracked || !isDisplayablePath(file.path) || isSensitivePath(file.path)) continue;
    if (file.exactUntrackedRename) {
      patches.set(file.path, exactRenamePatch(file.previousPath, file.path));
      continue;
    }
    const source = await readFileForPatch(root, file.path);
    if (source === null) {
      patches.set(file.path, null);
      continue;
    }
    const patch = addedFilePatch(file.path, source);
    if (Buffer.byteLength(patch) > MAX_DIFF_BYTES) {
      throw new CompanionError(413, 'The working-tree diff exceeds the 2 MB analysis limit.');
    }
    patches.set(file.path, patch);
  }

  const hashes = await hashChangedFiles(root, changes);
  const { records, warnings } = createFileRecords(changes, patches);
  const totalPatchBytes = records.reduce(
    (total, record) => total + Buffer.byteLength(record.patch ?? ''),
    0,
  );
  if (totalPatchBytes > MAX_DIFF_BYTES) {
    throw new CompanionError(413, 'The working-tree diff exceeds the 2 MB analysis limit.');
  }

  const files = records.map(({ file, redacted, patch, additions, deletions }) => ({
    path: file.path,
    previousPath: file.previousPath,
    status: file.status,
    additions,
    deletions,
    patch,
    redacted,
  }));
  const snapshotId = createHash('sha256')
    .update(JSON.stringify({
      repositoryId: repository.id,
      baseCommitSha,
      headCommitSha,
      branch,
      files: records.map(({ file, patch, additions, deletions }) => ({
        path: file.path,
        previousPath: file.previousPath,
        status: file.status,
        additions,
        deletions,
        patch,
        blob: hashes.get(file.path) ?? null,
      })),
    }))
    .digest('hex');
  const summary = {
    changedFileCount: files.length,
    modifiedFileCount: files.filter((file) => file.status === 'modified').length,
    addedFileCount: files.filter((file) => file.status === 'added').length,
    deletedFileCount: files.filter((file) => file.status === 'deleted').length,
    renamedFileCount: files.filter((file) => file.status === 'renamed').length,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  };
  return {
    repository: {
      id: repository.id,
      name: repository.name,
      remote: repository.remote,
    },
    branch,
    baseCommitSha,
    headCommitSha,
    snapshotId,
    files,
    summary,
    warnings: [...warnings],
  };
}

async function collectSourceMap(repositoryRoot) {
  const sources = {};
  const warnings = [];
  let totalBytes = 0;
  let fileCount = 0;
  let stopped = false;

  async function visit(directory, relativeDirectory = '') {
    if (stopped) return;
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      warnings.push(`Could not read source directory ${relativeDirectory || '.'}.`);
      return;
    }
    for (const entry of entries) {
      if (stopped) return;
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if (!isSafeRepositoryPath(relativePath)) continue;
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
          await visit(path.join(directory, entry.name), relativePath);
        }
        continue;
      }
      if (!entry.isFile() || !isSourcePath(relativePath)) continue;
      fileCount += 1;
      if (fileCount > MAX_SOURCE_FILES) {
        warnings.push('Repository source scan stopped at the 5,000-file safety limit.');
        stopped = true;
        return;
      }
      const absolutePath = path.join(directory, entry.name);
      let stat;
      try {
        stat = await fs.lstat(absolutePath);
      } catch {
        warnings.push(`Could not inspect ${relativePath}; it was skipped.`);
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.size > MAX_SOURCE_BYTES) {
        warnings.push(`Skipped ${relativePath}: source exceeds the 1 MB per-file limit.`);
        continue;
      }
      if (totalBytes + stat.size > MAX_TOTAL_SOURCE_BYTES) {
        warnings.push('Repository source scan stopped at the 50 MB content safety limit.');
        stopped = true;
        return;
      }
      try {
        const content = await fs.readFile(absolutePath, 'utf8');
        const contentBytes = Buffer.byteLength(content);
        if (contentBytes > MAX_SOURCE_BYTES) {
          warnings.push(`Skipped ${relativePath}: source exceeds the 1 MB per-file limit.`);
          continue;
        }
        sources[relativePath] = content;
        totalBytes += contentBytes;
      } catch {
        warnings.push(`Could not read ${relativePath}; it was skipped.`);
      }
    }
  }

  await visit(repositoryRoot);
  return { sources, warnings };
}

async function readBaseSources(repositoryRoot, baseCommitSha, files) {
  const baseFiles = {};
  const warnings = [];
  let totalBytes = 0;
  for (const file of files) {
    if (
      file.status === 'added'
      || !isSourcePath(file.previousPath || file.path)
    ) {
      continue;
    }
    const oldPath = file.previousPath || file.path;
    try {
      const output = await runGit(
        repositoryRoot,
        ['show', `${baseCommitSha}:${oldPath}`],
        MAX_SOURCE_BYTES + 1,
      );
      if (output.length > MAX_SOURCE_BYTES) {
        warnings.push(`Previous source ${oldPath} exceeds the 1 MB limit and was omitted.`);
        continue;
      }
      if (totalBytes + output.length > 5 * 1024 * 1024) {
        warnings.push('Previous source files exceeded the 5 MB limit; further comparisons were skipped.');
        break;
      }
      baseFiles[oldPath] = output.toString('utf8');
      totalBytes += output.length;
    } catch {
      warnings.push(`Previous source ${oldPath} was unavailable for comparison.`);
    }
  }
  return { baseFiles, warnings };
}

export async function getSnapshot(repository, requestedBase) {
  const baseCommitSha = await resolveBaseCommit(repository.root, requestedBase);
  const snapshot = await assembleSnapshot(repository, baseCommitSha);
  return snapshot;
}

export async function getAnalysisContext(repository, expectedSnapshotId, requestedBase) {
  const initialSnapshot = await getSnapshot(repository, requestedBase);
  if (initialSnapshot.snapshotId !== expectedSnapshotId) {
    throw new CompanionError(409, 'The working tree changed. Refresh the detected changes before analyzing.');
  }

  const [{ sources, warnings: sourceWarnings }, { baseFiles, warnings: baseWarnings }] = await Promise.all([
    collectSourceMap(repository.root),
    readBaseSources(repository.root, initialSnapshot.baseCommitSha, initialSnapshot.files),
  ]);
  const finalSnapshot = await getSnapshot(repository, initialSnapshot.baseCommitSha);
  if (finalSnapshot.snapshotId !== initialSnapshot.snapshotId) {
    throw new CompanionError(409, 'The working tree changed during analysis preparation. Refresh and retry.');
  }

  const compressedSourceMap = gzipSync(Buffer.from(JSON.stringify(sources)), { level: 6 });
  if (compressedSourceMap.length > MAX_COMPRESSED_SOURCE_BYTES) {
    throw new CompanionError(413, 'Supported source context exceeds the 20 MB transfer limit.');
  }
  return {
    ...finalSnapshot,
    headSourcesBase64: compressedSourceMap.toString('base64'),
    baseFiles,
    repositoryWarnings: [
      ...new Set([
        ...finalSnapshot.warnings,
        ...sourceWarnings,
        ...baseWarnings,
      ]),
    ],
  };
}
