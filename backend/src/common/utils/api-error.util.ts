import { HttpException, HttpStatus } from '@nestjs/common';
import { AxiosError } from 'axios';

/**
 * Standardized error structure
 */
export interface ApiError {
  message: string;
  code?: string;
  statusCode: number;
  platform?: string;
  details?: Record<string, any>;
  retryable?: boolean;
}

/**
 * Extract error information from various API error formats
 */
export function extractApiError(
  error: any,
  platform?: string,
  defaultMessage = 'An error occurred',
): ApiError {
  // Axios error
  if (error.isAxiosError || error.response) {
    const axiosError = error as AxiosError;
    const responseData = axiosError.response?.data as any;

    // Facebook/Instagram error format. Only when `error` is an object: Bluesky (AT
    // Protocol) sends `{ error: "InvalidRequest", message: "..." }`, which this branch
    // used to swallow into "An error occurred"; it now falls to the `message` branch.
    if (responseData?.error && typeof responseData.error === 'object') {
      return {
        message: responseData.error.message || defaultMessage,
        code: responseData.error.code?.toString() || responseData.error.type,
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData.error,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // Twitter error format
    if (responseData?.errors && Array.isArray(responseData.errors)) {
      const firstError = responseData.errors[0];
      return {
        message: firstError.message || firstError.detail || defaultMessage,
        code: firstError.code?.toString() || firstError.type,
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // OAuth 2.0 error format (X/Twitter, Google, TikTok token endpoints):
    // `{ error: "invalid_request", error_description: "Value passed for the token was invalid." }`
    if (typeof responseData?.error_description === 'string' && responseData.error_description) {
      return {
        message: responseData.error_description,
        code: typeof responseData.error === 'string' ? responseData.error : undefined,
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // Twitter/X API v2 problem-details format: `{ title, detail, status }`
    if (typeof responseData?.detail === 'string' && responseData.detail) {
      return {
        message: responseData.detail,
        code: responseData.type || responseData.title,
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // LinkedIn error format
    if (responseData?.message) {
      return {
        message: responseData.message,
        code: responseData.serviceErrorCode?.toString() || responseData.status,
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // Google/YouTube error format
    if (responseData?.error?.message) {
      return {
        message: responseData.error.message,
        code: responseData.error.code?.toString(),
        statusCode: axiosError.response?.status || HttpStatus.BAD_REQUEST,
        platform,
        details: responseData.error,
        retryable: isRetryableError(axiosError.response?.status),
      };
    }

    // Generic axios error
    return {
      message: axiosError.message || defaultMessage,
      statusCode: axiosError.response?.status || HttpStatus.INTERNAL_SERVER_ERROR,
      platform,
      details: responseData,
      retryable: isRetryableError(axiosError.response?.status),
    };
  }

  // NestJS HttpException
  if (error instanceof HttpException) {
    return {
      message: error.message,
      statusCode: error.getStatus(),
      platform,
      retryable: isRetryableError(error.getStatus()),
    };
  }

  // Generic error
  return {
    message: error.message || defaultMessage,
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    platform,
    retryable: false,
  };
}

/**
 * Determine if an error is retryable based on status code
 */
export function isRetryableError(statusCode?: number): boolean {
  if (!statusCode) return false;

  // Retryable status codes
  const retryableStatuses = [
    408, // Request Timeout
    429, // Too Many Requests
    500, // Internal Server Error
    502, // Bad Gateway
    503, // Service Unavailable
    504, // Gateway Timeout
  ];

  return retryableStatuses.includes(statusCode);
}

/**
 * Format error for logging
 */
export function formatErrorForLog(error: ApiError): string {
  const parts = [
    `[${error.platform || 'UNKNOWN'}]`,
    error.code ? `[${error.code}]` : '',
    error.message,
  ];

  return parts.filter(Boolean).join(' ');
}

/**
 * Create a user-friendly error message
 */
export function getUserFriendlyMessage(error: ApiError): string {
  const platformName = error.platform
    ? error.platform.charAt(0).toUpperCase() + error.platform.slice(1)
    : 'Platform';

  // Map common error codes to friendly messages
  const friendlyMessages: Record<string, string> = {
    '190': `${platformName} token has expired. Please reconnect your account.`,
    '32': 'Could not authenticate. Please reconnect your account.',
    '89': 'Token has expired. Please reconnect your account.',
    '401': 'Authentication failed. Please reconnect your account.',
    '403': 'Permission denied. Please check your account permissions.',
    '404': 'Resource not found. The account or post may have been deleted.',
    '429': `${platformName} rate limit exceeded. Please try again later.`,
    '500': `${platformName} is experiencing issues. Please try again later.`,
    '503': `${platformName} is temporarily unavailable. Please try again later.`,
  };

  return (
    friendlyMessages[error.code || ''] ||
    friendlyMessages[error.statusCode.toString()] ||
    error.message
  );
}

/**
 * Calculate retry delay with exponential backoff
 */
export function calculateRetryDelay(
  attempt: number,
  baseDelay = 1000,
  maxDelay = 300000,
): number {
  const delay = Math.min(baseDelay * Math.pow(2, attempt), maxDelay);
  // Add jitter to prevent thundering herd
  return delay + Math.random() * 1000;
}
