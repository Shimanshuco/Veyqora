import { analyzePreCommitSnapshot } from '../services/preCommitAnalysisService.js';
import {
  getPreCommitReport,
  listPreCommitReports,
} from '../services/preCommitReportService.js';

export async function analyze(request, response) {
  response.status(201).json(
    await analyzePreCommitSnapshot(request.user.id, request.body),
  );
}

export async function reportHistory(request, response) {
  response.status(200).json(await listPreCommitReports(request.user.id));
}

export async function reportDetail(request, response) {
  response.status(200).json(
    await getPreCommitReport(request.user.id, request.params.reportId),
  );
}
