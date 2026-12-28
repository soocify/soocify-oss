import { Entity, Column, ManyToOne, JoinColumn, Index, Unique, BeforeInsert, BeforeUpdate, AfterLoad, AfterInsert, AfterUpdate } from 'typeorm';
import { tokenOwners } from '../../usage/request-context';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PlatformType } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';
import { metadataTransformer, tokenTransformer } from './token-cipher';

// Database column names (snake_case)
type SocialAccountColumns = {
  readonly ORGANIZATION_ID: 'organization_id';
  readonly CLIENT_ID: 'client_id';
  readonly ACCOUNT_NAME: 'account_name';
  readonly ACCOUNT_ID: 'account_id';
  readonly ACCESS_TOKEN: 'access_token';
  readonly REFRESH_TOKEN: 'refresh_token';
  readonly TOKEN_EXPIRES_AT: 'token_expires_at';
  readonly PROFILE_IMAGE_URL: 'profile_image_url';
  readonly FOLLOWER_COUNT: 'follower_count';
  readonly IS_ACTIVE: 'is_active';
  readonly LAST_SYNCED_AT: 'last_synced_at';
};

const COLUMNS: SocialAccountColumns = {
  ORGANIZATION_ID: 'organization_id',
  CLIENT_ID: 'client_id',
  ACCOUNT_NAME: 'account_name',
  ACCOUNT_ID: 'account_id',
  ACCESS_TOKEN: 'access_token',
  REFRESH_TOKEN: 'refresh_token',
  TOKEN_EXPIRES_AT: 'token_expires_at',
  PROFILE_IMAGE_URL: 'profile_image_url',
  FOLLOWER_COUNT: 'follower_count',
  IS_ACTIVE: 'is_active',
  LAST_SYNCED_AT: 'last_synced_at',
};

@Entity('social_accounts')
@Unique(['organizationId', 'platform', 'accountId'])
@Index('idx_social_accounts_organization', ['organizationId'])
@Index('idx_social_accounts_client', ['clientId'])
@Index('idx_social_accounts_platform', ['platform'])
export class SocialAccount extends BaseEntity {
  /**
   * True when this account sits beyond what the current plan covers.
   *
   * Not stored — worked out per request from the plan's allowance, because it
   * changes the moment a plan does and a stored copy would go stale silently.
   */
  isOverPlanLimit?: boolean;

  @Column({ type: 'uuid', name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: COLUMNS.ORGANIZATION_ID })
  organization: Organization;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.CLIENT_ID })
  clientId: string;

  @ManyToOne(() => Client, (client) => client.socialAccounts, { nullable: true })
  @JoinColumn({ name: COLUMNS.CLIENT_ID })
  client: Client;

  @Column({
    type: 'enum',
    enum: PlatformType,
  })
  platform: PlatformType;

  @Column({ type: 'varchar', length: 255, name: COLUMNS.ACCOUNT_NAME })
  accountName: string;

  @Column({ type: 'varchar', length: 255, name: COLUMNS.ACCOUNT_ID })
  accountId: string;

  // Encrypted at rest (AES-256-GCM, ENCRYPTION_KEY); legacy plaintext rows still read.
  @Column({ type: 'text', nullable: true, name: COLUMNS.ACCESS_TOKEN, transformer: tokenTransformer })
  accessToken: string;

  @Column({ type: 'text', nullable: true, name: COLUMNS.REFRESH_TOKEN, transformer: tokenTransformer })
  refreshToken: string | undefined;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.TOKEN_EXPIRES_AT })
  tokenExpiresAt: Date;

  @Column({ type: 'text', nullable: true, name: COLUMNS.PROFILE_IMAGE_URL })
  profileImageUrl: string;

  @Column({ type: 'integer', default: 0, name: COLUMNS.FOLLOWER_COUNT })
  followerCount: number;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_SYNCED_AT })
  lastSyncedAt: Date;

  // userAccessToken, appPassword and the Bluesky DPoP private key are encrypted inside.
  @Column({ type: 'jsonb', nullable: true, default: {}, transformer: metadataTransformer })
  metadata: Record<string, any>;

  /**
   * The platform refused this account's login: the token expired or was revoked, or
   * a permission was taken away. Set from a failed sync (see SyncLogsService); the
   * automatic jobs skip it until someone reconnects, and the app says so.
   */
  @Column({ type: 'boolean', default: false, name: 'needs_reconnect' })
  needsReconnect: boolean;

  /** What the platform said, so the warning can say why. */
  @Column({ type: 'text', nullable: true, name: 'reconnect_reason' })
  reconnectReason: string | null;

  /** When it first broke. */
  @Column({ type: 'timestamptz', nullable: true, name: 'reconnect_since' })
  reconnectSince: Date | null;

  /** The token as loaded, to notice a new one on save. Not a column. */
  private declare loadedAccessToken?: string;

  /**
   * A new token means the account was reconnected (or refreshed), so whatever broke
   * the last one no longer applies. Every connect and refresh path saves the account
   * with its new token, so clearing it here covers all of them.
   */
  @BeforeUpdate()
  clearReconnectOnNewToken() {
    if (this.needsReconnect && this.loadedAccessToken !== undefined && this.accessToken !== this.loadedAccessToken) {
      this.needsReconnect = false;
      this.reconnectReason = null;
      this.reconnectSince = null;
    }
  }

  /**
   * Tokens are encrypted by the column transformers (see token-cipher.ts); by the
   * time AfterLoad runs they are already plaintext.
   */
  @AfterLoad()
  decryptTokens() {
    // Non-enumerable: account objects are spread into API responses with the token
    // fields removed by name, and a plain property holding the token would ride along.
    Object.defineProperty(this, 'loadedAccessToken', {
      value: this.accessToken,
      enumerable: false,
      writable: true,
      configurable: true,
    });
    this.rememberTokenOwner();
  }

  /**
   * Note whose token this is, so outbound calls made with it (to X and others)
   * can be counted against this organization. Only a hash is kept.
   */
  @AfterInsert()
  @AfterUpdate()
  rememberTokenOwner() {
    tokenOwners.remember(this.accessToken, this.organizationId);
  }
}
