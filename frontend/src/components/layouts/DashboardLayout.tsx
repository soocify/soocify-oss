'use client';

import React, { useState, useEffect, Fragment, useCallback, useMemo, Suspense } from 'react';
import { AccountType, OrganizationMembership } from '@/types/auth';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import {
  Avatar,
  Badge,
  Button,
  IconButton,
  Loading,
  MenuDivider,
  MenuItem as MenuRow,
  Modal,
  Tooltip,
} from '@/components/ui';
import { useIsMobile } from '@/hooks/useIsMobile';
import {
  Menu as MenuIcon,
  Add as AddIcon,
  Check as CheckIcon,
  ChevronRight as ChevronRightIcon,
  LightbulbOutlined as LightbulbIcon,
  MenuBook as MenuBookIcon,
  ExpandMore as ExpandMoreIcon,
  Dashboard as DashboardIcon,
  PostAdd as PostAddIcon,
  Schedule as ScheduleIcon,
  Analytics as AnalyticsIcon,
  AccountCircle as AccountIcon,
  Settings as SettingsIcon,
  Logout as LogoutIcon,
  Notifications as NotificationsIcon,
  HelpOutline as HelpOutlineIcon,
  CalendarToday as CalendarIcon,
  CreditCard as BillingIcon,
  Business as BusinessIcon,
  Approval as ApprovalIcon,
  // SocialAccounts as SocialAccountsIcon,
  ManageAccounts as ManageAccountsIcon,
  People as PeopleIcon,
  Badge as BadgeIcon,
  Link as LinkIcon,
  Leaderboard as CompetitorsIcon,
  Forum as ForumIcon,
  Category as CategoryIcon,
  RssFeed as RssIcon,
  Code as CodeIcon,
  Extension as ExtensionIcon,
  Palette as PaletteIcon,
  Campaign as AdvocacyIcon,
} from '@/components/icons';
import {
  getUser,
  signOut,
  saveSession,
  signedOutUrl,
  saveOrganizations,
} from '@/services/auth';
import api from '@/services/api';
import { useQueryClient } from '@tanstack/react-query';
import { AI_CREDITS_KEY, useAiCredits, useStorageUsage } from '@/hooks/useAiCredits';
import { fetchOrganization } from '@/services/identity';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { MegaphoneIcon } from '@/components/icons/UiIcons';
import {
  Campaign as HireIcon,
  Groups as CreatorsIcon,
  Handshake as EngagementIcon,
  TravelExplore as FindWorkIcon,
  AutoAwesome as AiIcon,
  PhotoLibrary as MediaIcon,
} from '@/components/icons';
import SettingsSidebar from './SettingsSidebar';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { useMyOrganizations, useSocialAccounts } from '@/hooks/useQueries';
import { settingsNavGroups, isSettingsPath, SETTINGS_PATH_ALIASES } from '@/config/settingsNav';
import { PLATFORMS } from '@/config/platforms';
import { usePermissions } from '@/hooks/usePermissions';
import { useTrialCheck } from '@/hooks/useTrialCheck';
import { getTrialStatus } from '@/utils/trialUtils';
import TrialStatusBanner from '@/components/TrialStatusBanner';
import PageAccessGuard from '@/components/guards/PageAccessGuard';
import { useHelp } from '@/components/help/HelpProvider';
import ApprovalStatusBanner from '@/components/ApprovalStatusBanner';
import InactivityLogout from '@/components/InactivityLogout';
import ThemeToggle from '@/components/ThemeToggle';
import OrganizationSwitcher from '@/components/OrganizationSwitcher';
import SwitchingOverlay from '@/components/SwitchingOverlay';
import toast from '@/utils/toast';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { BuyAiCreditsModal, type AiCreditBalance } from '@/components/ai/BuyAiCreditsModal';
import { DashboardSidebar, SidebarClient } from './DashboardSidebar';
import { useOrgChanged } from '@/hooks/useOrgChanged';
import { eeSettingsGroups, eeSidebarSlots } from '@/ee-slots';

/**
 * How the sidebar is grouped.
 *
 * A flat list of sixteen entries is a wall — everything looks equally important and
 * the daily work (posts, calendar, inbox) sits level with Roles and Developer. The
 * everyday pages stay open at the top; setup pages fold away under "Manage", which
 * is where people look once, not every day.
 */
const PRIMARY_PAGES = [
  'dashboard',
  'clients',
  'posts',
  'ai-studio',
  'media',
  'calendar',
  'inbox',
  'analytics',
  'ads',
  'advocacy',
  // Hiring a creator, and being hired. Everyday work rather than setup, so they
  // sit in the sidebar and not behind Settings.
  'find-work',
  'creators',
  'briefs',
  'engagements',
];
/**
 * Nothing sits in a second sidebar group any more.
 *
 * Categories, RSS feeds and Links moved into Settings > Features: they are configured
 * once and then left alone, which is not what the everyday sidebar is for.
 */
const CONTENT_PAGES: string[] = [];
const MARKETPLACE_PAGES = ['creators', 'briefs', 'engagements'];
/** Reachable from the account menu instead, so the list does not carry them twice. */
const ACCOUNT_MENU_PAGES = ['help'];

/** The first path segment, which is how every group above is keyed. */
function pageKeyOf(path: string): string {
  return path.replace(/^\//, '').split('/')[0];
}

const drawerWidth = 248;

/**
 * Pages that live in the sidebar, and so are subject to the same access rules
 * as the menu entry that points at them. Anything outside this set (the
 * dashboard itself, /subscribe) is reachable by every signed-in member and is
 * deliberately not listed.
 */
/**
 * Which guide the help button opens, by page. A page with no entry opens the
 * list instead — better than guessing at a guide that does not fit.
 */
const HELP_TOPIC_BY_PAGE: Record<string, string> = {
  dashboard: 'getting-started',
  posts: 'creating-posts',
  calendar: 'scheduling',
  categories: 'categories-queue',
  sources: 'sources',
  links: 'links',
  inbox: 'inbox',
  analytics: 'analytics',
  competitors: 'competitors',
  'social-accounts': 'connecting-accounts',
  users: 'team-roles',
  roles: 'team-roles',
  settings: 'approvals',
  billing: 'billing',
  subscribe: 'billing',
};

const GUARDED_PAGES = new Set([
  'posts',
  'calendar',
  'analytics',
  'competitors',
  'social-accounts',
  'users',
  'roles',
  'billing',
  'settings',
  'clients',
  'campaigns',
  'approvals',
  'admin',
  'inbox',
  'categories',
  'links',
  'sources',
  'developer',
  'apps',
  'branding',
  'find-work',
  'creators',
  'briefs',
  'engagements',
  'advocacy',
]);

interface DashboardLayoutProps {
  children: React.ReactNode;
  /**
   * Replaces the app navigation in the drawer.
   *
   * Settings uses it to show its own rail: it is a place you go into and come back
   * out of, and two competing lists on screen at once is worse than one.
   */
  sidebar?: React.ReactNode;
}

// Define a type for menu items
interface MenuItem {
  text: string;
  icon: React.ReactNode | null;
  path: string;
  section?: string; // Make section optional
}

// Company menu items
const companyMenuItems: MenuItem[] = [
  { text: 'Dashboard', icon: <DashboardIcon />, path: '/dashboard' },
  { text: 'Posts', icon: <PostAddIcon />, path: '/posts' },
  { text: 'AI Studio', icon: <AiIcon />, path: '/ai-studio' },
  { text: 'Media', icon: <MediaIcon />, path: '/media' },
  { text: 'Calendar', icon: <CalendarIcon />, path: '/calendar' },
  { text: 'Categories', icon: <CategoryIcon />, path: '/categories' },
  { text: 'Sources', icon: <RssIcon />, path: '/sources' },
  { text: 'Links', icon: <LinkIcon />, path: '/links' },
  { text: 'Inbox', icon: <ForumIcon />, path: '/inbox' },
  { text: 'Analytics', icon: <AnalyticsIcon />, path: '/analytics' },
  { text: 'Ads', icon: <MegaphoneIcon />, path: '/ads' },
  // Temporarily hidden — re-enable when Competitors is activated.
  // { text: 'Competitors', icon: <CompetitorsIcon />, path: '/competitors' },
  { text: 'Social Accounts', icon: <ManageAccountsIcon />, path: '/social-accounts' },
  { text: 'Users', icon: <ManageAccountsIcon />, path: '/users' },
  { text: 'Roles', icon: <BadgeIcon />, path: '/roles' },
  { text: 'Branding', icon: <PaletteIcon />, path: '/branding' },
  { text: 'Developer', icon: <CodeIcon />, path: '/developer' },
  { text: 'Integrations', icon: <ExtensionIcon />, path: '/apps' },
  { text: 'Settings', icon: <SettingsIcon />, path: '/settings' },
  // Last on purpose: help is looked for when something else has already gone
  // wrong, so it belongs at the bottom rather than competing with the work.
  { text: 'Help', icon: <HelpOutlineIcon />, path: '/help' },
];

/**
 * Agency menu: everything a company account has, plus the client-facing extras.
 *
 * It used to be a shorter, separate list, which meant an agency had no Competitors, no
 * Social Accounts, no Users and no Roles — features they have and pay for, simply not
 * linked. Anything an agency does *additionally* is added here rather than the company
 * list being trimmed for them.
 */
const agencyMenuItems: MenuItem[] = [
  { text: 'Dashboard', icon: <DashboardIcon />, path: '/dashboard' },
  { text: 'Clients', icon: <BusinessIcon />, path: '/clients' },
  { text: 'Posts', icon: <PostAddIcon />, path: '/posts' },
  { text: 'AI Studio', icon: <AiIcon />, path: '/ai-studio' },
  { text: 'Media', icon: <MediaIcon />, path: '/media' },
  { text: 'Calendar', icon: <CalendarIcon />, path: '/calendar' },
  { text: 'Categories', icon: <CategoryIcon />, path: '/categories' },
  { text: 'Sources', icon: <RssIcon />, path: '/sources' },
  { text: 'Links', icon: <LinkIcon />, path: '/links' },
  // Approvals live under Posts; /approvals has no page.
  { text: 'Approvals', icon: <ApprovalIcon />, path: '/posts/approvals' },
  { text: 'Analytics', icon: <AnalyticsIcon />, path: '/analytics' },
  { text: 'Ads', icon: <MegaphoneIcon />, path: '/ads' },
  // Temporarily hidden — re-enable when Competitors is activated.
  // { text: 'Competitors', icon: <CompetitorsIcon />, path: '/competitors' },
  { text: 'Social Accounts', icon: <ManageAccountsIcon />, path: '/social-accounts' },
  { text: 'Users', icon: <ManageAccountsIcon />, path: '/users' },
  { text: 'Roles', icon: <BadgeIcon />, path: '/roles' },
  { text: 'Branding', icon: <PaletteIcon />, path: '/branding' },
  { text: 'Developer', icon: <CodeIcon />, path: '/developer' },
  { text: 'Integrations', icon: <ExtensionIcon />, path: '/apps' },
  { text: 'Settings', icon: <SettingsIcon />, path: '/settings' },
  // Last on purpose: help is looked for when something else has already gone
  // wrong, so it belongs at the bottom rather than competing with the work.
  { text: 'Help', icon: <HelpOutlineIcon />, path: '/help' },
];

/**
 * Creator menu: the company list without the parts a one-person workspace has no
 * use for, and with the two pages only a creator sees — the work on offer, and
 * what they have agreed to do.
 */
const creatorMenuItems: MenuItem[] = [
  { text: 'Dashboard', icon: <DashboardIcon />, path: '/dashboard' },
  { text: 'Posts', icon: <PostAddIcon />, path: '/posts' },
  { text: 'AI Studio', icon: <AiIcon />, path: '/ai-studio' },
  { text: 'Media', icon: <MediaIcon />, path: '/media' },
  { text: 'Calendar', icon: <CalendarIcon />, path: '/calendar' },
  { text: 'Categories', icon: <CategoryIcon />, path: '/categories' },
  { text: 'Sources', icon: <RssIcon />, path: '/sources' },
  { text: 'Links', icon: <LinkIcon />, path: '/links' },
  { text: 'Inbox', icon: <ForumIcon />, path: '/inbox' },
  { text: 'Analytics', icon: <AnalyticsIcon />, path: '/analytics' },
  { text: 'Ads', icon: <MegaphoneIcon />, path: '/ads' },
  { text: 'Social Accounts', icon: <ManageAccountsIcon />, path: '/social-accounts' },
  { text: 'Developer', icon: <CodeIcon />, path: '/developer' },
  { text: 'Integrations', icon: <ExtensionIcon />, path: '/apps' },
  { text: 'Settings', icon: <SettingsIcon />, path: '/settings' },
  { text: 'Help', icon: <HelpOutlineIcon />, path: '/help' },
];

// Admin menu items - full access to everything
const adminMenuItems: MenuItem[] = [
  { text: 'Dashboard', icon: <DashboardIcon />, path: '/dashboard', section: 'main' },
  { text: 'Posts', icon: <PostAddIcon />, path: '/posts', section: 'main' },
  { text: 'AI Studio', icon: <AiIcon />, path: '/ai-studio', section: 'main' },
  { text: 'Media', icon: <MediaIcon />, path: '/media', section: 'main' },
  { text: 'Calendar', icon: <CalendarIcon />, path: '/calendar', section: 'main' },
  { text: 'Categories', icon: <CategoryIcon />, path: '/categories', section: 'main' },
  { text: 'Sources', icon: <RssIcon />, path: '/sources', section: 'main' },
  { text: 'Links', icon: <LinkIcon />, path: '/links', section: 'main' },
  { text: 'Analytics', icon: <AnalyticsIcon />, path: '/analytics', section: 'main' },
  { text: 'Ads', icon: <MegaphoneIcon />, path: '/ads', section: 'main' },
  // Temporarily hidden — re-enable when Competitors is activated.
  // { text: 'Competitors', icon: <CompetitorsIcon />, path: '/competitors', section: 'main' },
  { text: 'Social Accounts', icon: <AccountIcon />, path: '/social-accounts', section: 'main' },
  // Admin Section
  { text: 'divider', icon: null, path: '', section: 'divider' },
  { text: 'Users', icon: <ManageAccountsIcon />, path: '/users', section: 'admin' },
  // The organization's own roles page: /admin/roles only edits the enum-keyed
  // permission defaults and cannot create a role, which is what agencies need.
  { text: 'Roles', icon: <BadgeIcon />, path: '/roles', section: 'admin' },
  // Organization Section
  { text: 'divider2', icon: null, path: '', section: 'divider' },
  { text: 'Clients', icon: <BusinessIcon />, path: '/clients', section: 'org' },
  { text: 'Branding', icon: <PaletteIcon />, path: '/branding', section: 'org' },
  { text: 'Developer', icon: <CodeIcon />, path: '/developer', section: 'org' },
  { text: 'Integrations', icon: <ExtensionIcon />, path: '/apps', section: 'org' },
  { text: 'Settings', icon: <SettingsIcon />, path: '/settings', section: 'org' },
  { text: 'Help', icon: <HelpOutlineIcon />, path: '/help', section: 'org' },
];

/**
 * The plan's name, for the header chip and the sidebar footer.
 *
 * Both used to read `subscriptionStatus`, which holds the subscription's *state*
 * — 'trial', 'active', 'expired' — not the plan. So an organization on Free that
 * had paid nothing read "Active plan", and one on Starter read "Trial plan". The
 * plan lives in `selectedPlan`.
 */
function planLabel(org: any): string {
  const name = org?.selectedPlan || (org?.subscriptionStatus === 'trial' ? 'Trial' : 'Free');
  return String(name)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The account type the shell builds its menu for. A creator workspace is a
 * one-person company as far as the shell is concerned; leaving it out once left
 * the layout stuck on "Loading application data…".
 */
function shellAccountType(raw?: string | null): 'company' | 'agency' | 'platform' | 'creator' | null {
  const type = (raw || '').toLowerCase();
  return type === 'agency' || type === 'platform' || type === 'company' || type === 'creator' ? type : null;
}

export default function DashboardLayout({ children, sidebar }: DashboardLayoutProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isMobile = useIsMobile('(max-width: 1023px)');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [accountType, setAccountType] = useState<'company' | 'agency' | 'platform' | 'creator' | null>('company');
  // Read from the server rather than the cached user, so the review banner
  // appears on every page and disappears as soon as the account is approved.
  const [approvalStatus, setApprovalStatus] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string | null>(null);
  const [organizationName, setOrganizationName] = useState<string>('');
  const [currentClient, setCurrentClient] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string>('viewer');
  const [trialDaysRemaining, setTrialDaysRemaining] = useState<number | null>(null);
  const [isOnTrial, setIsOnTrial] = useState(false);
  const [subscriptionPlan, setSubscriptionPlan] = useState<string>('');
  const [subscriptionExpired, setSubscriptionExpired] = useState(false);
  /** Connected social accounts, listed in the sidebar. */
  // isSuccess, not isFetched: a saved copy counts as loaded, so the list draws at once.
  const { data: socialAccounts = [], isSuccess: accountsLoaded } = useSocialAccounts() as {
    data: Array<{ id: string; platform: string; accountName: string; profileImageUrl?: string; clientId?: string | null; needsReconnect?: boolean; isOverPlanLimit?: boolean }>;
    isSuccess: boolean;
  };
  const [rawClients, setRawClients] = useState<Array<{ id: string; name: string; companyName?: string; logoUrl?: string | null; isActive?: boolean; socialAccounts?: any[] }>>([]);
  const [clientsLoaded, setClientsLoaded] = useState(false);
  // Bumped when a teammate adds, edits or removes a client, to reload the sidebar's list.
  const [clientsVersion, setClientsVersion] = useState(0);
  useOrgChanged(['clients'], () => setClientsVersion((v) => v + 1));
  // Cached; refreshed when the server pushes `org:changed` for storage.
  const storageUsage: {
    usedBytes: number;
    limitGb: number;
    limitBytes: number;
    remainingBytes: number;
    percentage: number;
  } | null = useStorageUsage().data ?? null;
  const queryClient = useQueryClient();
  const aiCreditsQuery = useAiCredits();
  const orgAiCredits: AiCreditBalance | null = aiCreditsQuery.data ?? null;
  const [buyAiCreditsOpen, setBuyAiCreditsOpen] = useState(false);
  const [connectPromptOpen, setConnectPromptOpen] = useState(false);
  /** The account menu anchored to the row pinned at the bottom of the sidebar. */
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  /** Every organization this account belongs to, for switching from the account menu. */
  const { data: organizations = [] } = useMyOrganizations();
  const [switchingOrg, setSwitchingOrg] = useState<string | null>(null);
  const switchingName = organizations.find((m) => m.organizationId === switchingOrg)?.name ?? null;
  /** The Help & Support fly-out, and what the service says about itself. */
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const [systemStatus, setSystemStatus] = useState<'operational' | 'degraded' | 'unknown'>('unknown');
  const permissionsApi = usePermissions();
  const { menuItems, canAccessPage, hasPermission, permittedItems, resolved, failed } =
    permissionsApi;
  // Shown once permissions are known, never before: offering New and then taking it
  // away is what a Viewer saw on every reload.
  const { can: may } = permissionsApi;
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  // The plan's own name once it is known. The label derived from `selectedPlan` is the
  // plan's slug in capitals ("creator-pro" read "Creator Pro" for a plan named "Creator").
  const shownPlan = planKnown && planLimits.name ? planLimits.name : '';

  /**
   * Pages the plan does not include, keyed the way the sidebar keys them.
   *
   * A locked row still shows — someone on a plan without the inbox should be able
   * to see the feature exists and what it would take to get it — but it says so
   * instead of opening a page that can only answer with an upgrade notice.
   */
  const planLockedPages = useMemo(
    // Locked only on the real plan: before it arrives the limits are a guess, and a Pro
    // customer saw Inbox locked until a reload.
    () => new Set(planKnown && planLimits.hasInbox === false ? ['inbox'] : []),
    [planKnown, planLimits.hasInbox],
  );
  const { openHelp } = useHelp();

  // Trial countdowns and upgrade prompts are billing matters: only someone who
  // could actually act on them should see them. Everyone else — a creator on a
  // free plan included — gets a dashboard without the nag.
  const canSeeBilling = hasPermission('billing', 'read') || hasPermission('billing', 'manage');

  // Hiding a menu entry does not close the page — it is still one typed URL
  // away. Anything the sidebar can point at is guarded here against the same
  // rules the menu is built from.
  const currentSegment = (pathname || '').split('/').filter(Boolean)[0] || '';
  const guardedPage = GUARDED_PAGES.has(currentSegment) ? currentSegment : null;
  const showTrialStatus = isOnTrial && trialDaysRemaining !== null && canSeeBilling;

  // Check trial status and redirect if expired
  const { locked: subscriptionLocked } = useTrialCheck();

  // Memberships are shared via React Query (`useMyOrganizations`) with OrganizationSwitcher.

  /**
   * Switch which organization the session works in.
   *
   * Server-side, because the API re-checks membership and issues tokens naming the
   * new organization; then a full load rather than a client navigation, since the
   * new token means a different menu, different permissions and different data.
   */
  const handleSwitchOrganization = async (membership: OrganizationMembership) => {
    setSwitchingOrg(membership.organizationId);
    try {
      const response = await api.switchOrganization(membership.organizationId);
      const { user, organization, organizations: list, accessToken, refreshToken } = response.data;

      saveSession({ accessToken, refreshToken }, { ...user, organization });
      if (list) saveOrganizations(list);

      window.location.href = '/dashboard';
    } catch (err: any) {
      // Closing the menu and saying nothing looked like the click had been ignored.
      toast.error(
        err?.response?.data?.message || `Could not switch to ${membership.name}. Please try again.`,
      );
      setSwitchingOrg(null);
      setAccountMenuOpen(false);
    }
  };

  const inSocialAccounts = (pathname || '').startsWith('/social-accounts');
  const inClients = (pathname || '').startsWith('/clients');



  useEffect(() => {
    if (accountType !== 'agency') return;
    api
      .getClients()
      .then((response) => setRawClients(response.data || []))
      .catch(() => setRawClients([]))
      .finally(() => setClientsLoaded(true));
  }, [accountType, inClients, inSocialAccounts, clientsVersion]);

  const sidebarClients: SidebarClient[] = useMemo(() => {
    if (accountType !== 'agency') return [];
    const accountsById = new Map(socialAccounts.map((a) => [a.id, a]));
    return rawClients.map((client) => {
      const fromOrgAccounts = socialAccounts.filter((a) => a.clientId === client.id);
      const fromClientRelation = (client.socialAccounts || []).map((acc: any) => ({
        id: acc.id,
        platform: acc.platform,
        accountName: acc.accountName,
        profileImageUrl: acc.profileImageUrl,
        clientId: client.id,
        needsReconnect: acc.needsReconnect,
        isOverPlanLimit: accountsById.get(acc.id)?.isOverPlanLimit ?? acc.isOverPlanLimit,
      }));
      const merged = fromOrgAccounts.length > 0 ? fromOrgAccounts : fromClientRelation;
      return {
        id: client.id,
        name: client.name,
        companyName: client.companyName,
        logoUrl: client.logoUrl,
        isActive: client.isActive,
        accounts: merged,
      };
    });
  }, [accountType, rawClients, socialAccounts]);

  /**
   * An account under review with nothing connected cannot be approved, and the
   * banner alone is easy to scroll past — so say it once, plainly.
   *
   * Once per session rather than once per page: this is a nudge, and a dialog
   * that reappears on every navigation is one people learn to dismiss without
   * reading. sessionStorage is wrapped because a private window can throw on
   * access, and a failed nudge must never take the layout down with it.
   */
  useEffect(() => {
    if (approvalStatus !== 'pending') return;
    if (!accountsLoaded || socialAccounts.length > 0) return;

    const KEY = 'soocify:connect-prompt-seen';
    try {
      if (sessionStorage.getItem(KEY)) return;
      sessionStorage.setItem(KEY, '1');
    } catch {
      // No session storage: show it this once rather than not at all.
    }
    setConnectPromptOpen(true);
  }, [approvalStatus, accountsLoaded, socialAccounts.length]);

  // Calculate trial days and subscription plan for display
  useEffect(() => {
    const user = getUser();
    if (user?.organization) {
      const org = user.organization;
      const subscriptionStatus = org.subscriptionStatus || 'free';

      const trialStatus = getTrialStatus(
        subscriptionStatus,
        org.trialStartDate || null,
        org.trialEndDate || null
      );

      if (trialStatus.isActive) {
        setIsOnTrial(true);
        setTrialDaysRemaining(trialStatus.daysRemaining);
      } else {
        setIsOnTrial(false);
        setTrialDaysRemaining(null);
      }

      setSubscriptionPlan(planLabel(org));
    }
  }, []);

  useEffect(() => {
    // Get organization info and user role
    const fetchOrgInfo = async () => {
      try {
        // Get user info
        const user = getUser();

        // Draw the shell straight away from what sign-in saved, instead of a
        // full-screen spinner while the organization is fetched. The fetch below
        // still runs and corrects anything that has changed since.
        const saved = shellAccountType(user?.organization?.accountType);
        if (saved) {
          setAccountType(saved);
          setOrganizationName(user?.organization?.name || '');
          setUserRole(user?.role || 'viewer');
          setLoading(false);
        }

        // The retry that used to sit here covered a race in the cross-origin handoff:
        // the session arrived in the URL and this call could fire before it was saved.
        // Nothing hands a session over any more, so a 401 here means a 401.
        const organization = await fetchOrganization();

        // Shared with the user context and the screens below, so this is at most
        // one request per page load rather than one per consumer.

        setAccountType(shellAccountType(organization.accountType));
        setOrganizationName(organization.name);
        setApprovalStatus(organization.approvalStatus ?? null);
        setRejectionReason(organization.rejectionReason ?? null);

        // Update trial status and subscription plan
        if (organization) {
          const org = organization;
          const subscriptionStatus = org.subscriptionStatus || 'free';

          const trialStatus = getTrialStatus(
            subscriptionStatus,
            org.trialStartDate || null,
            org.trialEndDate || null
          );

          // Set both ways round, not just on.
          //
          // This used to only ever switch the badge ON. The effect above seeds it
          // from the cached user in localStorage, which still says "trial" long
          // after a plan has been chosen — and with no else here, the fresh answer
          // from the server could never clear it. The countdown stayed on screen
          // for an organization that had already subscribed.
          setIsOnTrial(trialStatus.isActive);
          setTrialDaysRemaining(trialStatus.isActive ? trialStatus.daysRemaining : null);

          setSubscriptionPlan(planLabel(org));
          setSubscriptionExpired(['expired', 'past_due'].includes(subscriptionStatus));
        }

        if (user) {
          setUserRole(user.role || 'viewer');

          // Also check if user has organization data embedded
          // if (user.organization?.accountType) {
          //   const userOrgType = user.organization.accountType === AccountType.AGENCY;
          //   const userOrgPlatformType = user.organization.accountType === AccountType.PLATFORM;
          //   const userOrgCompanyType = user.organization.accountType === AccountType.COMPANY;
          //   console.log('User organization type:', userOrgType ? 'agency' : userOrgPlatformType ? 'platform' : userOrgCompanyType ? 'company' : null);
          //   setAccountType(userOrgType ? 'agency' : userOrgPlatformType ? 'platform' : userOrgCompanyType ? 'company' : null);
          // }
        } else {
          console.warn('DashboardLayout: No user data found in storage after waiting');
          // Still set a default role to prevent navigation issues
          setUserRole('viewer');
        }

        setLoading(false);
      } catch (error: any) {
        console.error('Failed to fetch organization info:', error);
        // If 401, the API interceptor will handle redirect (unless it was during token processing)
        // Don't set loading to false or render content
        if (error.response?.status === 401) {
          return;
        }
        // Default to company if fetch fails for other reasons
        setAccountType('company');
        setUserRole('viewer');
        setLoading(false);
      }
    };

    fetchOrgInfo();

    // Check if we're in a client context (for agencies)
    const clientSlug = localStorage.getItem('current-client');
    if (clientSlug) {
      setCurrentClient(clientSlug);
    }
    // Re-run on navigation (without the spinner) so the review and expiry banners
    // still catch up, as they did when every page rebuilt the shell.
  }, [pathname]);

  // Select menu items based on user role and account type
  const getMenuItems = useCallback(() => {

    // If accountType is not set yet, return empty array
    if (!accountType) {
      return [];
    }

    // Admin gets full access to admin menu
    if (userRole === 'admin' || userRole === 'ADMIN' || userRole === 'super_admin') {
      // Agency admins get the same agency menu as everyone else in an agency.
      //
      // This used to be a fourth, inline copy of the navigation, which is how agencies
      // ended up without Competitors, Social Accounts, Users or Roles: those were added
      // to the shared lists and never to this one. It also linked "Admin Panel" and
      // "Permissions", both superseded by the Roles page, which now sets permissions per
      // role rather than per enum value.
      if (accountType === 'agency') {
        return agencyMenuItems;
      }

      // Company admin gets admin menu without clients
     if (accountType === 'creator') {
      return creatorMenuItems;
     }
     if(accountType === 'company') {
      return companyMenuItems;
     }
     return adminMenuItems;
    }

    // Non-admin users get filtered menu based on account type and permissions
    const baseMenuItems =
      accountType === 'agency'
        ? agencyMenuItems
        : accountType === 'creator'
          ? creatorMenuItems
          : companyMenuItems;

    // Everything this account type has; entries the role cannot open are dropped
    // below (roleCanOpen). Plan-locked entries still show with a lock.
    return baseMenuItems;
  }, [userRole, accountType, menuItems]);

  // Whether this person's role can open a sidebar entry. Until the answer is in,
  // guarded entries stay hidden: showing then removing them read as access being
  // granted and taken away on every reload. A failed request still shows them, so
  // an outage does not empty the menu.
  // Someone whose role is only for resharing company posts (the Advocate role): no
  // dashboard, so they are sent to the one page they have instead of a screen of errors.
  const advocateOnly =
    resolved && !failed && !hasPermission('dashboard', 'view') && hasPermission('advocacy', 'share');

  useEffect(() => {
    if (advocateOnly && (pathname === '/dashboard' || pathname === '/')) router.replace('/advocacy');
  }, [advocateOnly, pathname, router]);

  const roleCanOpen = (path: string) => {
    const key = pageKeyOf(path);
    if (!resolved && !failed) return key === '' || path === '/dashboard' || !GUARDED_PAGES.has(key);
    return (
      permittedItems.length === 0 ||
      key === '' ||
      path === '/dashboard' ||
      permittedItems.includes(key)
    );
  };

  // An entry the role cannot reach is hidden, not shown locked: a lock reads as "buy
  // this", which an invited member cannot do and the owner did not ask them to.
  const filteredMenuItems = getMenuItems()
    .filter((item) => roleCanOpen(item.path))
    // An Advocate has no dashboard: the role holds advocacy:share and nothing else.
    .filter((item) => !(advocateOnly && item.path === '/dashboard'))
    // A Viewer keeps analytics:read, since the dashboard and post figures need it,
    // but has no Analytics tab: the full reporting page is for whoever runs the work.
    .filter((item) => !(userRole === 'viewer' && item.path === '/analytics'))
;

  /**
   * What the bar is called above the page in view.
   *
   * An exact match on its own left every sub-page of a section titled
   * "Dashboard" — the composer at /posts/create read "Dashboard" while the user
   * was writing a post. The deepest section whose path the page sits under wins,
   * and a page under no section is named after its own last segment.
   */
  const pageTitle = useMemo(() => {
    const exact = filteredMenuItems.find((item) => item.path === pathname);
    if (exact) return exact.text;

    const section = filteredMenuItems
      // A divider has no path, and `''` prefixes every route — without this the
      // bar was titled "divider" on any page that has no menu entry of its own.
      .filter(
        (item) =>
          item.path &&
          item.path !== '/dashboard' &&
          pathname?.startsWith(`${item.path}/`),
      )
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (section) return section.text;

    const segment = pathname?.split('/').filter(Boolean).pop();
    if (!segment || segment === 'dashboard') return 'Dashboard';

    return segment
      .split('-')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }, [filteredMenuItems, pathname]);

  const handleDrawerToggle = () => {
    setMobileOpen(!mobileOpen);
  };

  const handleLogout = () => {
    // Clear all session data
    signOut();

    // Land on the apex with the cleanup flag: localStorage is per-origin,
    // so the main domain has to clear its own copy of the session.
    window.location.href = signedOutUrl();
  };

  // Platforms with nothing connected yet — the "connect more" row.
  const connectedPlatformIds = new Set(socialAccounts.map((account) => account.platform));
  const unconnectedPlatforms = PLATFORMS.map((platform) => platform.id).filter(
    (id) => !connectedPlatformIds.has(id),
  );

  /** Everything not in the everyday groups: setup, people and billing. */
  const groupedMenu = {
    primary: filteredMenuItems.filter((item) => PRIMARY_PAGES.includes(pageKeyOf(item.path))),
    content: filteredMenuItems.filter((item) => CONTENT_PAGES.includes(pageKeyOf(item.path))),
    // Nothing: every setup page is reached through Settings, which owns its own rail.
    manage: [] as typeof filteredMenuItems,
    // Company accounts get their marketplace pages under their own heading, as in platform admin.
    marketplace: [] as typeof filteredMenuItems,
  };
  if (accountType === 'company') {
    groupedMenu.marketplace = groupedMenu.primary.filter((i) => MARKETPLACE_PAGES.includes(pageKeyOf(i.path)));
    groupedMenu.primary = groupedMenu.primary.filter((i) => !MARKETPLACE_PAGES.includes(pageKeyOf(i.path)));
  }
  for (const slot of eeSidebarSlots) {
    groupedMenu[slot.section] = [...groupedMenu[slot.section], ...slot.items];
  }

  /**
   * The sidebar.
   *
   * Presentation lives in DashboardSidebar; everything decided here — which pages this
   * account type has, which the role may open, what is connected — is passed to it. That
   * split is what allowed the look to be rebuilt without touching the permission logic,
   * which is the part it would be dangerous to get wrong.
   */
  /**
   * Inside Settings the rail replaces the app navigation, and stays replaced across
   * the pages Settings links to — Categories, Billing and the rest are settings pages
   * reached from settings, so being dropped back into the app nav on arrival read as
   * having been thrown out.
   */
  const inSettings = isSettingsPath(pathname || '');
  // Which panel /settings should show. Only meaningful on /settings itself; the
  // page reads the same value from the query string.
  const settingsPanelKey = searchParams?.get('section') || 'profile';
  const settingsRail = inSettings ? (
    <SettingsSidebar
      // Entries whose page the role is refused (same check as the page guard) are
      // hidden, as in the app sidebar; empty groups go with them.
      groups={[
        ...settingsNavGroups({
          showOrganization: hasPermission('settings', 'read'),
          showApprovals: hasPermission('settings', 'read'),
          showTeamActivity: userRole === 'admin' || userRole === 'super_admin',
        }),
        ...eeSettingsGroups,
      ]
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => {
            const key = item.path ? pageKeyOf(item.path) : '';
            return !GUARDED_PAGES.has(key) || roleCanOpen(item.path!);
          }),
        }))
        .filter((group) => group.items.length > 0)}
      activeKey={
        [
          ...settingsNavGroups({ showOrganization: true, showApprovals: true, showTeamActivity: true }),
          ...eeSettingsGroups,
        ]
          .flatMap((group) => group.items)
          .find((item) => item.path && (pathname === item.path || pathname?.startsWith(`${item.path}/`)))
          ?.key ||
        SETTINGS_PATH_ALIASES[pathname || ''] ||
        settingsPanelKey
      }
      onSelect={(key) => router.push(`/settings?section=${key}`)}
      onNavigate={(path) => {
        router.push(path);
        if (isMobile) setMobileOpen(false);
      }}
      onBack={() => router.push('/dashboard')}
    />
  ) : null;

  const drawer = (
    <DashboardSidebar
      activePath={pathname || ''}
      groups={groupedMenu}
      // Only what the plan lacks is shown locked; what the role lacks is not listed.
      isLocked={(item) => planLockedPages.has(pageKeyOf(item.path))}
      onNavigate={(path) => {
        router.push(path);
        if (isMobile) setMobileOpen(false);
      }}
      trialDays={showTrialStatus ? trialDaysRemaining : null}
      currentClient={currentClient}
      onClearClient={() => {
        localStorage.removeItem('current-client');
        setCurrentClient(null);
        router.push('/clients');
      }}
      accounts={socialAccounts}
      accountsLoading={!accountsLoaded}
      isAgency={accountType === 'agency'}
      clients={sidebarClients}
      clientsLoading={!clientsLoaded}
      storage={storageUsage}
      credits={null}
      unconnectedPlatforms={unconnectedPlatforms}
      renderPlatformIcon={(platform, size) => (
        <PlatformIcon
          platform={platform}
          sx={{ fontSize: size, color: getPlatformColor(platform) }}
        />
      )}
      platformName={getPlatformName}
      account={{
        name: organizationName || 'My organization',
        caption: [
          socialAccounts.length
            ? `${socialAccounts.length} account${socialAccounts.length === 1 ? '' : 's'}`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }}
      onAccountClick={() => setAccountMenuOpen(true)}
      canCreatePosts={may('posts', 'write')}
      canViewAccounts={may('social_accounts', 'read')}
      canConnectAccounts={may('social_accounts', 'write')}
    />
  );

  // Locked out (expired/cancelled): every link but billing bounces straight back,
  // so show no navigation at all. Logout and org switching stay in the header menu.
  const rail = subscriptionLocked ? null : (sidebar ?? settingsRail ?? drawer);

  // Show loading state while we're still fetching data
  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loading />
      </div>
    );
  }

  // Don't render the layout until we have the account type
  if (!accountType) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loading label="Loading application data…" />
      </div>
    );
  }

  /** A menu panel anchored to the sidebar's bottom-left corner. */
  const menuPanel = `fixed bottom-4 ${subscriptionLocked ? 'left-4' : 'left-[252px]'} z-50 w-[260px] overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-lg`;

  return (
    <div className="flex min-h-screen">
      <Suspense fallback={null}></Suspense>
      <InactivityLogout />
      <SwitchingOverlay name={switchingName} />

      {/* Sidebar */}
      {rail && (
        <nav className="hidden w-[248px] shrink-0 lg:block">
          <div className="fixed inset-y-0 left-0 w-[248px] overflow-y-auto border-r border-border bg-surface">
            {rail}
          </div>
        </nav>
      )}

      {/* Mobile sidebar, as an overlay */}
      {isMobile && mobileOpen && rail && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={handleDrawerToggle}
            className="absolute inset-0 bg-black/40"
          />
          <div className="absolute inset-y-0 left-0 w-[248px] overflow-y-auto border-r border-border bg-surface">
            {rail}
          </div>
        </div>
      )}

      {/* `overflow-x-clip` rather than `hidden`: hidden would turn this column into
          a scroll container and the sticky header would stop sticking. Clip keeps
          the vertical axis visible while making it impossible for one wide child to
          push the whole page sideways — which slid the content under the fixed
          sidebar. Anything genuinely wide (tables, charts) scrolls in its own box. */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border bg-surface-muted px-4">
          {rail && (
            <IconButton
              label="Open navigation"
              className="mr-2 lg:hidden"
              onClick={handleDrawerToggle}
            >
              <MenuIcon fontSize="small" />
            </IconButton>
          )}

          <div className="flex min-w-0 flex-1 items-center gap-4">
            <p className="truncate text-lg font-semibold text-text">{pageTitle}</p>

            {organizationName && (
              <div className="flex min-w-0 items-center gap-2">
                {/* Names the current organization, and switches when there is more than one. */}
                <OrganizationSwitcher currentName={organizationName} />

              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
          {/* Opens at the guide for the page in view, so help is one click from
              wherever someone got stuck rather than a search away. */}
          <Tooltip title="Help and guides" side="bottom">
            <IconButton
              label="Help and guides"
              onClick={() => openHelp(HELP_TOPIC_BY_PAGE[currentSegment])}
            >
              <HelpOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <ThemeToggle />

          {/* Everyone has a Settings page (their profile, at least); the sections each
              person sees inside it follow their permissions. Hidden with the rest of
              the app while the plan is locked, like the account menu's entry. */}
          {!subscriptionLocked && (
            <Tooltip title="Settings" side="bottom">
              <IconButton label="Settings" onClick={() => router.push('/settings')}>
                <SettingsIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}

          <NotificationBell />

          <div className="relative">
            <button
              type="button"
              aria-label="Account menu"
              onClick={() => setUserMenuOpen((open) => !open)}
            >
              <Avatar
                src={(getUser() as any)?.avatarUrl || undefined}
                name={
                  `${(getUser() as any)?.firstName ?? ''} ${(getUser() as any)?.lastName ?? ''}`.trim() ||
                  getUser()?.email ||
                  'U'
                }
                size={32}
              />
            </button>

            {userMenuOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close menu"
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setUserMenuOpen(false)}
                />
                <div className="absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-lg">
                  {subscriptionLocked && organizations.length > 1 && (
                    <MenuRow
                      onClick={() => {
                        setUserMenuOpen(false);
                        setAccountMenuOpen(true);
                      }}
                    >
                      Switch organization
                    </MenuRow>
                  )}
                  {!subscriptionLocked && (<>
                  <MenuRow
                    onClick={() => {
                      setUserMenuOpen(false);
                      // There is no /profile route — the profile lives as a
                      // section of Settings, and its rail entry uses this key.
                      // The bare path 404'd.
                      router.push('/settings?section=profile');
                    }}
                  >
                    Profile
                  </MenuRow>
                  <MenuRow
                    onClick={() => {
                      setUserMenuOpen(false);
                      router.push('/settings');
                    }}
                  >
                    Settings
                  </MenuRow>
                  </>)}
                  <MenuDivider />
                  <MenuRow icon={<LogoutIcon fontSize="small" />} onClick={handleLogout}>
                    Logout
                  </MenuRow>
                </div>
              </>
            )}
          </div>
          </div>
        </header>

        <main className="min-w-0 flex-1 p-4 sm:p-6">
          {canSeeBilling && <TrialStatusBanner />}
          <ApprovalStatusBanner status={approvalStatus} rejectionReason={rejectionReason} />

          <Modal
            open={connectPromptOpen}
            onClose={() => setConnectPromptOpen(false)}
            size="sm"
            title="Connect a social account to get approved"
            footer={
              <>
                <Button onClick={() => setConnectPromptOpen(false)}>Later</Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setConnectPromptOpen(false);
                    router.push('/social-accounts');
                  }}
                >
                  Connect an account
                </Button>
              </>
            }
          >
            <p className="text-text">
              Your account is waiting on review, and we cannot approve it until at least
              one social account is connected — that is how we check the account is yours.
            </p>
            <p className="mt-4 text-text">
              You can write and save drafts in the meantime. Scheduling and publishing
              unlock as soon as you are approved.
            </p>
          </Modal>

          {guardedPage ? (
            <PageAccessGuard page={guardedPage}>{children}</PageAccessGuard>
          ) : (
            children
          )}
        </main>
      </div>

      {/* The account menu the sidebar's bottom row opens. */}
      {accountMenuOpen && (
        <>
          <button
            type="button"
            aria-label="Close menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => {
              setAccountMenuOpen(false);
              setHelpMenuOpen(false);
            }}
          />
          <div className={menuPanel}>
            <div className="px-4 pb-2 pt-3">
              <p className="truncate text-xs text-text-muted">{getUser()?.email}</p>
              <p className="truncate font-bold text-text">
                {organizationName || 'My organization'}
              </p>
              {accountType && (
                <p className="text-xs font-semibold text-brand">
                  {{ company: 'Company', agency: 'Agency', creator: 'Creator', platform: 'Platform admin' }[accountType]} account
                </p>
              )}
              <p className="text-xs text-text-muted">
                {`${socialAccounts.length} account${socialAccounts.length === 1 ? '' : 's'}`}
              </p>
            </div>

            {canSeeBilling && (
              <div className="px-4 pb-2">
                <Button
                  fullWidth
                  size="sm"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    router.push('/billing');
                  }}
                >
                  Upgrade plan
                </Button>
              </div>
            )}

            <MenuDivider />

            {/* Belonging to more than one organization is the whole reason this menu
                needs a list: an invitation is useless if it cannot be reached. */}
            {organizations.length > 1 && (
              <>
                <p className="px-4 py-1 text-xs font-bold text-text-muted">
                  YOUR ORGANIZATIONS
                </p>
                {organizations.map((membership) => {
                  const active = membership.name === organizationName;

                  return (
                    <MenuRow
                      key={membership.organizationId}
                      selected={active}
                      disabled={Boolean(switchingOrg)}
                      icon={active ? <CheckIcon fontSize="small" /> : <span className="w-5" />}
                      onClick={() => {
                        if (active) {
                          setAccountMenuOpen(false);
                          return;
                        }
                        handleSwitchOrganization(membership);
                      }}
                    >
                      <span className="block">{membership.name}</span>
                      <span className="block text-xs text-text-muted">
                        {membership.role.replace(/_/g, ' ')}
                      </span>
                    </MenuRow>
                  );
                })}
                <MenuDivider />
              </>
            )}

            {/* The handful of destinations people come to this menu looking for, and
                which are otherwise two clicks deep in Settings. Each is shown only
                when this member can actually open it — an entry that leads to
                "access denied" is worse than no entry. */}
            {canAccessPage('social-accounts') && (
              <MenuRow
                icon={<ManageAccountsIcon fontSize="small" />}
                onClick={() => {
                  setAccountMenuOpen(false);
                  router.push('/social-accounts');
                }}
              >
                Social accounts
              </MenuRow>
            )}

            {canAccessPage('users') && (
              <MenuRow
                icon={<PeopleIcon fontSize="small" />}
                onClick={() => {
                  setAccountMenuOpen(false);
                  router.push('/users');
                }}
              >
                Users
              </MenuRow>
            )}

            {canAccessPage('apps') && (
              <MenuRow
                icon={<ExtensionIcon fontSize="small" />}
                onClick={() => {
                  setAccountMenuOpen(false);
                  router.push('/apps');
                }}
              >
                Integrations &amp; API
              </MenuRow>
            )}

            {canSeeBilling && (
              <MenuRow
                icon={<BillingIcon fontSize="small" />}
                onClick={() => {
                  setAccountMenuOpen(false);
                  router.push('/billing');
                }}
              >
                Billing
              </MenuRow>
            )}

            <MenuDivider />

            <MenuRow
              icon={<SettingsIcon fontSize="small" />}
              onClick={() => {
                setAccountMenuOpen(false);
                router.push('/settings');
              }}
            >
              Settings
            </MenuRow>

            <MenuRow
              icon={<HelpOutlineIcon fontSize="small" />}
              onClick={() => {
                // Checked when the menu is opened rather than on a timer: the answer only
                // matters while somebody is looking at it.
                setHelpMenuOpen((open) => !open);
                api
                  .getSystemHealth()
                  .then((response) =>
                    setSystemStatus(
                      response.data?.status === 'operational' ? 'operational' : 'degraded',
                    ),
                  )
                  .catch(() => setSystemStatus('degraded'));
              }}
            >
              <span className="flex w-full items-center justify-between">
                Help &amp; support
                <ChevronRightIcon fontSize="small" className="text-text-muted" />
              </span>
            </MenuRow>

            <MenuDivider />
            <MenuRow icon={<LogoutIcon fontSize="small" />} onClick={handleLogout}>
              Log out
            </MenuRow>
          </div>
        </>
      )}

      {/* Help, and whether the service is actually up */}
      {helpMenuOpen && (
        <div className="fixed bottom-4 left-[520px] z-50 w-[250px] overflow-hidden rounded-xl border border-border bg-surface py-1 shadow-lg">
          <MenuRow
            icon={<HelpOutlineIcon fontSize="small" />}
            onClick={() => {
              setHelpMenuOpen(false);
              setAccountMenuOpen(false);
              router.push('/help');
            }}
          >
            Help centre
          </MenuRow>

          <MenuRow
            icon={<LightbulbIcon fontSize="small" />}
            onClick={() => {
              setHelpMenuOpen(false);
              setAccountMenuOpen(false);
              // /contact is the page that already takes messages; an unknown help
              // topic would have opened an empty panel.
              router.push('/contact');
            }}
          >
            Suggest a feature
          </MenuRow>

          <MenuRow
            icon={<MenuBookIcon fontSize="small" />}
            onClick={() => {
              setHelpMenuOpen(false);
              setAccountMenuOpen(false);
              router.push('/docs');
            }}
          >
            Documentation
          </MenuRow>

          <MenuDivider />

          <div className="px-4 py-2">
            <p className="text-xs text-text-muted">App status</p>
            <div className="mt-1 flex items-center gap-2">
              <span
                className={`size-2 rounded-full ${
                  systemStatus === 'operational'
                    ? 'bg-success'
                    : systemStatus === 'degraded'
                      ? 'bg-danger'
                      : 'bg-subtle'
                }`}
              />
              <span
                className={`text-sm font-semibold ${
                  systemStatus === 'operational'
                    ? 'text-success'
                    : systemStatus === 'degraded'
                      ? 'text-danger'
                      : 'text-text-muted'
                }`}
              >
                {systemStatus === 'operational'
                  ? 'All systems operational'
                  : systemStatus === 'degraded'
                    ? 'Service disruption'
                    : 'Checking…'}
              </span>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
