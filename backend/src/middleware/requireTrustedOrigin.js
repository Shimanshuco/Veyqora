import { config } from '../config/env.js';

export function requireTrustedOrigin(request, response, next) {
  if (request.get('origin') !== config.frontendOrigin) {
    return response.status(403).json({ error: { message: 'Request origin is not allowed.' } });
  }

  return next();
}
