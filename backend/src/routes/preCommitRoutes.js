import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  analyze,
  reportDetail,
  reportHistory,
} from '../controllers/preCommitController.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireTrustedOrigin } from '../middleware/requireTrustedOrigin.js';

const router = Router();
const preCommitLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many pre-commit analyses. Try again shortly.' } },
});

router.use(requireAuth);
router.get('/reports', reportHistory);
router.get('/reports/:reportId', reportDetail);
router.post('/analyses', requireTrustedOrigin, preCommitLimiter, analyze);

export default router;
