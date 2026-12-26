import { NestFactory } from '@nestjs/core';
import 'dotenv/config';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { Logger, ValidationPipe } from '@nestjs/common';
import { loadRateLimitConfig } from './rate-limit/rate-limit.config.js';
import { buildCorsOptions, validateStartupEnv } from './config/env.config.js';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const { isProduction, allowedOrigins } = validateStartupEnv();
  const rateLimitConfig = loadRateLimitConfig();
  const app = await NestFactory.create(AppModule);

  // Strict exact-origin CORS with credentials enabled; wildcard "*" is rejected at startup.
  app.enableCors(buildCorsOptions(allowedOrigins));
  if (isProduction && allowedOrigins.length === 0) {
    logger.warn(
      'CORS_ALLOWED_ORIGINS is empty in production. Cross-origin browser requests will be rejected.',
    );
  }

  // Trust only the exact configured number of reverse-proxy hops (e.g. Render = 1).
  // Never set `trust proxy` to `true`, which trusts arbitrary client X-Forwarded-For headers.
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set(
    'trust proxy',
    rateLimitConfig.trustProxyHops > 0 ? rateLimitConfig.trustProxyHops : false,
  );

  if (isProduction && rateLimitConfig.trustProxyHops === 0) {
    logger.warn(
      'TRUST_PROXY_HOPS is 0 in production. Behind a reverse proxy such as Render, set TRUST_PROXY_HOPS=1 so clients do not share a single IP rate-limit bucket.',
    );
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.use(cookieParser());
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
