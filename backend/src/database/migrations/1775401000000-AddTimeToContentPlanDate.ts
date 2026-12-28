import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give content plans a time of day.
 *
 * planned_date was a bare `date`, so every plan effectively sat at midnight. Recurring
 * plans are expanded from this value, which meant "post daily at 9am" could not be
 * expressed — and the two-hour reminder in ContentPlanNotificationService measured hours
 * against midnight rather than the intended posting time, firing at the wrong moment.
 *
 * Existing rows become midnight of the day they already held, so nothing moves.
 */
export class AddTimeToContentPlanDate1775401000000 implements MigrationInterface {
  name = 'AddTimeToContentPlanDate1775401000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "content_plans" ALTER COLUMN "planned_date" TYPE TIMESTAMP WITH TIME ZONE USING "planned_date"::timestamptz`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Reverting discards the time of day, which cannot be recovered.
    await queryRunner.query(
      `ALTER TABLE "content_plans" ALTER COLUMN "planned_date" TYPE date USING "planned_date"::date`,
    );
  }
}
