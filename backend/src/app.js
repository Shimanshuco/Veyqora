import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import { config } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import authRoutes from './routes/authRoutes.js';
import githubRoutes from './routes/githubRoutes.js';
import healthRoutes from './routes/healthRoutes.js';
import preCommitRoutes from './routes/preCommitRoutes.js';

const app = express();

app.disable('x-powered-by');
if (config.isProduction) {
  app.set('trust proxy', 1);
}
app.use(cors({ origin: config.frontendOrigins, credentials: true }));
app.use((request, response, next) => {
  const limit = request.path.startsWith('/api/pre-commit/') ? '32mb' : '1mb';
  return express.json({ limit })(request, response, next);
});
app.use(cookieParser());
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/github', githubRoutes);
app.use('/api/pre-commit', preCommitRoutes);
app.use(notFound);
app.use(errorHandler);

export default app;
