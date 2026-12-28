import { AppDataSource } from '../src/data-source';

(async () => {
  await AppDataSource.initialize();

  for (const table of ['competitor_accounts', 'competitor_snapshots', 'competitor_posts']) {
    const cols = await AppDataSource.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`,
      [table],
    );
    console.log(`RESULT ${table} (${cols.length} cols): ${cols.map((c: any) => c.column_name).join(', ')}`);
  }

  const idx = await AppDataSource.query(
    `SELECT indexname FROM pg_indexes WHERE tablename LIKE 'competitor%' ORDER BY indexname`,
  );
  console.log('RESULT indexes: ' + idx.map((i: any) => i.indexname).join(', '));

  const v = await AppDataSource.query('SHOW server_version');
  console.log('RESULT postgres: ' + v[0].server_version);

  await AppDataSource.destroy();
  process.exit(0);
})();
