import { MigrationInterface, QueryRunner } from "typeorm";

export class AddPlatformTypesToSocialAccountsEnum1775340000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // New channels: Threads, Bluesky, Mastodon, Pinterest, Google Business Profile.
        // ALTER TYPE ... ADD VALUE cannot run inside a transaction block on older
        // PostgreSQL, so each value is added independently and idempotently.
        const values = ['threads', 'bluesky', 'mastodon', 'pinterest', 'google_business'];

        for (const value of values) {
            await queryRunner.query(
                `ALTER TYPE "public"."social_accounts_platform_enum" ADD VALUE IF NOT EXISTS '${value}'`,
            );
        }
    }

    public async down(): Promise<void> {
        // PostgreSQL cannot drop a value from an enum without recreating the type.
        // Left as a no-op, matching the other enum migrations in this project.
    }

}
