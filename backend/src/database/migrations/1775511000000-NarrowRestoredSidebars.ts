import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Obsolete: this trimmed an over-grant in `role_sidebar_items`, and that table no
 * longer exists — SidebarFromPermissionsOnly replaced per-role sidebar rows with
 * visibility derived from each item's required permission.
 *
 * Kept as a no-op so databases that already ran it keep a matching ledger entry,
 * and skipped where the table is gone.
 */
export class NarrowRestoredSidebars1775511000000 implements MigrationInterface {
  name = 'NarrowRestoredSidebars1775511000000';

  public async up(_queryRunner: QueryRunner): Promise<void> {
    // Nothing to do: sidebar visibility is a permission now.
  }

  public async down(): Promise<void> {
    // Nothing was done.
  }
}
