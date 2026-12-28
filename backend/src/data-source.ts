import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { config } from 'dotenv';
import { join } from 'path';

// Load environment variables
config({ path: '.env' });

const configService = new ConfigService();

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: configService.get('DB_HOST', 'localhost'),
  port: configService.get('DB_PORT', 5432),
  username: configService.get('DB_USERNAME', 'postgres'),
  password: configService.get('DB_PASSWORD', 'root'),
  database: configService.get('DB_NAME', 'socify_db'),
  synchronize: false,
  logging: configService.get('NODE_ENV') === 'development',
  entities: [join(__dirname, '**/*.entity{.ts,.js}')],
  migrations: [join(__dirname, './database/migrations/*{.ts,.js}')],
  subscribers: [],
  ssl: configService.get('NODE_ENV') === 'production' ? { rejectUnauthorized: false } : false,
});