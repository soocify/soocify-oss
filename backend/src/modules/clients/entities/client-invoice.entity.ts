import { Entity, Column, ManyToOne, JoinColumn, Index, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Client } from './client.entity';
import { Organization } from '../../organizations/entities/organization.entity';

export enum InvoiceStatus {
  DRAFT = 'draft',
  PENDING = 'pending',
  SENT = 'sent',
  PAID = 'paid',
  PARTIALLY_PAID = 'partially_paid',
  OVERDUE = 'overdue',
  CANCELLED = 'cancelled',
  REFUNDED = 'refunded',
}

@Entity('client_invoices')
@Index('idx_client_invoices_client', ['clientId'])
@Index('idx_client_invoices_organization', ['organizationId'])
@Index('idx_client_invoices_status', ['status'])
@Index('idx_client_invoices_number', ['invoiceNumber'])
// Each organization numbers its own invoices, so the number is unique within one,
// not across all of them.
@Index('uq_client_invoices_org_number', ['organizationId', 'invoiceNumber'], { unique: true })
export class ClientInvoice extends BaseEntity {
  @Column({ type: 'uuid', name: 'client_id' })
  clientId: string;

  @ManyToOne(() => Client)
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'varchar', length: 50, name: 'invoice_number' })
  invoiceNumber: string;

  @Column({
    type: 'enum',
    enum: InvoiceStatus,
    default: InvoiceStatus.DRAFT,
  })
  status: InvoiceStatus;

  @Column({ type: 'timestamp with time zone', name: 'issue_date' })
  issueDate: Date;

  @Column({ type: 'timestamp with time zone', name: 'due_date' })
  dueDate: Date;

  @Column({ type: 'timestamp with time zone', nullable: true, name: 'paid_date' })
  paidDate: Date;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  subtotal: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'tax_rate' })
  taxRate: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'tax_amount' })
  taxAmount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'discount_amount' })
  discountAmount: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  total: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'amount_paid' })
  amountPaid: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'amount_due' })
  amountDue: number;

  @Column({ type: 'varchar', length: 3, default: 'USD' })
  currency: string;

  @Column({ type: 'text', nullable: true })
  notes: string;

  @Column({ type: 'text', nullable: true })
  terms: string;

  @Column({ type: 'text', nullable: true, name: 'payment_instructions' })
  paymentInstructions: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'payment_method' })
  paymentMethod: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'transaction_id' })
  transactionId: string;

  @Column({ type: 'timestamp with time zone', nullable: true, name: 'sent_at' })
  sentAt: Date;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'sent_to_email' })
  sentToEmail: string;

  @OneToMany(() => ClientInvoiceItem, (item) => item.invoice, { cascade: true })
  items: ClientInvoiceItem[];

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;
}

@Entity('client_invoice_items')
@Index('idx_client_invoice_items_invoice', ['invoiceId'])
export class ClientInvoiceItem extends BaseEntity {
  @Column({ type: 'uuid', name: 'invoice_id' })
  invoiceId: string;

  @ManyToOne(() => ClientInvoice, (invoice) => invoice.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'invoice_id' })
  invoice: ClientInvoice;

  @Column({ type: 'varchar', length: 255 })
  description: string;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 1 })
  quantity: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: 'unit_price' })
  unitPrice: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  amount: number;

  @Column({ type: 'integer', default: 0, name: 'sort_order' })
  sortOrder: number;
}
