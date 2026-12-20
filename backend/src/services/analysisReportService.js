import mongoose from 'mongoose';
import AnalysisReport from '../models/AnalysisReport.js';
import { HttpError } from '../utils/HttpError.js';

const recentReportLimit = 20;
const storedFindingLimit = 50;
const storedPathDepthLimit = 12;

function boundedText(value, maxLength = 1000) {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function compactFinding(finding) {
  const dependencyPath = Array.isArray(finding.dependencyPath)
    ? finding.dependencyPath
    : [];
  return {
    path: boundedText(finding.path),
    depth: finding.depth,
    dependencyPath: dependencyPath
      .slice(0, storedPathDepthLimit)
      .map((path) => boundedText(path)),
    dependencyPathTruncated: dependencyPath.length > storedPathDepthLimit,
    evidence: (finding.evidence ?? []).slice(0, 3).map((item) => ({
      fromFile: boundedText(item.fromFile),
      toFile: boundedText(item.toFile),
      specifier: boundedText(item.specifier, 300),
      line: item.line,
      items: Array.isArray(item.items)
        ? item.items.slice(0, 20).map((name) => boundedText(name, 100))
        : [],
    })),
  };
}

function compactChange(change) {
  return {
    sourceFile: boundedText(change.sourceFile),
    specifier: boundedText(change.specifier, 500),
    action: boundedText(change.action, 30),
    kind: boundedText(change.kind, 50),
    targetFile: boundedText(change.targetFile),
    version: boundedText(change.version, 100),
    line: change.line,
  };
}

export function compactAnalysisReport(analysis, { includeGraph = false } = {}) {
  const dependencies = analysis.dependencies;
  const compactDependencies = {
    changes: dependencies.changes.slice(0, 100).map(compactChange),
    directAffectedFiles: dependencies.directAffectedFiles
      .slice(0, storedFindingLimit)
      .map(compactFinding),
    indirectAffectedFiles: dependencies.indirectAffectedFiles
      .slice(0, storedFindingLimit)
      .map(compactFinding),
    potentiallyAffectedFunctions: dependencies.potentiallyAffectedFunctions
      .slice(0, storedFindingLimit)
      .map((finding) => ({
        file: boundedText(finding.file),
        qualifiedName: boundedText(finding.qualifiedName, 300),
        line: finding.line,
        relatedModule: boundedText(finding.relatedModule),
        dependencyPath: (finding.dependencyPath ?? [])
          .slice(0, storedPathDepthLimit)
          .map((path) => boundedText(path)),
        evidence: {
          symbols: (finding.evidence?.symbols ?? [])
            .slice(0, 20)
            .map((name) => boundedText(name, 100)),
        },
      })),
    manifests: dependencies.manifests.map((path) => boundedText(path)),
  };
  if (includeGraph) {
    const nodes = dependencies.impactGraph.nodes.slice(0, 150).map((node) => ({
      path: boundedText(node.path),
      category: boundedText(node.category, 30),
      depth: node.depth,
    }));
    const edges = dependencies.impactGraph.edges.slice(0, 500).map((edge) => ({
      from: boundedText(edge.from),
      to: boundedText(edge.to),
      specifier: boundedText(edge.specifier, 500),
      line: edge.line,
      items: Array.isArray(edge.items)
        ? edge.items.slice(0, 20).map((name) => boundedText(name, 100))
        : [],
    }));
    compactDependencies.impactGraph = {
      nodes,
      edges,
      truncated: Boolean(dependencies.impactGraph.truncated)
        || dependencies.impactGraph.nodes.length > nodes.length
        || dependencies.impactGraph.edges.length > edges.length,
    };
  }
  return {
    commitSha: analysis.commitSha,
    commitSummary: boundedText(analysis.commitSummary, 500),
    summary: analysis.summary,
    riskPrediction: analysis.riskPrediction,
    files: analysis.files.map((file) => ({
      path: boundedText(file.path),
      status: boundedText(file.status, 30),
      language: boundedText(file.language, 30),
      additions: file.additions,
      deletions: file.deletions,
      isDependencyManifest: Boolean(file.isDependencyManifest),
      structureChanges: (file.structureChanges ?? []).slice(0, 20).map((change) => ({
        action: boundedText(change.action, 30),
        name: boundedText(change.name, 300),
        kind: boundedText(change.kind, 30),
        oldSignature: boundedText(change.oldSignature, 500),
        newSignature: boundedText(change.newSignature, 500),
        line: change.line,
      })),
      exportChanges: (file.exportChanges ?? []).slice(0, 20).map((change) => ({
        action: boundedText(change.action, 30),
        name: boundedText(change.name, 300),
        kind: boundedText(change.kind, 30),
        line: change.line,
      })),
      endpointChanges: (file.endpointChanges ?? []).slice(0, 20).map((change) => ({
        action: boundedText(change.action, 30),
        method: boundedText(change.method, 20),
        path: boundedText(change.path, 500),
        line: change.line,
      })),
    })),
    dependencies: compactDependencies,
    warnings: analysis.warnings.slice(0, 50).map((warning) => boundedText(warning, 1000)),
    analysisLimitations: analysis.analysisLimitations
      .slice(0, 30)
      .map((limitation) => boundedText(limitation, 1000)),
  };
}

function reportListItem(report) {
  return {
    id: report._id.toString(),
    repositoryFullName: report.repositoryFullName,
    commitSha: report.commitSha,
    commitSummary: report.commitSummary,
    summary: report.summary,
    riskPrediction: report.riskPrediction,
    analyzedAt: report.analyzedAt,
  };
}

export async function saveAnalysisReport(userId, owner, repository, analysis) {
  const report = compactAnalysisReport(analysis);
  const record = await AnalysisReport.findOneAndUpdate(
    {
      userId,
      repositoryFullName: `${owner}/${repository}`,
      commitSha: analysis.commitSha,
    },
    {
      $set: {
        repositoryOwner: owner,
        repositoryName: repository,
        repositoryFullName: `${owner}/${repository}`,
        commitSummary: report.commitSummary,
        summary: report.summary,
        riskPrediction: report.riskPrediction,
        report,
        analyzedAt: new Date(),
      },
      $setOnInsert: { userId, commitSha: analysis.commitSha },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).select('_id analyzedAt');

  if (!record) {
    throw new HttpError(500, 'The analysis report could not be saved.');
  }
  return { analysisId: record._id.toString(), analyzedAt: record.analyzedAt };
}

export async function listAnalysisReports(userId) {
  const reports = await AnalysisReport.find({ userId })
    .sort({ analyzedAt: -1 })
    .limit(recentReportLimit)
    .select('_id repositoryFullName commitSha commitSummary summary riskPrediction analyzedAt')
    .lean();

  return { reports: reports.map(reportListItem) };
}

export async function getAnalysisReport(userId, id) {
  if (!mongoose.isValidObjectId(id)) {
    throw new HttpError(404, 'Analysis report not found.');
  }

  const record = await AnalysisReport.findOne({ _id: id, userId }).lean();
  if (!record) {
    throw new HttpError(404, 'Analysis report not found.');
  }
  return {
    id: record._id.toString(),
    repositoryOwner: record.repositoryOwner,
    repositoryName: record.repositoryName,
    repositoryFullName: record.repositoryFullName,
    commitSha: record.commitSha,
    commitSummary: record.commitSummary,
    summary: record.summary,
    riskPrediction: record.riskPrediction,
    analyzedAt: record.analyzedAt,
    ...record.report,
  };
}
