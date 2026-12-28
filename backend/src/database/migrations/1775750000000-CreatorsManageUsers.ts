import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Creator workspaces get the Users page.
 *
 * A creator can bring people in to share the workload, the same way a company does:
 * an existing account accepts with its own login, a new address signs up on
 * accepting. How many is the plan's `maxUsers`, which the invite already enforces
 * (InvitationsService.invite → checkUserLimit, counting pending invitations).
 *
 * The page was only closed by `allowed_account_types`, which also drives the
 * Settings menu and the page guard, so adding 'creator' here opens all three.
 */
export class CreatorsManageUsers1775750000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "sidebar_items"
            SET "allowed_account_types" = "allowed_account_types" || '["creator"]'::jsonb
            WHERE "path" = '/users'
              AND NOT ("allowed_account_types" ? 'creator')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "sidebar_items"
            SET "allowed_account_types" = "allowed_account_types" - 'creator'
            WHERE "path" = '/users'
        `);
    }

}
