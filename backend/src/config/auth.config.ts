import { registerAs } from '@nestjs/config';

const isProduction = process.env.NODE_ENV === 'production';

function requireSecret(name: string, devFallback: string): string {
  const value = (process.env[name] || '').trim();
  if (value) {
    if (isProduction && value.length < 32) {
      throw new Error(`${name} must be at least 32 characters in production`);
    }
    return value;
  }
  if (isProduction) {
    throw new Error(`${name} environment variable is required in production`);
  }
  return devFallback;
}

export default registerAs('auth', () => ({
  jwt: {
    secret: requireSecret('JWT_SECRET', 'super-secret-jwt-key'),
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  refresh: {
    secret: requireSecret('JWT_REFRESH_SECRET', 'refresh-secret-key'),
    expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  },
}));