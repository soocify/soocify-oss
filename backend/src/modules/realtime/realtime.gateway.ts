import { redactSecrets } from '../../common/utils/redact-secrets';
import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { Server, Socket } from 'socket.io';
import { PermissionsVersionService } from './permissions-version.service';
import { UserRole } from '../../common/enums';

/** Platform admins (super_admin): the Platform Admin screens' live counts. */
const PLATFORM_ROOM = 'platform';

function wsAllowedOrigins(): string[] {
  const fromEnv = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (fromEnv.length > 0) return fromEnv;
  return process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://127.0.0.1:3000'];
}

@WebSocketGateway({
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      const allowed = wsAllowedOrigins();
      if (allowed.includes(origin.replace(/\/+$/, ''))) {
        return callback(null, true);
      }
      if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  },
})
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly permissionsVersion: PermissionsVersionService,
    private readonly dataSource: DataSource,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      // Never accept tokens in URL query strings (leaks bearer tokens in proxy/access logs).
      const authHeader = String(client.handshake.headers?.authorization || '');
      const token =
        (typeof client.handshake.auth?.token === 'string' && client.handshake.auth.token) ||
        (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '');

      if (!token) {
        client.disconnect(true);
        return;
      }

      const payload: any = this.jwtService.verify(token, {
        secret: this.configService.get('auth.jwt.secret'),
      });

      const userId = payload?.sub;
      const organizationId = payload?.organizationId;
      if (!userId || !organizationId) {
        client.disconnect(true);
        return;
      }

      // Verify the session is still active (not logged out/expired), user & org are active,
      // and derive role from the live organization membership rather than trusting JWT claims.
      const [verified] = await this.dataSource.query(
        `SELECT m.role AS role
           FROM user_sessions s
           JOIN users u ON u.id = s.user_id
           JOIN organization_members m ON m.user_id = u.id AND m.organization_id = $2
           JOIN organizations o ON o.id = m.organization_id
          WHERE s.token = $1
            AND s.user_id = $3
            AND s.expires_at > NOW()
            AND u.is_active = true
            AND u.is_deleted = false
            AND m.is_active = true
            AND o.is_active = true
          LIMIT 1`,
        [token, organizationId, userId],
      );

      if (!verified) {
        this.logger.warn(`Rejected socket connection: inactive or revoked session for user ${userId}`);
        client.disconnect(true);
        return;
      }

      const role = verified.role as UserRole;

      client.join(`user:${userId}`);
      client.join(`org:${organizationId}`);
      if (role) client.join(`role:${organizationId}:${role}`);
      if (role === UserRole.SUPER_ADMIN) client.join(PLATFORM_ROOM);

      client.data.userId = userId;
      client.data.organizationId = organizationId;
      client.data.role = role;
    } catch (err: any) {
      this.logger.warn(`Rejected socket connection: ${err?.message || 'invalid token'}`);
      client.disconnect(true);
    }
  }

  /**
   * Tell affected clients their permissions/sidebar changed so they refetch.
   * Pass the narrowest target you have: a specific user, or an org+role.
   */
  /**
   * Social accounts, storage or credits changed for an organization (from the
   * database triggers, via OrgChangesListener). Clients refetch those resources.
   */
  /** A new in-app notification for one person (all their open tabs). */
  emitNotification(userId: string, notification: Record<string, unknown>): void {
    this.server?.to(`user:${userId}`).emit('notification:new', notification);
  }

  /** Notifications were marked read in one tab: the others update their badge. */
  emitNotificationsRead(userId: string, payload: { organizationId: string; unreadCount: number }): void {
    this.server?.to(`user:${userId}`).emit('notifications:read', payload);
  }

  /** Organizations, users or posts changed platform-wide (PlatformChange triggers). */
  emitPlatformChanged(resources: string[]): void {
    this.server?.to(PLATFORM_ROOM).emit('platform:changed', { resources });
  }

  emitOrgChanged(organizationId: string, resources: string[]): void {
    this.server?.to(`org:${organizationId}`).emit('org:changed', { resources });
  }

  /** A platform's inbox was just checked, whether or not anything new arrived. */
  emitInboxChecked(organizationId: string, payload: { platform: string; checkedAt: string }): void {
    this.server?.to(`org:${organizationId}`).emit('inbox:checked', payload);
  }

  /**
   * A new inbox message landed. Everyone in the organization gets it, so an open
   * inbox updates without polling.
   */
  emitInboxMessage(organizationId: string, payload: Record<string, any>): void {
    this.server?.to(`org:${organizationId}`).emit('inbox:message', redactSecrets(payload));
  }

  /**
   * Live publish progress for a post being published or retried in the background.
   * Sent once when the job starts, once as each channel finishes, and once when the
   * entire post completes, so the UI can show per-channel alerts immediately.
   */
  emitPublishProgress(
    organizationId: string,
    payload: {
      event: 'started' | 'channel' | 'completed';
      postId: string;
      postTitle?: string;
      postStatus?: string;
      postPlatformId?: string;
      platform?: string;
      accountName?: string;
      success?: boolean;
      url?: string;
      error?: string;
      completed?: number;
      total?: number;
      succeeded?: number;
      failed?: number;
      channels?: Array<{
        postPlatformId: string;
        platform: string;
        accountName?: string;
      }>;
      at: string;
    },
  ): void {
    this.server?.to(`org:${organizationId}`).emit('post:publish-progress', redactSecrets(payload));
  }

  emitPermissionsUpdated(target: {
    userId?: string;
    organizationId?: string;
    role?: string;
  }): void {
    // Stored first, so a tab opened after this (and so missing the push) still
    // sees the change on its next /auth/me. Then pushed to the tabs open now.
    void this.permissionsVersion.bump(target).then(() => this.pushPermissionsUpdated(target));
  }

  private pushPermissionsUpdated(target: {
    userId?: string;
    organizationId?: string;
    role?: string;
  }): void {
    if (!this.server) return;
    const payload = { at: new Date().toISOString() };

    if (target.userId) {
      this.server.to(`user:${target.userId}`).emit('permissions:updated', { ...payload, scope: 'user' });
    } else if (target.organizationId && target.role) {
      this.server
        .to(`role:${target.organizationId}:${target.role}`)
        .emit('permissions:updated', { ...payload, scope: 'role', role: target.role });
    } else if (target.role) {
      // Global (org-less) role change — broadcast; clients whose role differs will
      // simply refetch identical data. Rare enough that the extra fetch is fine.
      this.server.emit('permissions:updated', { ...payload, scope: 'role', role: target.role });
    } else if (target.organizationId) {
      this.server.to(`org:${target.organizationId}`).emit('permissions:updated', { ...payload, scope: 'org' });
    }
  }
}
