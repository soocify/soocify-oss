import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Add soft delete column to users table.
 * This allows users to be marked as deleted while preserving referential integrity
 * and audit history.
 */
export class AddIsDeletedToUsers1775740000000 implements MigrationInterface {
  name = 'AddIsDeletedToUsers1775740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumn(
      'users',
      new TableColumn({
        name: 'is_deleted',
        type: 'boolean',
        default: false,
        isNullable: false,
      }),
    );

    // Add index for soft delete queries
    await queryRunner.query(
      `CREATE INDEX "idx_users_is_deleted" ON "users" ("is_deleted")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropIndex('users', 'idx_users_is_deleted');
    await queryRunner.dropColumn('users', 'is_deleted');
  }
}
