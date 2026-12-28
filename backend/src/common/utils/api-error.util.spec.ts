import { extractApiError } from './api-error.util';

const axiosError = (status: number, data: any) => ({ isAxiosError: true, message: 'Request failed', response: { status, data } });

describe('extractApiError', () => {
  it('reads Bluesky/AT Protocol errors instead of falling back to the default', () => {
    const err = extractApiError(axiosError(400, { error: 'InvalidRequest', message: 'Record/text must not be longer than 300 graphemes' }), 'bluesky');
    expect(err.message).toBe('Record/text must not be longer than 300 graphemes');
  });

  it('still reads Facebook-style errors', () => {
    expect(extractApiError(axiosError(400, { error: { message: 'Invalid token', code: 190 } })).message).toBe('Invalid token');
  });

  it('reads OAuth 2.0 error_description from Twitter/X token endpoints', () => {
    const err = extractApiError(
      axiosError(400, {
        error: 'invalid_request',
        error_description: 'Value passed for the token was invalid.',
      }),
      'twitter',
    );
    expect(err.message).toBe('Value passed for the token was invalid.');
    expect(err.code).toBe('invalid_request');
  });

  it('reads Twitter/X API v2 problem-details errors', () => {
    const err = extractApiError(
      axiosError(403, {
        title: 'Forbidden',
        detail: 'You are not allowed to create a Tweet with duplicate content.',
      }),
      'twitter',
    );
    expect(err.message).toBe('You are not allowed to create a Tweet with duplicate content.');
  });
});
