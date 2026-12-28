import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A workspace's sign-in to an ad platform (Google Ads, TikTok Ads, LinkedIn,
 * Pinterest, Snapchat). Separate from the social account used for posting:
 * advertising needs different permissions, and on most platforms a different
 * developer app. Tokens are stored encrypted.
 */
@Entity('ad_connections')
@Index('idx_ad_connections_org_platform', ['organizationId', 'platform'], { unique: true })
export class AdConnection extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'varchar', length: 20 })
  platform: string;

  @Column({ type: 'text', name: 'access_token' })
  accessToken: string;

  @Column({ type: 'text', name: 'refresh_token', nullable: true })
  refreshToken: string | null;

  @Column({ type: 'timestamptz', name: 'token_expires_at', nullable: true })
  tokenExpiresAt: Date | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  label: string | null;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, any>;

  @Column({ type: 'uuid', name: 'connected_by_id', nullable: true })
  connectedById: string | null;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive: boolean;
}
