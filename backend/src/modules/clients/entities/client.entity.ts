import { Entity, Column, ManyToOne, OneToMany, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';

// Database column names (snake_case)
type ClientColumns = {
  readonly ORGANIZATION_ID: 'organization_id';
  readonly COMPANY_NAME: 'company_name';
  readonly LOGO_URL: 'logo_url';
  readonly ZIP_CODE: 'zip_code';
  readonly PAN_OR_VAT_NUMBER: 'pan_or_vat_number';
  readonly IS_ACTIVE: 'is_active';
};

const COLUMNS: ClientColumns = {
  ORGANIZATION_ID: 'organization_id',
  COMPANY_NAME: 'company_name',
  LOGO_URL: 'logo_url',
  ZIP_CODE: 'zip_code',
  PAN_OR_VAT_NUMBER: 'pan_or_vat_number',
  IS_ACTIVE: 'is_active',
};

@Entity('clients')
@Index('idx_clients_organization', ['organizationId'])
@Index('idx_clients_slug', ['slug'])
export class Client extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: COLUMNS.ORGANIZATION_ID })
  organization: Organization;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  slug: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  phone: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.COMPANY_NAME })
  companyName: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  industry: string;

  @Column({ type: 'text', nullable: true })
  website: string;

  @Column({ type: 'text', nullable: true, name: COLUMNS.LOGO_URL })
  logoUrl: string;

  @Column({ type: 'text', nullable: true })
  address: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  city: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  state: string;

  @Column({ type: 'varchar', length: 20, nullable: true, name: COLUMNS.ZIP_CODE })
  zipCode: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  country: string;

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.PAN_OR_VAT_NUMBER })
  panOrVatNumber: string;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  @Column({ type: 'text', nullable: true })
  notes: string;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;

  @OneToMany(() => SocialAccount, (socialAccount) => socialAccount.client)
  socialAccounts: SocialAccount[];
}
