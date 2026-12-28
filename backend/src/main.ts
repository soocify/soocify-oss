import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, RequestMethod } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import * as cookieParser from 'cookie-parser';
import {
  SanitizeResponseInterceptor,
  EncryptResponseInterceptor,
  TransformResponseInterceptor,
} from './common/interceptors';
import { HttpExceptionFilter } from './common/filters';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // Enable raw body for Stripe webhook signature verification
  });
  // Allow compact base64 image / video-frame payloads for multimodal AI post composition.
  app.useBodyParser('json', { limit: '25mb' });
  app.useBodyParser('urlencoded', { limit: '10mb', extended: true });
  const configService = app.get(ConfigService);

  // Behind nginx the socket address is the proxy's, so without this every client
  // looks like 127.0.0.1 — which is what the login sessions were recording.
  //
  // A hop count rather than `true` is what keeps the header honest: Express
  // walks back exactly that many entries from the end of X-Forwarded-For, so a
  // client that sends its own value only pushes its real address further along
  // the chain instead of replacing it. Raise it if another proxy is added.
  app.set('trust proxy', Number(configService.get('TRUST_PROXY_HOPS', 1)));

  // Global prefix. Short links are excluded: they are pasted into posts and read
  // by people, so /s/<code> has to be the whole path.
  app.setGlobalPrefix(configService.get('API_PREFIX', 'api/v1'), {
    exclude: [
      // Short links are pasted into posts and read by people, so /s/<code> has to
      // be the whole path.
      { path: 's/:code', method: RequestMethod.GET },
      // The public API is its own versioned surface at /v1. Nesting it under the
      // internal prefix would read as /api/v1/v1 and tie a contract other people
      // depend on to our own internal versioning.
      { path: 'v1/(.*)', method: RequestMethod.ALL },
      // OAuth discovery for the MCP server. Clients look for these at the origin
      // root, by RFC 8414 and RFC 9728, never under an API prefix.
      { path: '.well-known/(.*)', method: RequestMethod.GET },
      // Connector UIs (claude.ai, ChatGPT…) look for the API host's own icon.
      { path: 'favicon.ico', method: RequestMethod.GET },
    ],
  });

  const isProduction = configService.get('NODE_ENV') === 'production';

  // CORS: exactly the origins configured, nothing derived from them.
  //
  // Subdomains used to be allowed by substring, which let anything *containing* the
  // base domain through — evil-soocify.com.attacker.test passes `includes('soocify.com')`.
  // One origin per environment means an exact match is enough, so that hole closes with
  // the subdomains that needed it.
  const corsOrigins = configService
    .get('CORS_ORIGINS', 'http://localhost:3000')
    .split(',')
    .map((origin: string) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.enableCors({
    origin: (origin, callback) => {
      // No origin at all: server-to-server, curl, mobile. Not a browser, so the
      // same-origin policy this protects is not in play.
      if (!origin) return callback(null, true);

      const normalized = origin.replace(/\/+$/, '');

      // Any localhost port, but only outside production. Left ungated it is an
      // unbounded origin: `credentials: true` is set, so any page served from localhost
      // on a victim's machine — a dev server, a desktop app's local HTTP surface, a
      // hosts-file entry on a managed machine — could read the production API as them.
      const isLocalhost =
        !isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized);

      // The same allowance, extended to this machine's address on the local network.
      // Testing on a phone means loading the app over the LAN IP rather than localhost,
      // and that origin was rejected — which surfaces as an unexplained "Network Error"
      // on login, because a CORS refusal never reaches the page as a status code.
      //
      // Ranges are the private ones only (RFC 1918 and link-local), and this is gated on
      // NODE_ENV for exactly the reason the localhost branch is: in production a machine
      // behind the same NAT as the API must not be trusted on that basis alone.
      const isPrivateNetwork =
        !isProduction &&
        /^https?:\/\/(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.local)(:\d+)?$/i.test(
          normalized,
        );

      const isAllowed = isLocalhost || isPrivateNetwork || corsOrigins.includes(normalized);

      if (isAllowed) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Cookie',
      'X-Client-User-Agent',
      'X-Client-Platform',
      'X-Client-Language',
      'X-Client-Timezone',
      // X-Forwarded-For is deliberately not accepted from browsers. It is a
      // proxy's header to write, and allowing a caller to send their own only
      // ever lets them push their real address further down the chain.
    ],
    exposedHeaders: ['Set-Cookie'],
  });

  // Disable X-Powered-By and attach baseline HTTP security headers
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    }
    next();
  });

  // Cookie parser
  app.use(cookieParser());

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Global exception filter for consistent error responses
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global interceptors for security and response formatting
  // Sanitize responses to remove sensitive fields, then wrap in standard format
  app.useGlobalInterceptors(
    new SanitizeResponseInterceptor(),
    new TransformResponseInterceptor(),
  );

  // Optionally encrypt sensitive responses (strictly require string 'true')
  const enableEncryption = String(configService.get('ENABLE_RESPONSE_ENCRYPTION', 'false')).toLowerCase() === 'true';
  if (enableEncryption) {
    app.useGlobalInterceptors(new EncryptResponseInterceptor(configService));
    console.log('⚠️  Response encryption is ENABLED for sensitive endpoints');
  }

  // Swagger documentation (disabled in production to avoid exposing internal API schema)
  if (!isProduction) {
    const config = new DocumentBuilder()
      .setTitle('Soocify API')
      .setDescription('Social Media Scheduling Platform API Documentation')
      .setVersion('1.0')
      .addBearerAuth()
      .addTag('auth', 'Authentication endpoints')
      .addTag('organizations', 'Organization management')
      .addTag('users', 'User management')
      .addTag('posts', 'Post management')
      .addTag('social-accounts', 'Social media account management')
      .addTag('schedules', 'Post scheduling')
      .addTag('analytics', 'Analytics and reporting')
      .addTag('subscriptions', 'Subscription and billing')
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  // Enable graceful shutdown hooks to properly close port on restart
  app.enableShutdownHooks();

  const port = configService.get('PORT', 3001);
  await app.listen(port);

  console.log(`🚀 Application is running on: http://localhost:${port}`);
  console.log(`📚 API Documentation: http://localhost:${port}/api/docs`);
}

bootstrap();