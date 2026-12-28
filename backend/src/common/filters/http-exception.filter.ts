import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { EntityNotFoundError, QueryFailedError } from 'typeorm';

/**
 * Postgres errors a caller caused (bad input, a reference that does not exist, a
 * duplicate) mapped to the 4xx they deserve. The messages are generic on purpose:
 * the driver's text names tables, columns and constraint internals.
 */
const PG_ERRORS: Record<string, { status: number; message: string }> = {
  '22P02': { status: HttpStatus.BAD_REQUEST, message: 'Invalid value in request' },
  '22007': { status: HttpStatus.BAD_REQUEST, message: 'Invalid date or time value' },
  '22008': { status: HttpStatus.BAD_REQUEST, message: 'Date or time value out of range' },
  '22003': { status: HttpStatus.BAD_REQUEST, message: 'Numeric value out of range' },
  '22001': { status: HttpStatus.BAD_REQUEST, message: 'Value too long' },
  '23502': { status: HttpStatus.BAD_REQUEST, message: 'A required field is missing' },
  '23514': { status: HttpStatus.BAD_REQUEST, message: 'A value failed validation' },
  '23503': {
    status: HttpStatus.CONFLICT,
    message: 'This change conflicts with related records (it refers to, or is referred to by, other data)',
  },
  '23505': { status: HttpStatus.CONFLICT, message: 'A record with these details already exists' },
};

export function mapDatabaseError(exception: unknown): { status: number; message: string } | null {
  if (exception instanceof EntityNotFoundError) {
    return { status: HttpStatus.NOT_FOUND, message: 'Not found' };
  }
  if (exception instanceof QueryFailedError) {
    const code = (exception as any).driverError?.code ?? (exception as any).code;
    return (code && PG_ERRORS[code]) || null;
  }
  return null;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    // Check if headers have already been sent
    if (response.headersSent) {
      return;
    }

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errors: any = null;

    const mapped = mapDatabaseError(exception);

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object') {
        const responseObj = exceptionResponse as any;
        message = responseObj.message || exception.message;

        // Handle validation errors (array of messages)
        if (Array.isArray(message)) {
          errors = message;
          message = 'Validation failed';
        }
      }
    } else if (mapped) {
      statusCode = mapped.status;
      message = mapped.message;
    } else if (exception instanceof Error) {
      // Never disclose raw internal/database error messages to callers in production.
      if (process.env.NODE_ENV !== 'production') {
        message = exception.message;
      } else {
        console.error('[UnhandledException]', exception);
      }
    }

    response.status(statusCode).json({
      success: false,
      data: errors,
      message,
      statusCode,
    });
  }
}
