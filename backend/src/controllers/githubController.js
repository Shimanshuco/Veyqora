import {
  connectGithubAccount,
  analyzeGithubCommit,
  disconnectGithubAccount,
  getCommitDiff,
  getCommits,
  getGithubConnection,
  getRepositories,
} from '../services/githubConnectionService.js';
import {
  getAnalysisReport,
  listAnalysisReports,
} from '../services/analysisReportService.js';

export async function connectionStatus(request, response) {
  response.status(200).json({
    connection: await getGithubConnection(request.user.id),
  });
}

export async function connect(request, response) {
  response.status(200).json({
    connection: await connectGithubAccount(request.user.id, request.body),
  });
}

export async function disconnect(request, response) {
  await disconnectGithubAccount(request.user.id);
  response.status(204).end();
}

export async function repositories(request, response) {
  response.status(200).json({
    ...(await getRepositories(request.user.id, request.query.page)),
  });
}

export async function commits(request, response) {
  response.status(200).json({
    ...(await getCommits(
      request.user.id,
      request.params.owner,
      request.params.repository,
      request.query.page,
    )),
  });
}

export async function commitDiff(request, response) {
  response.status(200).json({
    ...(await getCommitDiff(
      request.user.id,
      request.params.owner,
      request.params.repository,
      request.params.sha,
    )),
  });
}

export async function commitAnalysis(request, response) {
  response.status(200).json({
    ...(await analyzeGithubCommit(
      request.user.id,
      request.params.owner,
      request.params.repository,
      request.params.sha,
    )),
  });
}

export async function analysisHistory(request, response) {
  response.status(200).json(await listAnalysisReports(request.user.id));
}

export async function analysisReport(request, response) {
  response.status(200).json(
    await getAnalysisReport(request.user.id, request.params.analysisId),
  );
}
