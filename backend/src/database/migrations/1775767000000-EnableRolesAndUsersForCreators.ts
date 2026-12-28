import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Creator accounts can invite team members, so their admins get the Roles page too.
 *
 * An earlier migration took Users, Roles and Billing out of a creator's menu on the
 * footing that a creator is one person. Users was later restored for creators because the
 * Creator plans carry a user limit, but Roles was not, so a creator's admin could invite
 * people and give them one of the four built-in roles, and could neither edit those nor
 * make a custom one. The permissions behind both pages were scoped the same way, which
 * meant the role editor never offered `roles:*` or `users:*` to a creator's roles.
 *
 * Only what is missing is added. Existing creator organizations need no grant backfill:
 * their Owner and Administrator roles already hold every roles:* and users:* permission.
 */
export class EnableRolesAndUsersForCreators1775767000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // The menu entry (and the settings rail entry that follows it).
        await queryRunner.query(`
            UPDATE "sidebar_items"
            SET "allowed_account_types" = "allowed_account_types" || '["creator"]'::jsonb
            WHERE "path" = '/roles'
              AND NOT ("allowed_account_types" @> '["creator"]'::jsonb)
        `);

        // The permissions the role editor offers to a creator's roles.
        await queryRunner.query(`
            UPDATE "permissions"
            SET "applies_to_account_types" = "applies_to_account_types" || '["creator"]'::jsonb
            WHERE "resource" IN ('roles', 'users')
              AND NOT ("applies_to_account_types" @> '["creator"]'::jsonb)
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "sidebar_items"
            SET "allowed_account_types" = (
                SELECT COALESCE(jsonb_agg(value), '[]'::jsonb)
                FROM jsonb_array_elements("allowed_account_types") AS value
                WHERE value <> '"creator"'::jsonb
            )
            WHERE "path" = '/roles'
        `);
        await queryRunner.query(`
            UPDATE "permissions"
            SET "applies_to_account_types" = (
                SELECT COALESCE(jsonb_agg(value), '[]'::jsonb)
                FROM jsonb_array_elements("applies_to_account_types") AS value
                WHERE value <> '"creator"'::jsonb
            )
            WHERE "resource" IN ('roles', 'users')
        `);
    }

}
