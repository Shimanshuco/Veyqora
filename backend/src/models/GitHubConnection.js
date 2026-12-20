import mongoose from 'mongoose';

const githubConnectionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    githubLogin: {
      type: String,
      required: true,
      trim: true,
    },
    tokenCiphertext: {
      type: String,
      required: true,
      select: false,
    },
    tokenIv: {
      type: String,
      required: true,
      select: false,
    },
    tokenAuthTag: {
      type: String,
      required: true,
      select: false,
    },
  },
  { timestamps: true },
);

const GitHubConnection = mongoose.model('GitHubConnection', githubConnectionSchema);

export default GitHubConnection;
