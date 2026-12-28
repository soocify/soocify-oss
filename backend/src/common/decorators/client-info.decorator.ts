import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface ClientInfo {
  userAgent: string | null;
  platform: string | null;
  language: string | null;
  timezone: string | null;
  ip: string | null;
}

export const ClientInfo = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): ClientInfo => {
    const request = ctx.switchToHttp().getRequest();

    // Get IP address from various headers (handles proxies)
    const ip =
      request.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
      request.headers['x-real-ip'] ||
      request.connection?.remoteAddress ||
      request.socket?.remoteAddress ||
      request.ip ||
      null;

    return {
      userAgent: request.headers['x-client-user-agent'] || request.headers['user-agent'] || null,
      platform: request.headers['x-client-platform'] || null,
      language: request.headers['x-client-language'] || request.headers['accept-language']?.split(',')[0] || null,
      timezone: request.headers['x-client-timezone'] || null,
      ip,
    };
  },
);
