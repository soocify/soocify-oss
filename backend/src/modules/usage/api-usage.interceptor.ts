import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { ApiUsageMeter } from './api-usage-meter.service';
import { requestContext } from './request-context';

/** Routes not worth counting: health checks and the like. */
const SKIP = /\/(health|metrics)(\/|$)/;

/**
 * Counts every request made for an organization, by a signed-in user ('app')
 * or with an API key ('api_key'). Runs after the guards, so it sees who called.
 * Requests with no organization (sign-in, public pages, platform admins with
 * none) are not counted.
 */
@Injectable()
export class ApiUsageInterceptor implements NestInterceptor {
  constructor(private readonly meter: ApiUsageMeter) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const organizationId: string | undefined = user?.organizationId;
    // Lets anything this request does (calls to X, for one) know whose it is.
    if (organizationId) requestContext.enter(organizationId);
    // The route pattern (/api/v1/posts/:id), not the URL, so ids don't split buckets.
    const route: string | undefined = request.route?.path;
    if (!organizationId || !route || SKIP.test(route)) return next.handle();

    const startedAt = Date.now();
    const record = (failed: boolean) =>
      this.meter.record({
        organizationId,
        source: user?.isApiKey ? 'api_key' : 'app',
        apiKeyId: user?.isApiKey ? user.apiKeyId ?? null : null,
        method: request.method ?? 'GET',
        route,
        failed,
        durationMs: Date.now() - startedAt,
      });

    return next.handle().pipe(
      tap({
        next: () => undefined,
        complete: () => record(false),
        error: () => record(true),
      }),
    );
  }
}
