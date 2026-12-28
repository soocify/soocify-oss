import { DataSource, DataSourceOptions } from 'typeorm';
import * as dotenv from 'dotenv';
import { join } from 'path';

// Load environment variables
dotenv.config();

/**
 * Entities are globbed, not listed.
 *
 * This file used to name each one, which meant every new entity had to be added
 * in two places — and the day someone added a relation to an entity that was not
 * on the list, `migration:run` stopped working with "Entity metadata for
 * Post#category was not found". The application already globs; now the CLI reads
 * the same set.
 */
const entities = [join(__dirname, '..', '**', '*.entity.{ts,js}')];


export const dataSourceOptions: DataSourceOptions = {
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  username: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME || 'socify_db',
  entities,
  migrations: [join(__dirname, 'migrations', '*.{ts,js}')],
  // One transaction per migration: several add an enum value and a later one uses
  // it, which Postgres refuses inside a single transaction on a fresh install.
  migrationsTransactionMode: 'each',
  synchronize: false, // Never use synchronize in production
  logging: process.env.NODE_ENV === 'development',
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  extra: {
    max: 30, // Maximum number of clients in the pool
    connectionTimeoutMillis: 5000,
  },
};

// Create and export the data source
const AppDataSource = new DataSource(dataSourceOptions);

// For TypeORM CLI and application use
export default AppDataSource;