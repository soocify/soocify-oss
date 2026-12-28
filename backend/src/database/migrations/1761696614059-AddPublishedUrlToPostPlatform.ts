import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddPublishedUrlToPostPlatform1761696614059 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumn(
      'post_platforms',
      new TableColumn({
        name: 'published_url',
        type: 'text',
        isNullable: true,
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('post_platforms', 'published_url');
  }
}
