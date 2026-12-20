import mongoose from 'mongoose';

const preCommitReportSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    repositoryId: {
      type: String,
      required: true,
      match: /^[\da-f]{64}$/i,
    },
    repositoryName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    repositoryOwner: {
      type: String,
      default: null,
      maxlength: 100,
    },
    repositoryRemoteName: {
      type: String,
      default: null,
      maxlength: 100,
    },
    branch: {
      type: String,
      required: true,
      maxlength: 255,
    },
    baseCommitSha: {
      type: String,
      required: true,
      match: /^[\da-f]{7,64}$/i,
    },
    headCommitSha: {
      type: String,
      required: true,
      match: /^[\da-f]{7,64}$/i,
    },
    snapshotId: {
      type: String,
      required: true,
      match: /^[\da-f]{64}$/i,
    },
    summary: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    riskPrediction: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    report: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    analyzedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { timestamps: true },
);

preCommitReportSchema.index({ userId: 1, analyzedAt: -1 });
preCommitReportSchema.index(
  { userId: 1, repositoryId: 1, snapshotId: 1 },
  { unique: true },
);

const PreCommitReport = mongoose.model('PreCommitReport', preCommitReportSchema);

export default PreCommitReport;
