import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddLastAttemptAtAndRetryCountToPostPlatform1761696614060 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Add last_attempt_at column
    await queryRunner.addColumn(
      'post_platforms',
      new TableColumn({
        name: 'last_attempt_at',
        type: 'timestamptz',
        isNullable: true,
      }),
    );

    // Add retry_count column
    await queryRunner.addColumn(
      'post_platforms',
      new TableColumn({
        name: 'retry_count',
        type: 'integer',
        default: 0,
        isNullable: false,
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('post_platforms', 'last_attempt_at');
    await queryRunner.dropColumn('post_platforms', 'retry_count');
  }
}
