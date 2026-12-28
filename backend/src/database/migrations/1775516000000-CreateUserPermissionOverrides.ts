import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-person adjustments on top of a role.
 *
 * Two people can hold the same role and still need to differ — one manager who may
 * also see billing, one editor who may not export analytics — without inventing a
 * near-duplicate role for each exception. The "Manage Permissions" dialog has offered
 * exactly this since before I touched it, but nothing was stored: saving logged the
 * ids and returned them, so every tick was discarded on close.
 *
 * An override records a decision, not a copy of the role. is_granted true adds a
 * permission the role does not carry; false takes one away that it does. Anything not
 * listed here still follows the role, so editing the role continues to move everybody
 * who has not been given an explicit exception — which is the point of having roles.
 *
 * Scoped per organization, like membership: the same account can be an administrator
 * in their own workspace and an editor somewhere else, and an exception made in one
 * has no business following them into the other.
 */
export class CreateUserPermissionOverrides1775516000000 implements MigrationInterface {
  name = 'CreateUserPermissionOverrides1775516000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "user_permissions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "permission_id" uuid NOT NULL,
        "is_granted" boolean NOT NULL,
        "granted_by_user_id" uuid,
        "reason" text,
        CONSTRAINT "PK_user_permissions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_user_permissions_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_permissions_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_permissions_permission" FOREIGN KEY ("permission_id")
          REFERENCES "permissions"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_permissions_granted_by" FOREIGN KEY ("granted_by_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "user_permissions"."is_granted" IS
        'true adds a permission the role lacks; false removes one the role has. Absent means follow the role.'
    `);

    // One decision per permission per person per organization. Two rows disagreeing
    // about the same permission would make access depend on row order.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_user_permissions_unique"
        ON "user_permissions" ("user_id", "organization_id", "permission_id")
    `);

    // Every request that checks access reads by this pair.
    await queryRunner.query(`
      CREATE INDEX "idx_user_permissions_lookup"
        ON "user_permissions" ("user_id", "organization_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_permissions"`);
  }
}
