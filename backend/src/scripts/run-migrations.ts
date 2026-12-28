import AppDataSource from '../database/data-source';

/**
 * Run pending migrations, then exit.
 *
 * A compiled entry point rather than the `migration:run` script, because that one
 * goes through ts-node and the runtime image has no dev dependencies. Deploys
 * call this before starting the new container.
 *
 * Exits non-zero on failure so the deploy stops: a half-migrated database serving
 * new code is worse than a deploy that did not happen.
 */
async function main(): Promise<void> {
  await AppDataSource.initialize();

  try {
    const applied = await AppDataSource.runMigrations();

    if (applied.length === 0) {
      console.log('No pending migrations.');
    } else {
      for (const migration of applied) {
        console.log(`Applied ${migration.name}`);
      }
    }
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((error) => {
  console.error('Migration failed:', error?.message || error);
  process.exit(1);
});
