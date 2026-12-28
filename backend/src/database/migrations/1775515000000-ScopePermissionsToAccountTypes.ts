import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Say which kinds of organization each permission is meaningful for.
 *
 * Sidebar entries have carried this for a while; permissions never did, so every
 * organization's roles were seeded with all 77 of them. That is why a solo company
 * editing its Owner role is offered Clients, Team, Campaigns and the platform's own
 * Admin permissions: grants over pages it does not have and cannot reach. Ticking them
 * changes nothing, which is worse than not offering them — it reads as access given.
 *
 * Campaigns and Team go further: no page is built on either, and Team only ever
 * duplicated Users. A permission over a feature that does not exist can only mislead
 * whoever is reading a role, so those are removed rather than scoped.
 */
export class ScopePermissionsToAccountTypes1775515000000 implements MigrationInterface {
  name = 'ScopePermissionsToAccountTypes1775515000000';

  /** Which organizations each resource is real for. Mirrors sidebar_items.allowed_account_types. */
  private static readonly SCOPE: Record<string, string[]> = {
    dashboard: ['platform', 'company', 'agency', 'creator'],
    posts: ['platform', 'company', 'agency', 'creator'],
    approvals: ['platform', 'company', 'agency', 'creator'],
    calendar: ['platform', 'company', 'agency', 'creator'],
    analytics: ['platform', 'company', 'agency', 'creator'],
    social_accounts: ['platform', 'company', 'agency', 'creator'],
    settings: ['platform', 'company', 'agency', 'creator'],
    inbox: ['platform', 'company', 'creator'],
    competitors: ['platform', 'company'],
    users: ['platform', 'company', 'agency'],
    roles: ['platform', 'company', 'agency'],
    billing: ['platform', 'company', 'agency'],
    clients: ['platform', 'agency'],
    admin: ['platform'],
    permissions: ['platform'],
  };

  /** Resources with no feature behind them. */
  private static readonly RETIRED = ['campaigns', 'team'];

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "permissions"
        ADD COLUMN "applies_to_account_types" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "permissions"."applies_to_account_types" IS
        'Account types this permission is offered to. Empty means every type.'
    `);

    for (const [resource, accountTypes] of Object.entries(
      ScopePermissionsToAccountTypes1775515000000.SCOPE,
    )) {
      await queryRunner.query(
        `UPDATE "permissions" SET "applies_to_account_types" = $2::jsonb WHERE "resource" = $1`,
        [resource, JSON.stringify(accountTypes)],
      );
    }

    // Grants first: role_permissions references them.
    await queryRunner.query(
      `DELETE FROM "role_permissions" WHERE "permission_id" IN (
         SELECT "id" FROM "permissions" WHERE "resource" = ANY($1::text[])
       )`,
      [ScopePermissionsToAccountTypes1775515000000.RETIRED],
    );

    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = ANY($1::text[])`, [
      ScopePermissionsToAccountTypes1775515000000.RETIRED,
    ]);

    // Grants an organization was never entitled to. They opened nothing, but they are what
    // the role editor counts, so a company Owner reads "77 of 77" over pages it has none of.
    // Template roles (organization_id IS NULL) are left whole: every organization is copied
    // from them, and the copy is what gets filtered.
    const removed: unknown[] = await queryRunner.query(`
      DELETE FROM "role_permissions" rp
      USING "permissions" p, "roles" r, "organizations" o
      WHERE rp."permission_id" = p."id"
        AND rp."role_id" = r."id"
        AND r."organization_id" = o."id"
        AND jsonb_array_length(p."applies_to_account_types") > 0
        AND NOT p."applies_to_account_types" @> to_jsonb(o."account_type"::text)
      RETURNING rp."id"
    `);

    console.log(
      `[ScopePermissionsToAccountTypes] Removed ${removed?.length ?? 0} grants that did not apply to their organization's account type`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The retired permissions and the grants removed above are not restored: nothing reads
    // them, and re-inserting grants would hand back access this migration found invalid.
    await queryRunner.query(`ALTER TABLE "permissions" DROP COLUMN "applies_to_account_types"`);
  }
}
