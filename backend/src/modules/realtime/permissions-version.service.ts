import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface PermissionsChangeTarget {
  userId?: string;
  organizationId?: string;
  role?: string;
}

/**
 * Bumps the stored permissions version for whoever a change affects.
 *
 * The realtime push only reaches open tabs. This counter is what a tab opened later
 * compares against (via /auth/me) to learn that its cached copy is out of date.
 */
@Injectable()
export class PermissionsVersionService {
  private readonly logger = new Logger(PermissionsVersionService.name);

  constructor(private readonly dataSource: DataSource) {}

  async bump(target: PermissionsChangeTarget): Promise<void> {
    try {
      if (target.userId) {
        await this.dataSource.query(
          `UPDATE "users" SET "permissions_version" = "permissions_version" + 1 WHERE "id" = $1`,
          [target.userId],
        );
      } else if (target.organizationId) {
        // A role change in one organization: everyone there re-checks. Over-invalidating
        // members of other roles costs one refetch each, which is fine for something rare.
        await this.dataSource.query(
          `UPDATE "organizations" SET "permissions_version" = "permissions_version" + 1 WHERE "id" = $1`,
          [target.organizationId],
        );
      } else if (target.role) {
        // A global (system template) role change touches every organization.
        await this.dataSource.query(
          `UPDATE "organizations" SET "permissions_version" = "permissions_version" + 1`,
        );
      }
    } catch (error: any) {
      // The change itself is saved; a missed bump only delays a closed tab noticing.
      this.logger.warn(`Could not bump permissions version: ${error?.message ?? error}`);
    }
  }

  /** The version a client compares its cache against: organization and account together. */
  async current(userId: string, organizationId: string | null | undefined): Promise<string> {
    const [row] = await this.dataSource.query(
      `SELECT
         (SELECT "permissions_version" FROM "users" WHERE "id" = $1) AS "user",
         (SELECT "permissions_version" FROM "organizations" WHERE "id" = $2) AS "org",
         (SELECT COUNT(*) || '-' || COALESCE(EXTRACT(EPOCH FROM MAX("updated_at"))::bigint, 0)
            FROM "sidebar_items") AS "menu"`,
      [userId, organizationId ?? null],
    );
    // The menu part changes when a page is added to (or changed in) the sidebar, so a
    // browser holding a stored sidebar picks up new pages without anyone's role changing.
    return `${row?.org ?? 0}.${row?.user ?? 0}.${row?.menu ?? 0}`;
  }
}
