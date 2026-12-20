import User from '../models/User.js';
import { authCookieName, verifySessionToken } from '../utils/auth.js';

export async function requireAuth(request, response, next) {
  const token = request.cookies?.[authCookieName];

  if (!token) {
    return response.status(401).json({ error: { message: 'Authentication required.' } });
  }

  try {
    const payload = verifySessionToken(token);
    const user = await User.findById(payload.sub).select('name email createdAt');

    if (!user) {
      return response.status(401).json({ error: { message: 'Authentication required.' } });
    }

    request.user = user;
    request.sessionToken = token;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return response.status(401).json({ error: { message: 'Authentication required.' } });
    }

    return next(error);
  }
}
