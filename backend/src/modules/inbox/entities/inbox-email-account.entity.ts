import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';

/** Which incoming mail becomes an inbox conversation. */
export enum EmailImportMode {
  /** Only answers to emails sent from Soocify. Keeps newsletters and personal mail out. */
  REPLIES = 'replies',
  /** Every new email in the mailbox's INBOX (bulk and automated mail is still skipped). */
  ALL = 'all',
}

/** How the mailbox authenticates to IMAP/SMTP (or provider mail API). */
export enum EmailAuthType {
  PASSWORD = 'password',
  OAUTH_MICROSOFT = 'oauth_microsoft',
  OAUTH_GOOGLE = 'oauth_google',
  OAUTH_ZOHO = 'oauth_zoho',
  OAUTH_YAHOO = 'oauth_yahoo',
}

export function isOAuthEmailAuthType(authType?: EmailAuthType | string | null): boolean {
  return (
    authType === EmailAuthType.OAUTH_MICROSOFT ||
    authType === EmailAuthType.OAUTH_GOOGLE ||
    authType === EmailAuthType.OAUTH_ZOHO ||
    authType === EmailAuthType.OAUTH_YAHOO
  );
}

/** A history import ("bring in my past emails since …"), run in batches in the background. */
export interface EmailHistoryImport {
  status: 'running' | 'done' | 'failed' | 'cancelled';
  /** First day imported (YYYY-MM-DD). */
  since: string;
  /** INBOX first (received mail), then the Sent folder (your replies). */
  phase: 'inbox' | 'sent';
  inboxUidValidity: string | null;
  inboxUid: number;
  inboxTotal: number;
  sentUidValidity: string | null;
  sentUid: number;
  sentTotal: number;
  /** Emails read so far, and how many of them were stored (the rest were automated, duplicates…). */
  scanned: number;
  imported: number;
  /** Stopped at the per-import cap. */
  capped?: boolean;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
  startedByUserId: string | null;
}

export interface EmailSignatureLink {
  platform: string;
  url: string;
  label?: string;
}

/**
 * A mailbox connected over IMAP (reading) and SMTP (sending), with an app password
 * or the mailbox password. Kept apart from social accounts: it does not count as a
 * channel, never appears in the composer, and has its own plan limit.
 *
 * Passwords are stored encrypted (AES-GCM) and never returned to the browser.
 */
@Entity('inbox_email_accounts')
@Index('idx_inbox_email_accounts_org', ['organizationId'])
@Index('uq_inbox_email_accounts_org_address', ['organizationId', 'emailAddress'], { unique: true })
export class InboxEmailAccount extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'varchar', length: 320, name: 'email_address' })
  emailAddress: string;

  /** The name recipients see: "Hotel Lakeside" <bookings@…>. */
  @Column({ type: 'varchar', length: 200, name: 'display_name', nullable: true })
  displayName: string | null;

  @Column({ type: 'varchar', length: 32, name: 'auth_type', default: EmailAuthType.PASSWORD })
  authType: EmailAuthType;

  @Column({ type: 'varchar', length: 255, name: 'imap_host' })
  imapHost: string;

  @Column({ type: 'int', name: 'imap_port', default: 993 })
  imapPort: number;

  /** TLS from the start (993). False means STARTTLS, which is then required. */
  @Column({ type: 'boolean', name: 'imap_secure', default: true })
  imapSecure: boolean;

  @Column({ type: 'varchar', length: 320, name: 'imap_user' })
  imapUser: string;

  @Column({ type: 'text', name: 'imap_password', nullable: true })
  imapPassword: string | null;

  @Column({ type: 'varchar', length: 255, name: 'smtp_host' })
  smtpHost: string;

  @Column({ type: 'int', name: 'smtp_port', default: 465 })
  smtpPort: number;

  /** TLS from the start (465). False means STARTTLS (587), which is then required. */
  @Column({ type: 'boolean', name: 'smtp_secure', default: true })
  smtpSecure: boolean;

  @Column({ type: 'varchar', length: 320, name: 'smtp_user' })
  smtpUser: string;

  @Column({ type: 'text', name: 'smtp_password', nullable: true })
  smtpPassword: string | null;

  /** Encrypted OAuth access token (when authType is oauth_*). */
  @Column({ type: 'text', name: 'oauth_access_token', nullable: true })
  oauthAccessToken: string | null;

  /** Encrypted OAuth refresh token (when authType is oauth_*). */
  @Column({ type: 'text', name: 'oauth_refresh_token', nullable: true })
  oauthRefreshToken: string | null;

  @Column({ type: 'timestamp with time zone', name: 'oauth_token_expires_at', nullable: true })
  oauthTokenExpiresAt: Date | null;

  /** Tenant segment used for OAuth token refresh ("organizations", "consumers", or "common"). */
  @Column({ type: 'varchar', length: 64, name: 'oauth_tenant', nullable: true })
  oauthTenant: string | null;

  /** Added under every email sent from Soocify. */
  @Column({ type: 'text', nullable: true })
  signature: string | null;

  /** Clickable social links / icons rendered under the email signature. */
  @Column({ type: 'jsonb', name: 'signature_links', nullable: true })
  signatureLinks: EmailSignatureLink[] | null;

  @Column({ type: 'varchar', length: 10, name: 'import_mode', default: EmailImportMode.REPLIES })
  importMode: EmailImportMode;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive: boolean;

  /** IMAP UIDVALIDITY of INBOX; when it changes, every stored UID is meaningless. */
  @Column({ type: 'varchar', length: 40, name: 'uid_validity', nullable: true })
  uidValidity: string | null;

  /** Highest INBOX UID already read. */
  @Column({ type: 'bigint', name: 'last_uid', default: 0 })
  lastUid: string;

  @Column({ type: 'timestamp with time zone', name: 'last_synced_at', nullable: true })
  lastSyncedAt: Date | null;

  /** Set while a sync runs, so two workers never read the same mailbox at once. */
  @Column({ type: 'timestamp with time zone', name: 'sync_started_at', nullable: true })
  syncStartedAt: Date | null;

  /** Why the last sync or send failed, in words a person can act on. */
  @Column({ type: 'text', name: 'last_error', nullable: true })
  lastError: string | null;

  @Column({ type: 'uuid', name: 'created_by_user_id', nullable: true })
  createdByUserId: string | null;

  /** The latest history import, with its progress. */
  @Column({ type: 'jsonb', name: 'history_import', nullable: true })
  historyImport: EmailHistoryImport | null;
}
