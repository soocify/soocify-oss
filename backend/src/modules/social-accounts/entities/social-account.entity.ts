import { Entity, Column, ManyToOne, JoinColumn, Index, Unique, BeforeInsert, BeforeUpdate, AfterLoad, AfterInsert, AfterUpdate } from 'typeorm';
import { tokenOwners } from '../../usage/request-context';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PlatformType } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';
import { EncryptionService } from '../../../common/services/encryption.service';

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

  @Column({ type: 'text', nullable: true, name: COLUMNS.ACCESS_TOKEN })
  accessToken: string;

  @Column({ type: 'text', nullable: true, name: COLUMNS.REFRESH_TOKEN })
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

  @Column({ type: 'jsonb', nullable: true, default: {} })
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

  // Temporary fields for decrypted tokens (not stored in DB)
  private tempAccessToken: string;
  private tempRefreshToken: string | undefined;
  private isTokenDecrypted = false;

  /**
   * TokenEncryptionAgent Hook: Encrypt tokens before saving to database
   */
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

  @BeforeInsert()
  @BeforeUpdate()
  encryptTokens() {
    // Only encrypt if tokens are in plain text (not already encrypted)
    // For now, we'll skip auto-encryption to avoid breaking existing flow
    // This will be enabled after environment setup
    /*
    if (this.accessToken && !this.accessToken.includes(':')) {
      const encryptionService = new EncryptionService(null as any); // Will be injected properly
      try {
        this.accessToken = encryptionService.encrypt(this.accessToken);
      } catch (error) {
        console.warn('[TokenEncryptionAgent] Encryption skipped - ensure ENCRYPTION_KEY is set');
      }
    }

    if (this.refreshToken && !this.refreshToken.includes(':')) {
      const encryptionService = new EncryptionService(null as any);
      try {
        this.refreshToken = encryptionService.encrypt(this.refreshToken);
      } catch (error) {
        console.warn('[TokenEncryptionAgent] Encryption skipped - ensure ENCRYPTION_KEY is set');
      }
    }
    */
  }

  /**
   * TokenEncryptionAgent Hook: Decrypt tokens after loading from database
   */
  @AfterLoad()
  decryptTokens() {
    // Only decrypt if tokens appear to be encrypted (contain ':' separator)
    // For now, decryption is disabled to match encryption being disabled
    /*
    if (this.accessToken && this.accessToken.includes(':')) {
      const encryptionService = new EncryptionService(null as any);
      try {
        this.tempAccessToken = encryptionService.decrypt(this.accessToken);
        this.accessToken = this.tempAccessToken;
      } catch (error) {
        console.warn('[TokenEncryptionAgent] Decryption skipped');
      }
    }

    if (this.refreshToken && this.refreshToken.includes(':')) {
      const encryptionService = new EncryptionService(null as any);
      try {
        this.tempRefreshToken = encryptionService.decrypt(this.refreshToken);
        this.refreshToken = this.tempRefreshToken;
      } catch (error) {
        console.warn('[TokenEncryptionAgent] Decryption skipped');
      }
    }
    */

    this.isTokenDecrypted = true;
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
