import mongoose from 'mongoose';

const analysisReportSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    repositoryOwner: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    repositoryName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    repositoryFullName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 201,
    },
    commitSha: {
      type: String,
      required: true,
      match: /^[\da-f]{7,64}$/i,
    },
    commitSummary: {
      type: String,
      default: '',
      maxlength: 500,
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

analysisReportSchema.index({ userId: 1, analyzedAt: -1 });
analysisReportSchema.index(
  { userId: 1, repositoryFullName: 1, commitSha: 1 },
  { unique: true },
);

const AnalysisReport = mongoose.model('AnalysisReport', analysisReportSchema);

export default AnalysisReport;
