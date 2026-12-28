import { DataSource } from 'typeorm';
import { SidebarItem } from '../../modules/permissions/entities/sidebar-item.entity';
import { AccountType, UserRole } from '../../common/enums';

/**
 * Register Competitor Analysis in the sidebar permission set.
 *
 * The menu itself is defined in the frontend, but non-admin users are filtered against
 * these rows — without one, everyone below admin would have the page hidden even though
 * the route works.
 *
 * Company accounts only: an agency's competitors belong to a client's brand rather than
 * to the agency, and that is a different feature.
 */
export async function seedCompetitorSidebar(dataSource: DataSource) {
  const repository = dataSource.getRepository(SidebarItem);

  const existing = await repository.findOne({ where: { path: '/competitors' } });
  if (existing) {
    console.log('  • Competitors sidebar item already exists — left unchanged');
    return;
  }

  await repository.save(
    repository.create({
      label: 'Competitors',
      path: '/competitors',
      iconName: 'Leaderboard',
      // Just after Analytics (40), which it sits beside conceptually.
      sortOrder: 45,
      isVisible: true,
      isDivider: false,
      allowedAccountTypes: [AccountType.PLATFORM, AccountType.COMPANY],
      allowedRoles: [
        UserRole.SUPER_ADMIN,
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.CONTENT_CREATOR,
        UserRole.VIEWER,
      ],
      requiredPermission: 'analytics:read',
    }),
  );

  console.log('  ✓ Created Competitors sidebar item');
}

// If running directly as a script
if (require.main === module) {
  (async () => {
    const AppDataSource = (await import('../data-source')).default;

    if (!AppDataSource.isInitialized) {
      await AppDataSource.initialize();
    }

    await seedCompetitorSidebar(AppDataSource);
    await AppDataSource.destroy();
    process.exit(0);
  })();
}
