import { config, normalizeOrigin } from '../config/env.js';

export function requireTrustedOrigin(request, response, next) {
  if (!config.frontendOrigins.includes(normalizeOrigin(request.get('origin')))) {
    return response.status(403).json({ error: { message: 'Request origin is not allowed.' } });
  }

  return next();
}
