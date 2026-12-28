import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * Field names never worth writing to a log.
 *
 * The Authorization header was already redacted here, but the body was printed
 * whole — so every sign-in wrote the account's password in clear text, and
 * every password change wrote two. Logs get shipped, tailed over a shared
 * screen and kept far longer than anyone intends; a credential that reaches one
 * has to be treated as disclosed.
 *
 * Matched loosely rather than by exact key, because the same secret travels
 * under several names (`password`, `newPassword`, `refreshToken`, `client_secret`).
 */
const SECRET_KEY = /pass(word)?|secret|token|otp|code|credential|authorization|api[-_]?key/i;

/** A copy of the body with anything secret replaced, leaving the shape readable. */
function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? '[REDACTED]' : redact(inner, depth + 1);
  }
  return out;
}

@Injectable()
export class LoggerMiddleware implements NestMiddleware {
  private logger = new Logger('HTTP');

  use(req: Request, res: Response, next: NextFunction) {
    const { method, originalUrl, body, headers } = req;
    const startTime = Date.now();

    // Log request details
    this.logger.log(`
    ========================================
    📥 Incoming Request
    ========================================
    Method: ${method}
    URL: ${originalUrl}
    Headers: ${JSON.stringify({
      'content-type': headers['content-type'],
      'authorization': headers['authorization'] ? 'Bearer [REDACTED]' : 'None',
      'origin': headers['origin'],
      'host': headers['host'],
    }, null, 2)}
    Body: ${JSON.stringify(redact(body), null, 2)}
    ========================================
    `);

    // Log response - only intercept once
    const originalSend = res.send;
    let responseSent = false;
    res.send = function(data) {
      // Prevent double-send and double-logging
      if (responseSent) {
        return this;
      }
      responseSent = true;

      const responseTime = Date.now() - startTime;

      // Log response details
      const logger = new Logger('HTTP');
      logger.log(`
      ========================================
      📤 Outgoing Response
      ========================================
      Method: ${method}
      URL: ${originalUrl}
      Status: ${res.statusCode}
      Response Time: ${responseTime}ms
      ========================================
      `);

      // Call original send
      return originalSend.call(this, data);
    };

    next();
  }
}