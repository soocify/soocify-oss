import { PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';

// Database column names (snake_case) for BaseEntity
type BaseEntityColumns = {
  readonly CREATED_AT: 'created_at';
  readonly UPDATED_AT: 'updated_at';
};

const BASE_COLUMNS: BaseEntityColumns = {
  CREATED_AT: 'created_at',
  UPDATED_AT: 'updated_at',
};

// Transformer to ensure dates are always proper Date objects
const dateTransformer = {
  to: (value: Date) => value,
  from: (value: any) => {
    if (!value) return null;
    // If already a valid Date, return as-is
    if (value instanceof Date && !isNaN(value.getTime())) return value;
    // Otherwise create a new Date
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  },
};

export abstract class BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @CreateDateColumn({
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
    name: BASE_COLUMNS.CREATED_AT,
    transformer: dateTransformer,
  })
  createdAt: Date;

  @UpdateDateColumn({
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
    name: BASE_COLUMNS.UPDATED_AT,
    transformer: dateTransformer,
  })
  updatedAt: Date;
}