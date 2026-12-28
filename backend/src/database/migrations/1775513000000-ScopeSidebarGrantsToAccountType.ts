import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drop sidebar grants an organization's account type does not have.
 *
 * Granting every item to admin roles handed a company Clients, Campaigns,
 * Approvals and the platform's Legal Documents. The sidebar filters those out
 * when it renders, so nobody saw them — but the role editor listed them as
 * ticked boxes, which reads as "your company has a Clients page" when it does
 * not.
 *
 * The rule here is the one the sidebar itself uses: an item with no account types
 * listed is offered to everyone, otherwise the organization's type has to be in
 * the list.
 */
export class ScopeSidebarGrantsToAccountType1775513000000 implements MigrationInterface {
  name = 'ScopeSidebarGrantsToAccountType1775513000000';

  public async up(queryRunner: QueryRunner): Promise<void> {

    await queryRunner.query(`
      DELETE FROM "user_sidebar_access" ua
      USING "sidebar_items" si, "users" u, "organizations" o
      WHERE si."id" = ua."sidebar_item_id"
        AND u."id" = ua."user_id"
        AND o."id" = u."organization_id"
        AND jsonb_array_length(si."allowed_account_types") > 0
        AND NOT si."allowed_account_types" @> to_jsonb(o."account_type"::text)
    `);
  }

  public async down(): Promise<void> {
    // Nothing to restore: these grants pointed at pages the organization has not got.
  }
}
