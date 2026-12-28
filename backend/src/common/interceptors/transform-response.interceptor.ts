import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message: string;
  statusCode: number;
}

@Injectable()
export class TransformResponseInterceptor<T>
  implements NestInterceptor<T, ApiResponse<T>>
{
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const ctx = context.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();

    // The MCP endpoint speaks JSON-RPC 2.0, which is a wire format with its own
    // envelope: a client reads `jsonrpc`, `id` and `result` at the top level.
    // Wrapping that in this one makes every response unparseable to every MCP
    // client, so it is passed through exactly as the controller wrote it.
    if (typeof request?.path === 'string' && request.path.replace(/\/+$/, '').endsWith('/mcp')) {
      return next.handle();
    }

    return next.handle().pipe(
      map((data) => {
        const statusCode = response.statusCode;

        // Extract message if it exists in the response data
        let message = 'Success';
        let responseData = data;

        if (data && typeof data === 'object' && 'message' in data) {
          message = data.message;
          // If response only contains a message, set data to null
          if (Object.keys(data).length === 1) {
            responseData = null;
          }
        }

        return {
          success: statusCode >= 200 && statusCode < 300,
          data: responseData,
          message,
          statusCode,
        };
      }),
    );
  }
}
