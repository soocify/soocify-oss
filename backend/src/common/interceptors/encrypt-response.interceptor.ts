import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class EncryptResponseInterceptor implements NestInterceptor {
  private readonly algorithm = 'aes-256-gcm';
  private readonly secretKey: string;

  constructor(private configService: ConfigService) {
    // Get encryption key from environment or use default (should be 32 characters)
    const key = this.configService.get<string>('ENCRYPTION_KEY', 'your-32-character-secret-key!!');
    this.secretKey = key.slice(0, 32).padEnd(32, '0');
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      map((data) => {
        // Only encrypt for HTTP requests
        if (context.getType() !== 'http') {
          return data;
        }

        const request = context.switchToHttp().getRequest();

        // Only encrypt for sensitive endpoints
        if (this.shouldEncrypt(request.url)) {
          return this.encryptData(data);
        }

        return data;
      }),
    );
  }

  private shouldEncrypt(url: string): boolean {
    // Encrypt sensitive endpoints
    const sensitivePatterns = [
      '/coupons',
      '/admin/',
      '/credits',
      '/users',
      '/organizations',
    ];

    return sensitivePatterns.some(pattern => url.includes(pattern));
  }

  private encryptData(data: any): any {
    try {
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv(
        this.algorithm,
        Buffer.from(this.secretKey),
        iv,
      );

      const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(data), 'utf8'),
        cipher.final(),
      ]);

      const authTag = cipher.getAuthTag();

      return {
        encrypted: true,
        data: encrypted.toString('base64'),
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64'),
      };
    } catch (error) {
      // If encryption fails, return original data
      console.error('Encryption error:', error);
      return data;
    }
  }
}
