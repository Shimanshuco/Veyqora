import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { currentUser, login, logout, register } from '../controllers/authController.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireTrustedOrigin } from '../middleware/requireTrustedOrigin.js';

const router = Router();
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { message: 'Too many authentication attempts. Try again later.' } },
});

router.post('/register', requireTrustedOrigin, loginLimiter, register);
router.post('/login', requireTrustedOrigin, loginLimiter, login);
router.post('/logout', requireTrustedOrigin, logout);
router.get('/me', requireAuth, currentUser);

export default router;
