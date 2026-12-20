import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  analysisHistory,
  analysisReport,
  commitDiff,
  commitAnalysis,
  commits,
  connect,
  connectionStatus,
  disconnect,
  repositories,
} from '../controllers/githubController.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireTrustedOrigin } from '../middleware/requireTrustedOrigin.js';

const router = Router();
const githubLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many GitHub requests. Try again shortly.' } },
});
const connectionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many connection attempts. Try again later.' } },
});

router.use(requireAuth, githubLimiter);
router.get('/connection', connectionStatus);
router.post('/connection', requireTrustedOrigin, connectionLimiter, connect);
router.delete('/connection', requireTrustedOrigin, disconnect);
router.get('/repositories', repositories);
router.get('/analyses', analysisHistory);
router.get('/analyses/:analysisId', analysisReport);
router.get('/repositories/:owner/:repository/commits', commits);
router.get('/repositories/:owner/:repository/commits/:sha/diff', commitDiff);
router.post(
  '/repositories/:owner/:repository/commits/:sha/analysis',
  requireTrustedOrigin,
  commitAnalysis,
);

export default router;
