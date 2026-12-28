import { MigrationInterface, QueryRunner } from 'typeorm';

export class UpdatePostPlatformForeignKey1761696614057 implements MigrationInterface {
  name = 'UpdatePostPlatformForeignKey1761696614057';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Drop the existing foreign key constraint
    await queryRunner.query(
      `ALTER TABLE "post_platforms" DROP CONSTRAINT IF EXISTS "FK_45b4e8d74c27b579a1f7a4bae87"`
    );

    // Make socialAccountId nullable
    await queryRunner.query(
      `ALTER TABLE "post_platforms" ALTER COLUMN "social_account_id" DROP NOT NULL`
    );

    // Add the new foreign key constraint with ON DELETE SET NULL
    await queryRunner.query(
      `ALTER TABLE "post_platforms"
       ADD CONSTRAINT "FK_45b4e8d74c27b579a1f7a4bae87"
       FOREIGN KEY ("social_account_id")
       REFERENCES "social_accounts"("id")
       ON DELETE SET NULL
       ON UPDATE NO ACTION`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Drop the new foreign key constraint
    await queryRunner.query(
      `ALTER TABLE "post_platforms" DROP CONSTRAINT IF EXISTS "FK_45b4e8d74c27b579a1f7a4bae87"`
    );

    // Make socialAccountId NOT NULL again
    await queryRunner.query(
      `ALTER TABLE "post_platforms" ALTER COLUMN "social_account_id" SET NOT NULL`
    );

    // Add back the original foreign key constraint
    await queryRunner.query(
      `ALTER TABLE "post_platforms"
       ADD CONSTRAINT "FK_45b4e8d74c27b579a1f7a4bae87"
       FOREIGN KEY ("social_account_id")
       REFERENCES "social_accounts"("id")
       ON DELETE NO ACTION
       ON UPDATE NO ACTION`
    );
  }
}
