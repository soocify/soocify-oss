import { Entity, Column, OneToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Client } from './client.entity';

export enum BillingCycle {
  WEEKLY = 'weekly',
  BIWEEKLY = 'biweekly',
  MONTHLY = 'monthly',
  QUARTERLY = 'quarterly',
  YEARLY = 'yearly',
  CUSTOM = 'custom',
}

export enum BillingStatus {
  ACTIVE = 'active',
  PAUSED = 'paused',
  CANCELLED = 'cancelled',
}

@Entity('client_billings')
@Index('idx_client_billings_client', ['clientId'])
export class ClientBilling extends BaseEntity {
  @Column({ type: 'uuid', name: 'client_id', unique: true })
  clientId: string;

  @OneToOne(() => Client)
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Column({
    type: 'enum',
    enum: BillingCycle,
    default: BillingCycle.MONTHLY,
    name: 'billing_cycle',
  })
  billingCycle: BillingCycle;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  rate: number;

  @Column({ type: 'varchar', length: 3, default: 'USD' })
  currency: string;

  @Column({
    type: 'enum',
    enum: BillingStatus,
    default: BillingStatus.ACTIVE,
  })
  status: BillingStatus;

  @Column({ type: 'integer', default: 1, name: 'billing_day' })
  billingDay: number; // Day of month for billing (1-28)

  @Column({ type: 'timestamp with time zone', nullable: true, name: 'next_billing_date' })
  nextBillingDate: Date;

  @Column({ type: 'timestamp with time zone', nullable: true, name: 'last_billed_date' })
  lastBilledDate: Date;

  @Column({ type: 'boolean', default: true, name: 'auto_generate_invoice' })
  autoGenerateInvoice: boolean;

  @Column({ type: 'boolean', default: false, name: 'send_invoice_email' })
  sendInvoiceEmail: boolean;

  @Column({ type: 'text', nullable: true })
  notes: string;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;
}
