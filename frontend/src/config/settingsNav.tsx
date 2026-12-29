import React from 'react';
import { eeSettingsGroups } from '@/ee-slots';
import {
  Timeline as TimelineIcon,
  Person as PersonIcon,
  Notifications as NotificationsIcon,
  Security as SecurityIcon,
  Palette as PaletteIcon,
  Business as BusinessIcon,
  FactCheck as ApprovalIcon,
  Badge as BadgeIcon,
  ManageAccounts as ManageAccountsIcon,
  Category as CategoryIcon,
  RssFeed as RssIcon,
  Link as LinkIcon,
  Code as CodeIcon,
  Extension as IntegrationsIcon,
  HelpOutline as HelpOutlineIcon,
  People as PeopleIcon,
  Leaderboard as CompetitorsIcon,
  History as HistoryIcon,
} from '@/components/icons';

export interface SettingsNavItem {
  /** Panel key inside /settings, or the identity of a page of its own. */
  key: string;
  label: string;
  icon?: React.ReactNode;
  /** Present when the entry is a page rather than a panel. */
  path?: string;
}

export interface SettingsNavGroup {
  heading: string;
  items: SettingsNavItem[];
}

/**
 * The settings rail, shared by /settings and by every page it links to.
 *
 * Defined once and outside both, because the rail has to survive the navigation: a
 * reader who opens Categories from Settings is still in Settings, and the sidebar
 * disappearing under them is what made it feel like being thrown out.
 */
export function settingsNavGroups(options: {
  showOrganization: boolean;
  showApprovals: boolean;
  /** Workspace admins: what everyone did in this workspace. */
  showTeamActivity?: boolean;
}): SettingsNavGroup[] {
  return [
    {
      heading: 'Account',
      items: [
        { key: 'profile', label: 'Profile', icon: <PersonIcon fontSize="small" /> },
        { key: 'notifications', label: 'Notifications', icon: <NotificationsIcon fontSize="small" /> },
        { key: 'security', label: 'Security', icon: <SecurityIcon fontSize="small" /> },
        { key: 'activity', label: 'Activity', icon: <HistoryIcon fontSize="small" /> },
        { key: 'appearance', label: 'Appearance', icon: <PaletteIcon fontSize="small" /> },
      ],
    },
    {
      heading: 'Organization',
      items: [
        ...(options.showOrganization
          ? [
              { key: 'organization', label: 'Organization', icon: <BusinessIcon fontSize="small" /> },
              {
                key: 'ai-providers',
                label: 'AI Providers',
                icon: (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z" />
                  </svg>
                ),
              },
            ]
          : []),
        ...(options.showApprovals
          ? [{ key: 'approvals', label: 'Approvals', icon: <ApprovalIcon fontSize="small" /> }]
          : []),
        { key: 'roles', label: 'Roles & permissions', icon: <BadgeIcon fontSize="small" />, path: '/roles' },
        { key: 'social', label: 'Social accounts', icon: <ManageAccountsIcon fontSize="small" />, path: '/social-accounts' },
        { key: 'users', label: 'Users', icon: <PeopleIcon fontSize="small" />, path: '/users' },
        ...(options.showTeamActivity
          ? [{ key: 'team-activity', label: 'Team activity', icon: <TimelineIcon fontSize="small" />, path: '/team-activity' }]
          : []),
      ],
    },
    {
      heading: 'Features',
      items: [
        { key: 'categories', label: 'Categories', icon: <CategoryIcon fontSize="small" />, path: '/categories' },
        { key: 'sources', label: 'RSS feeds', icon: <RssIcon fontSize="small" />, path: '/sources' },
        { key: 'links', label: 'Links', icon: <LinkIcon fontSize="small" />, path: '/links' },
        // Temporarily hidden — re-enable when Competitors is activated.
        // { key: 'competitors', label: 'Competitors', icon: <CompetitorsIcon fontSize="small" />, path: '/competitors' },
      ],
    },
    {
      heading: 'Other',
      items: [
        // Sits above Developer because it is the way in for most people: the
        // integrations page explains what to connect, and sends you to API keys when
        // a particular one needs one.
        { key: 'integrations', label: 'Integrations', icon: <IntegrationsIcon fontSize="small" />, path: '/apps' },
        { key: 'developer', label: 'Developer / API', icon: <CodeIcon fontSize="small" />, path: '/developer' },
        { key: 'help', label: 'Help & support', icon: <HelpOutlineIcon fontSize="small" />, path: '/help' },
      ],
    },
  ];
}

/** Every page that belongs to Settings, and therefore keeps the settings rail. */
export const SETTINGS_PATHS = [
  '/settings',
  '/users',
  '/team-activity',
  '/competitors',
  '/roles',
  '/social-accounts',
  '/categories',
  '/sources',
  '/links',
  '/apps',
  '/developer',
  '/help',
];

/**
 * Paths that own the settings rail only at the top level.
 *
 * /social-accounts is the list of connected accounts and belongs to Settings, but
 * /social-accounts/<id> is a channel's own page — a place to work, not to configure —
 * and it keeps the app sidebar.
 */
const EXACT_ONLY = ['/social-accounts'];

/**
 * Pages that live under Settings without a rail entry of their own, and the entry
 * that should stay lit while they are open.
 */
export const SETTINGS_PATH_ALIASES: Record<string, string> = {};

export function isSettingsPath(pathname: string): boolean {
  const extraPaths = eeSettingsGroups
    .flatMap((group) => group.items)
    .map((item) => item.path)
    .filter((p): p is string => Boolean(p));
  return [...SETTINGS_PATHS, ...extraPaths].some((path) =>
    EXACT_ONLY.includes(path) ? pathname === path : pathname === path || pathname.startsWith(`${path}/`),
  );
}
