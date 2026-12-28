import { BadGatewayException, BadRequestException, HttpException } from '@nestjs/common';

/**
 * Turn a failure that came from a platform (or the network on the way there) into a
 * clean HTTP answer, instead of letting it escape as a 500 that echoes socket errors.
 *
 *  - HttpExceptions the app already chose pass through untouched;
 *  - refusing to reach a private address (SSRF guard) is the caller's fault: 400;
 *  - the platform answering 400/401/403 means the credentials or input were refused: 400;
 *  - anything else (timeouts, DNS failures, 5xx) is an upstream outage: 502.
 *
 * The message never includes the upstream body: it can echo tokens back.
 */
export function mapUpstreamError(error: unknown, label = 'The platform'): HttpException {
  if (error instanceof HttpException) return error;
  const err = error as any;
  if (err?.code === 'EPRIVATEADDR' || err?.name === 'PrivateAddressError') {
    return new BadRequestException(
      typeof err?.message === 'string' && err.message.length < 300
        ? err.message
        : 'Refused to reach that address: it points at a private network.',
    );
  }
  const status = Number(err?.response?.status);
  if (status === 400 || status === 401 || status === 403) {
    return new BadRequestException(`${label} refused the request. Check the credentials and try again.`);
  }
  return new BadGatewayException(`${label} could not be reached right now. Try again in a few minutes.`);
}

/** Run a platform call and translate whatever it throws through mapUpstreamError. */
export async function withUpstream<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw mapUpstreamError(error, label);
  }
}
