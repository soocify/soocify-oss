import { redactSecrets } from '../utils/redact-secrets';
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable()
export class SanitizeResponseInterceptor implements NestInterceptor {
  // List of sensitive fields that should always be removed
  private readonly sensitiveFields = [
    'password',
    'passwordHash',
    'appPassword',
    'dpopPrivateJwk',
    'stripeCustomerId',
    'stripeSecretKey',
    'apiSecret',
    'privateKey',
    'clientSecret',
    'twoFactorSecret',
    'twoFactorRecoveryCodes',
  ];

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      // Credentials first (including platform tokens on connected accounts),
      // then the shape clean-up below.
      map((data) => this.sanitize(redactSecrets(data))),
    );
  }

  private sanitize(data: any): any {
    // Handle null/undefined
    if (data === null || data === undefined) {
      return data;
    }

    // Handle arrays
    if (Array.isArray(data)) {
      return data.map(item => this.sanitize(item));
    }

    // Handle Date objects - convert to ISO string
    // Check multiple ways since instanceof can fail across realms
    if (
      data instanceof Date ||
      (data && data.constructor && data.constructor.name === 'Date') ||
      (data && typeof data.getTime === 'function') ||
      Object.prototype.toString.call(data) === '[object Date]'
    ) {
      try {
        const date = data instanceof Date ? data : new Date(data);
        if (!isNaN(date.getTime())) {
          return date.toISOString();
        }
      } catch {
        // Not a valid date, continue to object handling
      }
    }

    // Handle date strings (ISO format)
    if (typeof data === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(data)) {
      return data;
    }

    // Handle objects (including nested pagination responses)
    if (typeof data === 'object') {
      const keys = Object.keys(data);

      // If object has no own enumerable keys but is not null,
      // it might be a corrupted Date - try to convert it
      if (keys.length === 0 && data.constructor !== Object) {
        try {
          const dateStr = data.toString();
          if (dateStr !== '[object Object]') {
            const date = new Date(dateStr);
            if (!isNaN(date.getTime())) {
              return date.toISOString();
            }
          }
        } catch {
          // Not recoverable, return empty object
        }
        return {};
      }

      const sanitized: any = {};

      for (const key of keys) {
        // Remove sensitive fields
        if (this.sensitiveFields.includes(key)) {
          continue;
        }

        // Recursively sanitize nested objects/arrays
        sanitized[key] = this.sanitize(data[key]);
      }

      return sanitized;
    }

    // Return primitive values as-is
    return data;
  }
}
