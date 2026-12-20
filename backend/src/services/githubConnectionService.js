import GitHubConnection from '../models/GitHubConnection.js';
import { HttpError } from '../utils/HttpError.js';
import { decryptGithubToken, encryptGithubToken } from '../utils/githubTokenCrypto.js';
import {
  getGithubCommitDiff,
  getGithubCommitChanges,
  getGithubHistoricalCommitExamples,
  getGithubRepositorySnapshot,
  getGithubUser,
  listGithubCommits,
  listGithubRepositories,
} from './githubApiService.js';
import { analyzeCommitChanges } from './analysisEngineService.js';
import { saveAnalysisReport } from './analysisReportService.js';

function publicConnection(connection) {
  return {
    githubLogin: connection.githubLogin,
    connectedAt: connection.createdAt,
  };
}

export function normalizeGithubToken(input) {
  if (typeof input !== 'string') return '';
  let token = input.trim();
  if (
    (token.startsWith('"') && token.endsWith('"'))
    || (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim();
  }
  return token.replace(/^(?:Authorization:\s*)?Bearer\s+/i, '').trim();
}

async function getStoredToken(userId) {
  const connection = await GitHubConnection.findOne({ userId }).select(
    '+tokenCiphertext +tokenIv +tokenAuthTag',
  );
  if (!connection) {
    throw new HttpError(404, 'Connect a GitHub account before browsing repositories.');
  }
  return decryptGithubToken(connection);
}

export async function getGithubConnection(userId) {
  const connection = await GitHubConnection.findOne({ userId }).select('githubLogin createdAt');
  return connection ? publicConnection(connection) : null;
}

export async function connectGithubAccount(userId, input) {
  const token = normalizeGithubToken(input?.token);
  if (token.length < 20 || token.length > 500) {
    throw new HttpError(400, 'Enter a valid GitHub access token.');
  }

  const profile = await getGithubUser(token);
  const encrypted = encryptGithubToken(token);
  const connection = await GitHubConnection.findOneAndUpdate(
    { userId },
    { $set: { githubLogin: profile.login, ...encrypted } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).select('githubLogin createdAt');

  return publicConnection(connection);
}

export async function disconnectGithubAccount(userId) {
  await GitHubConnection.deleteOne({ userId });
}

export async function getRepositories(userId, page) {
  return listGithubRepositories(await getStoredToken(userId), page);
}

export async function getCommits(userId, owner, repository, page) {
  return listGithubCommits(await getStoredToken(userId), owner, repository, page);
}

export async function getCommitDiff(userId, owner, repository, sha) {
  return getGithubCommitDiff(await getStoredToken(userId), owner, repository, sha);
}

export async function analyzeGithubCommit(userId, owner, repository, sha) {
  const token = await getStoredToken(userId);
  const commit = await getGithubCommitChanges(token, owner, repository, sha);
  const [snapshot, history] = await Promise.all([
    getGithubRepositorySnapshot(token, owner, repository, commit),
    getGithubHistoricalCommitExamples(token, owner, repository, commit.commitSha),
  ]);
  const analysis = await analyzeCommitChanges({
    ...commit,
    ...snapshot,
    historicalCommits: history.historicalCommits,
    repositoryWarnings: [...snapshot.repositoryWarnings, ...history.historyWarnings],
  });
  const savedReport = await saveAnalysisReport(userId, owner, repository, analysis);
  return { ...analysis, ...savedReport };
}

export async function getPreCommitHistoricalExamples(userId, owner, repository, sha) {
  let token;
  try {
    token = await getStoredToken(userId);
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return {
        historicalCommits: [],
        historyWarnings: [
          'Connect a GitHub account to use completed CI/check history for this repository.',
        ],
      };
    }
    throw error;
  }

  try {
    return await getGithubHistoricalCommitExamples(token, owner, repository, sha);
  } catch (error) {
    if (error instanceof HttpError) {
      return {
        historicalCommits: [],
        historyWarnings: [`Historical GitHub CI/check data is unavailable: ${error.message}`],
      };
    }
    throw error;
  }
}
