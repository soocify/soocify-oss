import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { Request, Response } from 'express';
import { getClientIp } from '@/common/utils/request-info.util';
import { UserActivityService } from './user-activity.service';

/**
 * Records what each account does, for that account to read back.
 *
 * An interceptor rather than a call per handler, for the same reason the audit
 * trail is one: the endpoint somebody adds next is the one that would be
 * missed, and it is usually the interesting one.
 *
 * Only mutations, and only after the handler has succeeded — an action that was
 * refused must not appear in somebody's history as though it happened.
 */
@Injectable()
export class UserActivityInterceptor implements NestInterceptor {
  /** Never written down, whatever the endpoint happens to call them. */
  private static readonly REDACTED = [
    'password',
    'newPassword',
    'currentPassword',
    'token',
    'accessToken',
    'refreshToken',
    'secret',
    'clientSecret',
    'appPassword',
    'apiKey',
    'twoFactorCode',
    'code',
  ];

  private static readonly MUTATIONS = ['POST', 'PUT', 'PATCH', 'DELETE'];

  constructor(private readonly activity: UserActivityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest<Request & { user?: any }>();
    const method = request.method?.toUpperCase();

    if (!UserActivityInterceptor.MUTATIONS.includes(method)) {
      return next.handle();
    }

    return next.handle().pipe(
      tap((body) => {
        // The global prefix is on every route and says nothing, so it goes.
        const path = (request.route?.path || request.path || '')
          .replace(/^\/+/, '')
          .replace(/^api\/v\d+\//, '');

        // Signing in is public, so there is no user on the request — and "signed
        // in" is the single row people most want to see. Take the id from the
        // response instead.
        const userId = request.user?.id ?? this.userIdFromAuthResponse(path, body);
        if (!userId) return;

        const params = (request.params || {}) as Record<string, string>;
        const response = context.switchToHttp().getResponse<Response>();

        void this.activity.record({
          userId,
          organizationId: request.user?.organizationId ?? this.organizationIdFromAuthResponse(body),
          method,
          path: path.slice(0, 200),
          entityType: path.split('/')[0] || null,
          entityId: params.id || params.organizationId || params.userId || null,
          statusCode: response?.statusCode ?? null,
          ipAddress: getClientIp(request),
          userAgent: (request.headers['user-agent'] as string) || null,
          details: this.summarise(request.body),
        });
      }),
    );
  }

  /**
   * The account a successful sign-in belongs to. Both response shapes are
   * checked because a global transform interceptor may have wrapped the payload
   * by the time this runs.
   */
  private userIdFromAuthResponse(path: string, body: any): string | null {
    const isAuthEntry =
      path.startsWith('auth/login') ||
      path.startsWith('auth/register') ||
      path.startsWith('auth/switch-organization');

    if (!isAuthEntry || !body) return null;
    return body?.user?.id ?? body?.data?.user?.id ?? null;
  }

  /** The workspace a sign-in or switch landed in, read from the response like the user id. */
  private organizationIdFromAuthResponse(body: any): string | null {
    const user = body?.user ?? body?.data?.user;
    return user?.organizationId ?? user?.organization?.id ?? null;
  }

  /** What was sent, minus anything that would make this table worth stealing. */
  private summarise(body: unknown): Record<string, any> | null {
    if (!body || typeof body !== 'object') return null;

    const summary: Record<string, any> = {};

    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (UserActivityInterceptor.REDACTED.some((s) => key.toLowerCase().includes(s.toLowerCase()))) {
        summary[key] = '[redacted]';
        continue;
      }

      if (typeof value === 'string') {
        summary[key] = value.length > 200 ? `${value.slice(0, 200)}…` : value;
      } else if (Array.isArray(value)) {
        summary[key] = `${value.length} item(s)`;
      } else if (value && typeof value === 'object') {
        summary[key] = '{…}';
      } else {
        summary[key] = value;
      }
    }

    return Object.keys(summary).length ? summary : null;
  }
}
