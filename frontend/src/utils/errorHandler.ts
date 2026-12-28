import { AxiosError } from 'axios';

/**
 * Custom API Error class for better error handling
 */
export class ApiError extends Error {
  statusCode: number;
  data: any;
  isApiError: boolean = true;

  /**
   * The Axios error shape, kept intact.
   *
   * Nearly 200 catch blocks across the app read `err.response.data.message`
   * — the shape Axios throws. ApiError is thrown in its place, so without this
   * every one of them fell through to its generic fallback text ("Could not
   * load the inbox") and the reason the server actually gave was never shown.
   */
  response: { status: number; data: any };

  constructor(message: string, statusCode: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.data = data;
    this.response = {
      status: statusCode,
      data: {
        ...(data && typeof data === 'object' ? data : {}),
        message,
        statusCode,
      },
    };

    // Maintains proper stack trace for where our error was thrown
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ApiError);
    }
  }
}

/**
 * HTTP Status code constants
 */
export const HTTP_STATUS = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
} as const;

/**
 * Error message constants for common scenarios
 */
export const ERROR_MESSAGES = {
  NETWORK_ERROR: 'Unable to connect to the server. Please check your internet connection.',
  UNAUTHORIZED: 'Your session has expired. Please log in again.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested resource was not found.',
  SERVER_ERROR: 'An unexpected server error occurred. Please try again later.',
  VALIDATION_ERROR: 'Please check your input and try again.',
  TIMEOUT: 'The request took too long to complete. Please try again.',
  CONFLICT: 'The resource already exists or conflicts with existing data.',
  RATE_LIMIT: 'Too many requests. Please wait a moment and try again.',
  UNKNOWN: 'An unexpected error occurred. Please try again.',
};

/**
 * Extract error message from various error types
 */
export function getErrorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }

  if (error instanceof ApiError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (error && typeof error === 'object' && 'message' in error) {
    return String(error.message);
  }

  return ERROR_MESSAGES.UNKNOWN;
}

/**
 * Handle API errors from Axios
 */
export function handleApiError(error: unknown): ApiError {
  // Handle Axios errors
  if (error instanceof AxiosError) {
    const status = error.response?.status || 0;
    const responseData = error.response?.data;

    // Extract error message from response
    let message = ERROR_MESSAGES.UNKNOWN;

    if (responseData) {
      // Check various common error response formats
      if (typeof responseData === 'string') {
        message = responseData;
      } else if (responseData.message) {
        message = responseData.message;
      } else if (responseData.error) {
        message = responseData.error;
      } else if (responseData.errors) {
        // Handle validation errors (array of errors)
        if (Array.isArray(responseData.errors)) {
          message = responseData.errors.map((e: any) => e.message || e).join(', ');
        } else {
          message = JSON.stringify(responseData.errors);
        }
      }
    }

    // Handle specific status codes
    switch (status) {
      case HTTP_STATUS.UNAUTHORIZED:
        return new ApiError(ERROR_MESSAGES.UNAUTHORIZED, status, responseData);

      case HTTP_STATUS.FORBIDDEN:
        return new ApiError(message || ERROR_MESSAGES.FORBIDDEN, status, responseData);

      case HTTP_STATUS.NOT_FOUND:
        return new ApiError(message || ERROR_MESSAGES.NOT_FOUND, status, responseData);

      case HTTP_STATUS.BAD_REQUEST:
      case HTTP_STATUS.UNPROCESSABLE_ENTITY:
        return new ApiError(message || ERROR_MESSAGES.VALIDATION_ERROR, status, responseData);

      case HTTP_STATUS.CONFLICT:
        return new ApiError(message || ERROR_MESSAGES.CONFLICT, status, responseData);

      case HTTP_STATUS.TOO_MANY_REQUESTS:
        return new ApiError(ERROR_MESSAGES.RATE_LIMIT, status, responseData);

      case HTTP_STATUS.INTERNAL_SERVER_ERROR:
      case HTTP_STATUS.BAD_GATEWAY:
      case HTTP_STATUS.SERVICE_UNAVAILABLE:
      case HTTP_STATUS.GATEWAY_TIMEOUT:
        return new ApiError(ERROR_MESSAGES.SERVER_ERROR, status, responseData);

      case 0: // Network error (no response)
        return new ApiError(ERROR_MESSAGES.NETWORK_ERROR, 0, null);

      default:
        return new ApiError(message, status, responseData);
    }
  }

  // Handle network errors
  if (error instanceof Error) {
    if (error.message.includes('Network Error') || error.message.includes('ERR_NETWORK')) {
      return new ApiError(ERROR_MESSAGES.NETWORK_ERROR, 0, null);
    }
    if (error.message.includes('timeout')) {
      return new ApiError(ERROR_MESSAGES.TIMEOUT, 0, null);
    }
    return new ApiError(error.message, 0, null);
  }

  // Handle unknown errors
  return new ApiError(ERROR_MESSAGES.UNKNOWN, 0, null);
}

/**
 * Check if error is a network error
 */
export function isNetworkError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.statusCode === 0;
  }
  if (error instanceof AxiosError) {
    return !error.response;
  }
  return false;
}

/**
 * Check if error is an authentication error
 */
export function isAuthError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.statusCode === HTTP_STATUS.UNAUTHORIZED;
  }
  if (error instanceof AxiosError) {
    return error.response?.status === HTTP_STATUS.UNAUTHORIZED;
  }
  return false;
}

/**
 * Check if error is a permission error
 */
export function isPermissionError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.statusCode === HTTP_STATUS.FORBIDDEN;
  }
  if (error instanceof AxiosError) {
    return error.response?.status === HTTP_STATUS.FORBIDDEN;
  }
  return false;
}

/**
 * Check if error is a validation error
 */
export function isValidationError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.statusCode === HTTP_STATUS.BAD_REQUEST ||
           error.statusCode === HTTP_STATUS.UNPROCESSABLE_ENTITY;
  }
  if (error instanceof AxiosError) {
    return error.response?.status === HTTP_STATUS.BAD_REQUEST ||
           error.response?.status === HTTP_STATUS.UNPROCESSABLE_ENTITY;
  }
  return false;
}

/**
 * Log error (sanitized, without sensitive data)
 */
export function logError(error: unknown, context?: string): void {
  const sanitizedError = {
    message: getErrorMessage(error),
    context,
    timestamp: new Date().toISOString(),
    // Don't include sensitive data like tokens, passwords, etc.
  };

  if (process.env.NODE_ENV === 'development') {
    console.error('[Error]', sanitizedError);
    if (error instanceof Error) {
      console.error('Stack:', error.stack);
    }
  }

  // TODO: Send to error tracking service
  // reportToErrorTracking(sanitizedError);
}

/**
 * Utility to handle errors in async functions with try-catch
 */
export async function handleAsync<T>(
  promise: Promise<T>,
  context?: string
): Promise<[ApiError | null, T | null]> {
  try {
    const data = await promise;
    return [null, data];
  } catch (error) {
    const apiError = handleApiError(error);
    if (context) {
      logError(apiError, context);
    }
    return [apiError, null];
  }
}

/**
 * Retry function with exponential backoff
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelay: number = 1000
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      // Don't retry on auth errors or validation errors
      if (isAuthError(error) || isValidationError(error)) {
        throw error;
      }

      // Calculate exponential backoff delay
      if (attempt < maxRetries - 1) {
        const delay = baseDelay * Math.pow(2, attempt);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError;
}
