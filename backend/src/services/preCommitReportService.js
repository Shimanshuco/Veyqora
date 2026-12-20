import mongoose from 'mongoose';
import PreCommitReport from '../models/PreCommitReport.js';
import { compactAnalysisReport } from './analysisReportService.js';
import { HttpError } from '../utils/HttpError.js';

const recentReportLimit = 20;

function reportListItem(report) {
  return {
    id: report._id.toString(),
    repositoryName: report.repositoryName,
    repositoryOwner: report.repositoryOwner,
    repositoryRemoteName: report.repositoryRemoteName,
    branch: report.branch,
    baseCommitSha: report.baseCommitSha,
    headCommitSha: report.headCommitSha,
    snapshotId: report.snapshotId,
    summary: report.summary,
    riskPrediction: report.riskPrediction,
    analyzedAt: report.analyzedAt,
  };
}

export async function savePreCommitReport(userId, snapshot, analysis) {
  const report = compactAnalysisReport(analysis, { includeGraph: true });
  const repositoryOwner = snapshot.repository.remote?.owner ?? null;
  const repositoryRemoteName = snapshot.repository.remote?.repository ?? null;
  const record = await PreCommitReport.findOneAndUpdate(
    {
      userId,
      repositoryId: snapshot.repository.id,
      snapshotId: snapshot.snapshotId,
    },
    {
      $set: {
        repositoryName: snapshot.repository.name,
        repositoryOwner,
        repositoryRemoteName,
        branch: snapshot.branch,
        baseCommitSha: snapshot.baseCommitSha,
        headCommitSha: snapshot.headCommitSha,
        summary: report.summary,
        riskPrediction: report.riskPrediction,
        report,
        analyzedAt: new Date(),
      },
      $setOnInsert: {
        userId,
        repositoryId: snapshot.repository.id,
        snapshotId: snapshot.snapshotId,
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).select('_id analyzedAt');

  if (!record) {
    throw new HttpError(500, 'The pre-commit analysis report could not be saved.');
  }
  return {
    reportId: record._id.toString(),
    analyzedAt: record.analyzedAt,
  };
}

export async function listPreCommitReports(userId) {
  const reports = await PreCommitReport.find({ userId })
    .sort({ analyzedAt: -1 })
    .limit(recentReportLimit)
    .select(
      '_id repositoryName repositoryOwner repositoryRemoteName branch baseCommitSha headCommitSha snapshotId summary riskPrediction analyzedAt',
    )
    .lean();
  return { reports: reports.map(reportListItem) };
}

export async function getPreCommitReport(userId, reportId) {
  if (!mongoose.isValidObjectId(reportId)) {
    throw new HttpError(404, 'Pre-commit report not found.');
  }
  const record = await PreCommitReport.findOne({ _id: reportId, userId }).lean();
  if (!record) {
    throw new HttpError(404, 'Pre-commit report not found.');
  }
  return {
    id: record._id.toString(),
    repositoryId: record.repositoryId,
    repositoryName: record.repositoryName,
    repositoryOwner: record.repositoryOwner,
    repositoryRemoteName: record.repositoryRemoteName,
    branch: record.branch,
    baseCommitSha: record.baseCommitSha,
    headCommitSha: record.headCommitSha,
    snapshotId: record.snapshotId,
    analyzedAt: record.analyzedAt,
    ...record.report,
  };
}
