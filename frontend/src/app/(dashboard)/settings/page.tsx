'use client';

import React, { useState, useEffect } from 'react';
import { eeSettingsPanels } from '@/ee-slots';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  Checkbox,
  IconButton,
  Input,
  Loading,
  Modal,
  Select,
  SettingRow,
  Switch,
  Textarea,
  Tooltip,
} from '@/components/ui';
import {
  Save as SaveIcon,
  PhotoCamera as PhotoCameraIcon,
  Business as BusinessIcon,
  Notifications as NotificationsIcon,
  Security as SecurityIcon,
  Palette as PaletteIcon,
  FactCheck as ApprovalIcon,
  Computer as ComputerIcon,
  Smartphone as SmartphoneIcon,
  TabletMac as TabletIcon,
  DeviceUnknown as DeviceUnknownIcon,
  Logout as LogoutIcon,
  LocationOn as LocationOnIcon,
  Refresh as RefreshIcon,
  LightMode as LightModeIcon,
  DarkMode as DarkModeIcon,
  SettingsBrightness as SystemModeIcon,
  Check as CheckIcon,
  Person as PersonIcon,
  Category as CategoryIcon,
  RssFeed as RssIcon,
  Link as LinkIcon,
  Redeem as RedeemIcon,
  ContentCopy as CopyIcon,
  Badge as BadgeIcon,
  ManageAccounts as ManageAccountsIcon,
  CreditCard as BillingIcon,
  Code as CodeIcon,
  HelpOutline as HelpOutlineIcon,
  ChevronRight as ChevronRightIcon,
  Add as AddIcon,
  Email as EmailIcon,
  Delete as DeleteIcon,
  Send as SendIcon,
  StarRounded as StarIcon,
  StarOutlineRounded as StarOutlineIcon,
  CheckCircle as CheckCircleIcon,
  HourglassEmpty as PendingIcon,
} from '@/components/icons';
import { useTheme, ThemePreference } from '@/contexts/ThemeContext';
import SettingsSidebar from '@/components/layouts/SettingsSidebar';
import api from '@/services/api';
import { useUser } from '@/hooks/useUser';
import { usePermissions } from '@/hooks/usePermissions';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { managesOrganization } from '@/utils/accountType';
import { COUNTRIES } from '@/config/countries';
import { allTimezones, detectedTimezone, localTimeIn, timezoneLabel } from '@/utils/timezone';
import { getUser, signOut } from '@/services/auth';
import { useRouter, useSearchParams } from 'next/navigation';

type ActivityCategory =
  'security' | 'posts' | 'accounts' | 'media' | 'billing' | 'workspace' | 'other';

interface ActivityEntry {
  id: string;
  /** Plain-English sentence from the server, e.g. "Signed in". */
  title: string;
  category: ActivityCategory;
  ipAddress: string | null;
  createdAt: string;
}

const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, string> = {
  security: 'Security',
  posts: 'Posts',
  accounts: 'Accounts',
  media: 'Media',
  billing: 'Billing',
  workspace: 'Workspace',
  other: 'Other',
};

const ACTIVITY_CATEGORY_TONES: Record<
  ActivityCategory,
  'neutral' | 'info' | 'success' | 'warning'
> = {
  security: 'warning',
  posts: 'info',
  accounts: 'info',
  media: 'neutral',
  billing: 'success',
  workspace: 'neutral',
  other: 'neutral',
};

interface DeviceSession {
  id: string;
  ipAddress: string | null;
  location: string | null;
  userAgent: string | null;
  browser: string;
  os: string;
  device: string;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown';
  isCurrent: boolean;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

function DeviceTypeIcon({ type }: { type: DeviceSession['deviceType'] }) {
  switch (type) {
    case 'mobile':
      return <SmartphoneIcon />;
    case 'tablet':
      return <TabletIcon />;
    case 'desktop':
      return <ComputerIcon />;
    default:
      return <DeviceUnknownIcon />;
  }
}

function formatDateTime(value?: string) {
  if (!value) return '—';
  const d = new Date(value);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

/** One address on the account, as returned by /users/me/emails. */
interface UserEmailRow {
  id: string;
  email: string;
  isPrimary: boolean;
  isVerified: boolean;
  label?: string | null;
  createdAt: string;
}

export default function SettingsPage() {
  const { user, refreshUser } = useUser();
  // Whether the plan includes approval workflows. Open until the real plan is known; the
  // server applies the rule either way (a stored "require approval" is ignored on a plan
  // without it, which is what this screen now says rather than hiding).
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  const approvalsInPlan = !planKnown || planLimits.hasApprovalWorkflows !== false;

  // Settings is two pages under one name. Notifications, Security (sessions and
  // devices) and Appearance are this member's own preferences and belong to
  // everyone. Organization and Approvals configure the account, so they need
  // `settings:read` — and Organization also needs an organization to configure,
  // which a creator, being a workspace of one, does not have.
  //
  // Tabs are addressed by name for that reason: an index would quietly point at
  // the wrong panel as soon as one of them is missing.
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const canManageAccountSettings = hasPermission('settings', 'read');
  const showOrganizationTab = canManageAccountSettings && managesOrganization(user);
  const showApprovalsTab = canManageAccountSettings;

  const tabKeys = [
    'profile',
    ...(showOrganizationTab ? ['organization'] : []),
    ...(showApprovalsTab ? ['approvals'] : []),
    'notifications',
    'security',
    'activity',
    'appearance',
    ...eeSettingsPanels.map((panel) => panel.key),
  ];
  const tabIndex = (key: string) => tabKeys.indexOf(key);

  const [currentTab, setCurrentTab] = useState(0);

  // Fetched on demand: this is a long list nobody needs until they ask for it.
  useEffect(() => {
    if (tabKeys[currentTab] === 'activity') {
      loadActivity();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Your own activity history
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  // Login sessions / devices
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  // Approval workflow rules (organization-wide)
  const [approvalSettings, setApprovalSettings] = useState<{
    requireApproval: boolean;
    onMissedSchedule: 'reject' | 'publish';
  }>({
    requireApproval: false,
    onMissedSchedule: 'reject',
  });
  const [savingApproval, setSavingApproval] = useState(false);
  const [savingOrg, setSavingOrg] = useState(false);
  // null until the organization loads, so the button does not flash before then.
  const [savedTimezone, setSavedTimezone] = useState<string | null>(null);
  const [savedCountry, setSavedCountry] = useState('');
  const [savingNotifications, setSavingNotifications] = useState(false);

  // Organization settings
  // Built once: enumerating every zone on each render is wasted work.
  const timezoneOptions = React.useMemo(() => allTimezones(), []);

  const [orgSettings, setOrgSettings] = useState({
    name: '',
    description: '',
    website: '',
    logoUrl: '',
    country: '',
    timezone: detectedTimezone(),
    language: 'en',
    autoSyncEnabled: false,
    autoSyncTimes: [] as string[],
  });

  /** The plan's daily refresh ceiling, and how much of today is already spent. */
  const [syncQuota, setSyncQuota] = useState<{
    max: number;
    used: number;
    remaining: number;
    unlimited: boolean;
  } | null>(null);

  // Notification settings
  const [notificationSettings, setNotificationSettings] = useState({
    emailNotifications: true,
    postPublished: true,
    postFailed: true,
    weeklyReport: true,
    monthlyReport: false,
    marketingEmails: false,
    aiAssistantReplies: true,
  });

  const router = useRouter();
  const searchParams = useSearchParams();

  // The rail lives in the layout now, so it says which panel to show through the
  // query string — that is also what lets a settings page link back to a panel.
  const section = searchParams?.get('section');
  useEffect(() => {
    const index = section ? tabKeys.indexOf(section) : -1;
    if (index >= 0) setCurrentTab(index);
  }, [section]);

  const {
    preference: themePreference,
    setPreference: setThemePreference,
    mode: resolvedThemeMode,
  } = useTheme();

  // Security settings
  const [securitySettings, setSecuritySettings] = useState({
    twoFactorEnabled: false,
    sessionTimeout: 30,
  });
  const [savingSecurity, setSavingSecurity] = useState(false);

  // Change password dialog
  const [pwDialogOpen, setPwDialogOpen] = useState(false);
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  // 2FA enable dialog (setup -> verify -> recovery codes)
  const [twoFADialogOpen, setTwoFADialogOpen] = useState(false);
  const [twoFAStep, setTwoFAStep] = useState<'verify' | 'recovery'>('verify');
  const [twoFASetup, setTwoFASetup] = useState<{
    secret: string;
    qrCode: string;
  } | null>(null);
  const [twoFACode, setTwoFACode] = useState('');
  const [twoFABusy, setTwoFABusy] = useState(false);
  const [twoFAError, setTwoFAError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);

  // 2FA disable dialog
  const [disable2FAOpen, setDisable2FAOpen] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);
  const [disable2FAError, setDisable2FAError] = useState<string | null>(null);

  useEffect(() => {
    loadSettings();
    loadSessions();
    loadSecuritySettings();
    loadNotificationSettings();
  }, []);

  const loadNotificationSettings = async () => {
    try {
      const response = await api.getNotificationPreferences();
      if (response.data) {
        setNotificationSettings((prev) => ({ ...prev, ...response.data }));
      }
    } catch (err: any) {
      console.error('Error loading notification settings:', err);
    }
  };

  const loadSecuritySettings = async () => {
    try {
      const response = await api.getSecuritySettings();
      setSecuritySettings({
        twoFactorEnabled: !!response.data?.twoFactorEnabled,
        sessionTimeout: response.data?.sessionTimeoutMinutes ?? 30,
      });
    } catch (err: any) {
      console.error('Error loading security settings:', err);
    }
  };

  const loadActivity = async () => {
    setActivityLoading(true);
    try {
      const response = await api.getActivity({ limit: 50 });
      setActivity(response.data?.data ?? response.data ?? []);
    } catch (err) {
      console.error('Error loading activity:', err);
    } finally {
      setActivityLoading(false);
    }
  };

  const loadSessions = async () => {
    try {
      setSessionsLoading(true);
      const response = await api.getSessions();
      setSessions(Array.isArray(response.data) ? response.data : []);
    } catch (err: any) {
      console.error('Error loading sessions:', err);
      // Non-fatal: leave the rest of the page usable.
    } finally {
      setSessionsLoading(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    try {
      setError(null);
      setRevokingId(sessionId);
      await api.revokeSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setSuccess('Device signed out successfully');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error revoking session:', err);
      setError(err.response?.data?.message || 'Failed to sign out device');
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeAllOthers = async () => {
    try {
      setError(null);
      setRevokingAll(true);
      await api.revokeAllOtherSessions();
      setSessions((prev) => prev.filter((s) => s.isCurrent));
      setSuccess('Signed out of all other devices');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error revoking other sessions:', err);
      setError(err.response?.data?.message || 'Failed to sign out other devices');
    } finally {
      setRevokingAll(false);
    }
  };

  const loadSettings = async () => {
    try {
      setLoading(true);
      const response = await api.getOrganization();
      // What is actually stored, so "Save timezone" shows only for a real change.
      // Empty when nothing was ever saved, so the device timezone still offers saving.
      setSavedTimezone(response.data.timezone || '');
      setSavedCountry((response.data.country || '').toUpperCase());
      setOrgSettings({
        name: response.data.name || '',
        description: response.data.description || '',
        website: response.data.website || '',
        logoUrl: response.data.logoUrl || '',
        country: (response.data.country || '').toUpperCase(),
        // Nothing saved yet: follow the device rather than defaulting everyone to UTC.
        timezone: response.data.timezone || detectedTimezone(),
        language: response.data.language || 'en',
        autoSyncEnabled: response.data.autoSyncEnabled ?? false,
        autoSyncTimes: response.data.autoSyncTimes || [],
      });

      // Best effort: the schedule editor still works without it, it just cannot
      // say what the ceiling is.
      api
        .getSyncQuota()
        .then((quota) => setSyncQuota(quota.data ?? null))
        .catch(() => setSyncQuota(null));
      // Organizations that never saved settings come back with {}; the backend
      // defaults are mirrored here so the form shows what is actually in force.
      const approval = response.data.settings?.approval || {};
      setApprovalSettings({
        requireApproval: approval.requireApproval ?? false,
        onMissedSchedule: approval.onMissedSchedule === 'publish' ? 'publish' : 'reject',
      });
    } catch (err: any) {
      console.error('Error loading settings:', err);
      setError(err.response?.data?.message || 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleLogoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      setError(null);
      setLoading(true);
      const response = await api.uploadMedia(file);
      const logoUrl = response.data.url || response.data.fileUrl;
      setOrgSettings({ ...orgSettings, logoUrl });
      setSuccess('Logo uploaded successfully');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error uploading logo:', err);
      setError(err.response?.data?.message || 'Failed to upload logo');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveOrganization = async () => {
    try {
      setError(null);
      setSuccess(null);
      setSavingOrg(true);
      await api.updateOrganization(orgSettings);
      setSavedTimezone(orgSettings.timezone);
      setSavedCountry(orgSettings.country);
      setSuccess('Organization settings saved successfully');

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error saving settings:', err);
      setError(err.response?.data?.message || 'Failed to save settings');
    } finally {
      setSavingOrg(false);
    }
  };

  const handleSaveApproval = async () => {
    try {
      setError(null);
      setSuccess(null);
      setSavingApproval(true);
      // Only the approval group is sent; the backend merges it into settings.
      await api.updateOrganization({ approval: approvalSettings } as any);
      setSuccess('Approval settings saved successfully');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error saving approval settings:', err);
      setError(err.response?.data?.message || 'Failed to save approval settings');
    } finally {
      setSavingApproval(false);
    }
  };

  /** Switch off a "require approval" left over from a plan that had it, and save at once. */
  const handleClearLeftoverApproval = async () => {
    const next = { ...approvalSettings, requireApproval: false };
    try {
      setError(null);
      setSavingApproval(true);
      await api.updateOrganization({ approval: next } as any);
      setApprovalSettings(next);
      setSuccess('Approval requirement switched off');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to save approval settings');
    } finally {
      setSavingApproval(false);
    }
  };

  const handleSaveNotifications = async () => {
    try {
      setError(null);
      setSuccess(null);
      setSavingNotifications(true);
      await api.updateNotificationPreferences(notificationSettings);
      setSuccess('Notification settings saved successfully');

      // Clear success message after 3 seconds
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error saving notifications:', err);
      setError(err.response?.data?.message || 'Failed to save notification settings');
    } finally {
      setSavingNotifications(false);
    }
  };

  const handleSaveSecurity = async () => {
    try {
      setError(null);
      setSuccess(null);
      setSavingSecurity(true);
      const minutes = Math.min(1440, Math.max(1, securitySettings.sessionTimeout || 30));
      await api.updateSecuritySettings({ sessionTimeoutMinutes: minutes });
      setSecuritySettings((prev) => ({ ...prev, sessionTimeout: minutes }));
      setSuccess('Security settings saved successfully');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error saving security settings:', err);
      setError(err.response?.data?.message || 'Failed to save security settings');
    } finally {
      setSavingSecurity(false);
    }
  };

  // ---- Profile ----
  const [profileForm, setProfileForm] = useState({
    firstName: '',
    lastName: '',
    avatarUrl: '',
  });
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  // The names as last saved, so "Save changes" shows only once something differs.
  const [savedProfile, setSavedProfile] = useState({
    firstName: '',
    lastName: '',
  });

  useEffect(() => {
    if (!user) return;

    // The user record stores first and last name separately — reading a single
    // `name` field left this blank for everybody, since no such column exists.
    setProfileForm({
      firstName: (user as any).firstName || '',
      lastName: (user as any).lastName || '',
      avatarUrl: (user as any).avatarUrl || '',
    });
    setSavedProfile({
      firstName: (user as any).firstName || '',
      lastName: (user as any).lastName || '',
    });
  }, [user]);

  // Same rule as PATCH /users/me: admins only, counting an admin of their own
  // organization who is working elsewhere under a lesser role.
  const canEditProfile = [user?.role, user?.homeRole].some(
    (role) => role === 'admin' || role === 'super_admin',
  );

  /**
   * Read the signed-in user again after a profile change.
   *
   * The user is cached for five minutes (see services/identity), so without this the saved
   * name came back as the old one on the next reload or page change, and looked as if the
   * save had not happened.
   */
  const refreshProfile = () => refreshUser(); // drops the cached answer, then reads it again

  const handleAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingAvatar(true);
    setError(null);
    try {
      const uploaded = await api.uploadMedia(file);
      const url = uploaded.data?.url || uploaded.data?.path;
      if (!url) throw new Error('The upload returned no address');

      setProfileForm((current) => ({ ...current, avatarUrl: url }));
      await api.updateMe({ avatarUrl: url });
      await refreshProfile();
      setSuccess('Profile picture updated');
    } catch (err: any) {
      setError(err?.response?.data?.message || err.message || 'Could not upload that picture');
    } finally {
      setUploadingAvatar(false);
      event.target.value = '';
    }
  };

  // ---- Email addresses ----
  //
  // The primary row is the sign-in address; the others are verified contact
  // addresses. Every mutation returns the full list, so state is replaced rather
  // than patched. `busyEmailId` tracks which row's button is working, so only
  // that button shows a spinner.
  const [emails, setEmails] = useState<UserEmailRow[]>([]);
  const [emailsLoading, setEmailsLoading] = useState(true);
  const [addEmailOpen, setAddEmailOpen] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [addingEmail, setAddingEmail] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [busyEmailId, setBusyEmailId] = useState<string | null>(null);
  const [emailToRemove, setEmailToRemove] = useState<UserEmailRow | null>(null);

  const loadEmails = async () => {
    setEmailsLoading(true);
    try {
      const response = await api.getMyEmails();
      setEmails(response.data || []);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not load your email addresses');
    } finally {
      setEmailsLoading(false);
    }
  };

  useEffect(() => {
    loadEmails();
  }, []);

  const handleAddEmail = async () => {
    const address = newEmail.trim();
    if (!address) {
      setEmailError('Enter an email address');
      return;
    }
    setAddingEmail(true);
    setEmailError(null);
    try {
      const response = await api.addMyEmail({ email: address });
      setEmails(response.data || []);
      setSuccess(`Verification link sent to ${address}`);
      setAddEmailOpen(false);
      setNewEmail('');
    } catch (err: any) {
      setEmailError(err?.response?.data?.message || 'Could not add that address');
    } finally {
      setAddingEmail(false);
    }
  };

  const handleResendVerification = async (row: UserEmailRow) => {
    setBusyEmailId(row.id);
    setError(null);
    try {
      const response = await api.resendEmailVerification(row.id);
      setEmails(response.data || []);
      setSuccess(`New verification link sent to ${row.email}`);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not send the link');
    } finally {
      setBusyEmailId(null);
    }
  };

  const handleSetPrimaryEmail = async (row: UserEmailRow) => {
    setBusyEmailId(row.id);
    setError(null);
    try {
      const response = await api.setPrimaryEmail(row.id);
      setEmails(response.data || []);
      setSuccess(`${row.email} is now your sign-in address`);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not change your sign-in address');
    } finally {
      setBusyEmailId(null);
    }
  };

  const handleRemoveEmail = async () => {
    if (!emailToRemove) return;
    setBusyEmailId(emailToRemove.id);
    setError(null);
    try {
      const response = await api.removeMyEmail(emailToRemove.id);
      setEmails(response.data || []);
      setSuccess(`${emailToRemove.email} removed`);
      setEmailToRemove(null);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not remove that address');
    } finally {
      setBusyEmailId(null);
    }
  };

  const handleSaveProfile = async () => {
    if (!user?.id) return;
    setSavingProfile(true);
    setError(null);
    try {
      await api.updateMe({
        firstName: profileForm.firstName.trim(),
        lastName: profileForm.lastName.trim(),
      });
      setSavedProfile({
        firstName: profileForm.firstName.trim(),
        lastName: profileForm.lastName.trim(),
      });
      await refreshProfile();
      setSuccess('Profile updated');
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save your profile');
    } finally {
      setSavingProfile(false);
    }
  };

  // ---- Change password ----
  const openPasswordDialog = () => {
    setPwForm({ current: '', next: '', confirm: '' });
    setPwError(null);
    setPwDialogOpen(true);
  };

  const handleChangePassword = async () => {
    setPwError(null);
    if (!pwForm.current || !pwForm.next) {
      setPwError('Please fill in all fields');
      return;
    }
    if (pwForm.next.length < 8) {
      setPwError('New password must be at least 8 characters');
      return;
    }
    if (pwForm.next !== pwForm.confirm) {
      setPwError('New passwords do not match');
      return;
    }
    try {
      setPwSaving(true);
      await api.changePassword({
        currentPassword: pwForm.current,
        newPassword: pwForm.next,
      });
      setPwDialogOpen(false);
      // Backend invalidates ALL sessions on password change — sign out and
      // send the user back to login to re-authenticate.
      setSuccess('Password changed. Please sign in again.');
      setTimeout(() => {
        signOut();
        router.push('/login');
      }, 1200);
    } catch (err: any) {
      console.error('Error changing password:', err);
      setPwError(err.response?.data?.message || 'Failed to change password');
    } finally {
      setPwSaving(false);
    }
  };

  // ---- 2FA enable ----
  const handleToggle2FA = (checked: boolean) => {
    if (checked) {
      openEnable2FA();
    } else {
      setDisableCode('');
      setDisable2FAError(null);
      setDisable2FAOpen(true);
    }
  };

  const openEnable2FA = async () => {
    setTwoFAError(null);
    setTwoFACode('');
    setTwoFAStep('verify');
    setRecoveryCodes([]);
    setTwoFADialogOpen(true);
    setTwoFABusy(true);
    try {
      const response = await api.setup2FA();
      setTwoFASetup({
        secret: response.data.secret,
        qrCode: response.data.qrCode,
      });
    } catch (err: any) {
      console.error('Error starting 2FA setup:', err);
      setTwoFAError(err.response?.data?.message || 'Failed to start 2FA setup');
    } finally {
      setTwoFABusy(false);
    }
  };

  const handleConfirmEnable2FA = async () => {
    setTwoFAError(null);
    if (!/^\d{6}$/.test(twoFACode.trim())) {
      setTwoFAError('Enter the 6-digit code from your authenticator app');
      return;
    }
    try {
      setTwoFABusy(true);
      const response = await api.enable2FA(twoFACode.trim());
      setRecoveryCodes(response.data?.recoveryCodes || []);
      setTwoFAStep('recovery');
      setSecuritySettings((prev) => ({ ...prev, twoFactorEnabled: true }));
    } catch (err: any) {
      console.error('Error enabling 2FA:', err);
      setTwoFAError(err.response?.data?.message || 'Invalid code, please try again');
    } finally {
      setTwoFABusy(false);
    }
  };

  const finish2FASetup = () => {
    setTwoFADialogOpen(false);
    setTwoFASetup(null);
    setTwoFACode('');
    setRecoveryCodes([]);
    setSuccess('Two-factor authentication enabled');
    setTimeout(() => setSuccess(null), 3000);
  };

  // ---- 2FA disable ----
  const handleConfirmDisable2FA = async () => {
    setDisable2FAError(null);
    if (!disableCode.trim()) {
      setDisable2FAError('Enter a code to confirm');
      return;
    }
    try {
      setDisableBusy(true);
      await api.disable2FA(disableCode.trim());
      setSecuritySettings((prev) => ({ ...prev, twoFactorEnabled: false }));
      setDisable2FAOpen(false);
      setSuccess('Two-factor authentication disabled');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      console.error('Error disabling 2FA:', err);
      setDisable2FAError(err.response?.data?.message || 'Invalid code, please try again');
    } finally {
      setDisableBusy(false);
    }
  };

  const PANEL_TITLE = 'mb-6 text-lg font-semibold text-text';

  return (
    <>
      <div className="w-full">
        <div className="mb-6">
          <h1 className="mb-1 text-[22px] font-semibold tracking-[-0.01em] text-text">Settings</h1>
          <p className="text-sm text-text-muted">
            Your account, and the organization you are working in
          </p>
        </div>

        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {success && (
          <Alert tone="success" className="mb-6" onClose={() => setSuccess(null)}>
            {success}
          </Alert>
        )}

        <Card className="min-w-0 flex-1">
          {/* Profile: this person's own account, not the organization's. */}
          {currentTab === tabIndex('profile') && (
            <CardBody>
              <h2 className={PANEL_TITLE}>Profile</h2>

              {/* Until the account loads, a pulse rather than "Your name" and empty fields. */}
              {!user ? (
                <div className="mb-8 space-y-6">
                  <div className="flex items-center gap-4">
                    <div className="h-[72px] w-[72px] animate-pulse rounded-full bg-surface-sunken" />
                    <div className="space-y-2">
                      <div className="h-4 w-40 animate-pulse rounded bg-surface-sunken" />
                      <div className="h-3 w-52 animate-pulse rounded bg-surface-sunken" />
                      <div className="h-8 w-32 animate-pulse rounded-[8px] bg-surface-sunken" />
                    </div>
                  </div>
                  <div className="grid gap-6 md:grid-cols-2">
                    <div className="h-[62px] animate-pulse rounded-[8px] bg-surface-sunken" />
                    <div className="h-[62px] animate-pulse rounded-[8px] bg-surface-sunken" />
                  </div>
                </div>
              ) : (
                <>
                  <div className="mb-8 flex items-center gap-4">
                    <Avatar
                      src={profileForm.avatarUrl || undefined}
                      name={profileForm.firstName || user?.email || '?'}
                      size={72}
                    />
                    <div>
                      <p className="font-semibold text-text">
                        {[profileForm.firstName, profileForm.lastName].filter(Boolean).join(' ') ||
                          'Your name'}
                      </p>
                      <p className="mb-2 text-sm text-text-muted">{user?.email}</p>
                      {canEditProfile && (
                        <label
                          className={`inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted ${
                            uploadingAvatar ? 'pointer-events-none opacity-50' : ''
                          }`}
                        >
                          <PhotoCameraIcon fontSize="small" />
                          {uploadingAvatar ? 'Uploading…' : 'Upload picture'}
                          <input
                            type="file"
                            hidden
                            accept="image/*"
                            onChange={handleAvatarUpload}
                          />
                        </label>
                      )}
                    </div>
                  </div>

                  {canEditProfile && (
                    <>
                      <div className="grid gap-6 md:grid-cols-2">
                        <Input
                          label="First name"
                          value={profileForm.firstName}
                          onChange={(e) =>
                            setProfileForm({
                              ...profileForm,
                              firstName: e.target.value,
                            })
                          }
                        />
                        <Input
                          label="Last name"
                          value={profileForm.lastName}
                          onChange={(e) =>
                            setProfileForm({
                              ...profileForm,
                              lastName: e.target.value,
                            })
                          }
                        />
                      </div>

                      {(profileForm.firstName.trim() !== savedProfile.firstName ||
                        profileForm.lastName.trim() !== savedProfile.lastName) && (
                        <Button
                          className="mt-6"
                          variant="primary"
                          icon={<SaveIcon fontSize="small" />}
                          loading={savingProfile}
                          disabled={!profileForm.firstName.trim()}
                          onClick={handleSaveProfile}
                        >
                          Save changes
                        </Button>
                      )}
                    </>
                  )}
                </>
              )}

              {/* A creator workspace has no Organization tab to set this from — the
                  Organization tab asks for a company profile that does not apply to
                  a workspace of one, but scheduling still needs a real timezone, so
                  it lives here instead for exactly the accounts that need it. */}
              {/* Waits for the account and permissions: until then showOrganizationTab reads
                  false, and a company flashed this creator-only section. */}
              {user && !permissionsLoading && !showOrganizationTab && (
                <>
                  <hr className="my-6 border-border" />
                  <h2 className={PANEL_TITLE}>Timezone and country</h2>
                  <p className="mb-4 text-sm text-text-muted">
                    The timezone is when a scheduled post or a category queue actually goes out. The
                    country decides your currency: Nepal shows NPR, everywhere else USD.
                  </p>
                  <div className="grid max-w-3xl gap-4 md:grid-cols-2">
                  <Select
                    label="Timezone"
                    value={orgSettings.timezone || detectedTimezone()}
                    onChange={(e) =>
                      setOrgSettings({
                        ...orgSettings,
                        timezone: e.target.value,
                      })
                    }
                    hint={
                      orgSettings.timezone === detectedTimezone()
                        ? `Matches this device — local time ${localTimeIn(orgSettings.timezone)}`
                        : `Local time ${localTimeIn(orgSettings.timezone)} · this device is ${detectedTimezone()}`
                    }
                  >
                    {timezoneOptions.map((zone) => (
                      <option key={zone} value={zone}>
                        {timezoneLabel(zone)}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Country"
                    value={orgSettings.country}
                    onChange={(e) => setOrgSettings({ ...orgSettings, country: e.target.value })}
                  >
                    <option value="">Select country</option>
                    {COUNTRIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  </div>
                  {orgSettings.timezone !== detectedTimezone() && (
                    <Button
                      size="sm"
                      className="mt-1"
                      onClick={() =>
                        setOrgSettings({
                          ...orgSettings,
                          timezone: detectedTimezone(),
                        })
                      }
                    >
                      Use {detectedTimezone()}
                    </Button>
                  )}
                  {savedTimezone !== null &&
                    (orgSettings.timezone !== savedTimezone || orgSettings.country !== savedCountry) && (
                    <Button
                      className="mt-4 block"
                      variant="primary"
                      icon={<SaveIcon fontSize="small" />}
                      loading={savingOrg}
                      onClick={handleSaveOrganization}
                    >
                      Save changes
                    </Button>
                  )}
                </>
              )}

              {/* Email addresses.
                  Changing the sign-in address is add -> verify -> promote, so
                  an address can never move without somebody proving they hold
                  the new mailbox. */}
              <hr className="my-8 border-border" />

              <div className="mb-1 flex items-center justify-between gap-4">
                <h3 className="font-bold text-text">Email addresses</h3>
                <Button
                  size="sm"
                  icon={<AddIcon fontSize="small" />}
                  onClick={() => {
                    setNewEmail('');
                    setEmailError(null);
                    setAddEmailOpen(true);
                  }}
                  disabled={emails.length >= 5}
                >
                  Add email
                </Button>
              </div>
              <p className="mb-4 text-sm text-text-muted">
                Your primary address is what you sign in with. Others receive notifications and can
                be promoted once verified.
              </p>

              {emailsLoading ? (
                <div className="flex justify-center py-8">
                  <Loading />
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {emails.map((row) => {
                    const busy = busyEmailId === row.id;

                    return (
                      <div
                        key={row.id}
                        className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-4"
                      >
                        <EmailIcon fontSize="small" className="text-subtle" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-text">{row.email}</p>
                          <div className="mt-1.5 flex gap-2">
                            {row.isPrimary && (
                              <Badge tone="info">
                                <StarIcon style={{ fontSize: 13 }} />
                                Primary · sign-in
                              </Badge>
                            )}
                            <Badge tone={row.isVerified ? 'success' : 'warning'}>
                              {row.isVerified ? (
                                <CheckCircleIcon style={{ fontSize: 13 }} />
                              ) : (
                                <PendingIcon style={{ fontSize: 13 }} />
                              )}
                              {row.isVerified ? 'Verified' : 'Unverified'}
                            </Badge>
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {!row.isVerified && (
                            <Button
                              size="sm"
                              icon={<SendIcon fontSize="small" />}
                              loading={busy}
                              onClick={() => handleResendVerification(row)}
                            >
                              {busy ? 'Sending…' : 'Resend link'}
                            </Button>
                          )}
                          {row.isVerified && !row.isPrimary && (
                            <Button
                              size="sm"
                              icon={<StarOutlineIcon fontSize="small" />}
                              loading={busy}
                              onClick={() => handleSetPrimaryEmail(row)}
                            >
                              {busy ? 'Switching…' : 'Make primary'}
                            </Button>
                          )}
                          {!row.isPrimary && (
                            <Tooltip title="Remove">
                              <IconButton
                                label={`Remove ${row.email}`}
                                className="hover:text-danger"
                                disabled={busy}
                                onClick={() => setEmailToRemove(row)}
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <hr className="my-8 border-border" />
              <h3 className="mb-1 font-bold text-text">Password</h3>
              <p className="mb-4 text-sm text-text-muted">
                Signing out of other devices is under Security.
              </p>
              <Button onClick={openPasswordDialog}>Change password</Button>
            </CardBody>
          )}

          {/* Refer a friend: the code, what it pays, and what it has paid so far. */}
          {/* Organization Settings */}
          {showOrganizationTab && currentTab === tabIndex('organization') && (
            <CardBody>
              <div className="mb-6 flex items-center gap-6">
                <Avatar src={orgSettings.logoUrl} name={orgSettings.name} size={80} />
                <div>
                  <p className="mb-2 text-sm font-semibold text-text">Organization Logo</p>
                  <label
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted ${
                      loading ? 'pointer-events-none opacity-50' : ''
                    }`}
                  >
                    <PhotoCameraIcon fontSize="small" />
                    {loading ? 'Uploading…' : 'Upload Logo'}
                    <input type="file" hidden accept="image/*" onChange={handleLogoUpload} />
                  </label>
                </div>
              </div>
              <hr className="mb-6 border-border" />

              <div className="grid gap-6 md:grid-cols-2">
                <Input
                  label="Organization Name"
                  value={orgSettings.name}
                  onChange={(e) => setOrgSettings({ ...orgSettings, name: e.target.value })}
                />
                <Input
                  label="Website"
                  value={orgSettings.website}
                  onChange={(e) => setOrgSettings({ ...orgSettings, website: e.target.value })}
                />
                <Select
                  label="Country"
                  value={orgSettings.country}
                  onChange={(e) => setOrgSettings({ ...orgSettings, country: e.target.value })}
                  hint="Decides your currency and billing: Nepal is billed by invoice in NPR, other countries use card checkout in USD."
                >
                  <option value="">Select country</option>
                  {COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Textarea
                  fieldClassName="md:col-span-2"
                  label="Description"
                  rows={3}
                  value={orgSettings.description}
                  onChange={(e) =>
                    setOrgSettings({
                      ...orgSettings,
                      description: e.target.value,
                    })
                  }
                />

                {/* Every zone the runtime knows, as a plain select — a combo box
                    added a search field over a list nobody types into. */}
                <div>
                  <Select
                    label="Timezone"
                    value={orgSettings.timezone || detectedTimezone()}
                    onChange={(e) =>
                      setOrgSettings({
                        ...orgSettings,
                        timezone: e.target.value,
                      })
                    }
                    hint={
                      orgSettings.timezone === detectedTimezone()
                        ? `Matches this device — local time ${localTimeIn(orgSettings.timezone)}`
                        : `Local time ${localTimeIn(orgSettings.timezone)} · this device is ${detectedTimezone()}`
                    }
                  >
                    {timezoneOptions.map((zone) => (
                      <option key={zone} value={zone}>
                        {timezoneLabel(zone)}
                      </option>
                    ))}
                  </Select>
                  {orgSettings.timezone !== detectedTimezone() && (
                    <Button
                      size="sm"
                      className="mt-1"
                      onClick={() =>
                        setOrgSettings({
                          ...orgSettings,
                          timezone: detectedTimezone(),
                        })
                      }
                    >
                      Use {detectedTimezone()}
                    </Button>
                  )}
                </div>

                <Select
                  label="Language"
                  value={orgSettings.language}
                  onChange={(e) => setOrgSettings({ ...orgSettings, language: e.target.value })}
                >
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  <option value="de">German</option>
                  <option value="ja">Japanese</option>
                </Select>
              </div>

              <div className="mt-8 border-t border-border pt-6">
                <p className="text-sm font-semibold text-text">Automatic channel refresh</p>
                <p className="mt-1 text-sm text-text-muted">
                  Import posts and follower figures from your channels on a schedule, read in this
                  organisation&apos;s timezone.
                  {syncQuota && !syncQuota.unlimited && (
                    <>
                      {' '}
                      Your plan allows {syncQuota.max} refresh
                      {syncQuota.max === 1 ? '' : 'es'} a day — {syncQuota.used} used today. The
                      manual Sync button draws on the same allowance.
                    </>
                  )}
                </p>

                <label className="mt-3 flex items-center gap-2 text-sm text-text">
                  <input
                    type="checkbox"
                    checked={orgSettings.autoSyncEnabled}
                    onChange={(e) =>
                      setOrgSettings({
                        ...orgSettings,
                        autoSyncEnabled: e.target.checked,
                      })
                    }
                  />
                  Refresh my channels automatically
                </label>

                {orgSettings.autoSyncEnabled && (
                  <div className="mt-4 flex flex-col gap-2">
                    {orgSettings.autoSyncTimes.length === 0 && (
                      <p className="text-xs text-text-muted">
                        No times set yet, so nothing runs automatically.
                      </p>
                    )}

                    {orgSettings.autoSyncTimes.map((time, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <input
                          type="time"
                          value={time}
                          onChange={(e) => {
                            const times = [...orgSettings.autoSyncTimes];
                            times[index] = e.target.value;
                            setOrgSettings({
                              ...orgSettings,
                              autoSyncTimes: times,
                            });
                          }}
                          className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-text"
                        />
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setOrgSettings({
                              ...orgSettings,
                              autoSyncTimes: orgSettings.autoSyncTimes.filter(
                                (_, i) => i !== index,
                              ),
                            })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ))}

                    {(() => {
                      const atCeiling =
                        Boolean(syncQuota) &&
                        !syncQuota!.unlimited &&
                        orgSettings.autoSyncTimes.length >= syncQuota!.max;

                      return (
                        <div>
                          <Button
                            variant="secondary"
                            disabled={atCeiling}
                            title={
                              atCeiling
                                ? 'Your plan does not allow more refreshes a day — upgrade to schedule another.'
                                : undefined
                            }
                            onClick={() =>
                              setOrgSettings({
                                ...orgSettings,
                                autoSyncTimes: [...orgSettings.autoSyncTimes, '02:00'],
                              })
                            }
                          >
                            Add a time
                          </Button>
                          {atCeiling && (
                            <p className="mt-2 text-xs text-text-muted">
                              That is every refresh your plan includes. Upgrade to schedule more.
                            </p>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              <Button
                className="mt-6"
                variant="primary"
                icon={<SaveIcon fontSize="small" />}
                onClick={handleSaveOrganization}
                loading={savingOrg}
              >
                Save Changes
              </Button>
            </CardBody>
          )}

          {/* Approval Workflow */}
          {showApprovalsTab && currentTab === tabIndex('approvals') && (
            <CardBody>
              <h2 className="mb-1 text-lg font-semibold text-text">Approval Workflow</h2>
              <p className="mb-6 text-sm text-text-muted">
                Control whether posts need sign-off before they go live, and what happens when an
                unapproved post reaches its scheduled time.
              </p>

              {!approvalsInPlan && (
                <Alert tone="warning" className="mb-6" title="Not part of your plan">
                  Approval workflows aren&apos;t included in {planLimits.name || 'your'} plan, so
                  posts are <strong>not</strong> held for review, whatever is set below.
                  {approvalSettings.requireApproval
                    ? ' A requirement is still saved from before, but it has no effect: anyone who can write posts can publish them. If you move to a plan with approvals it would start applying, so clear it unless you want that.'
                    : ' Move to a plan that includes approvals to use them.'}
                  {approvalSettings.requireApproval && (
                    <span className="mt-3 block">
                      <Button size="sm" onClick={handleClearLeftoverApproval} loading={savingApproval}>
                        Clear the saved requirement
                      </Button>
                    </span>
                  )}
                </Alert>
              )}

              {approvalsInPlan && (
              <>

              <SettingRow
                title="Require approval before publishing"
                description="Users who can publish (admins and managers, by default) keep scheduling directly. Everyone else creates a draft that keeps their chosen date and time and waits for approval."
                control={
                  <Switch
                    label="Require approval before publishing"
                    checked={approvalSettings.requireApproval}
                    // Off is always allowed (to clear a leftover); on needs the plan.
                    disabled={!approvalsInPlan && !approvalSettings.requireApproval}
                    onChange={(checked) =>
                      setApprovalSettings({
                        ...approvalSettings,
                        requireApproval: checked,
                      })
                    }
                  />
                }
              />

              <h3 className="mb-2 mt-6 font-semibold text-text">
                When the scheduled time passes without approval
              </h3>
              <div className="flex flex-col gap-3">
                {(
                  [
                    [
                      'reject',
                      'Reject the post',
                      'The post is marked rejected and never published. Its author is emailed.',
                    ],
                    [
                      'publish',
                      'Publish it anyway',
                      'The post goes out late, without approval, as soon as the missed slot is noticed (checked every 5 minutes).',
                    ],
                  ] as [string, string, string][]
                ).map(([value, label, detail]) => (
                  <label
                    key={value}
                    className={`flex cursor-pointer items-start gap-2 ${
                      approvalSettings.requireApproval && approvalsInPlan
                        ? ''
                        : 'cursor-not-allowed opacity-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="onMissedSchedule"
                      value={value}
                      checked={approvalSettings.onMissedSchedule === value}
                      disabled={!approvalSettings.requireApproval || !approvalsInPlan}
                      onChange={(e) =>
                        setApprovalSettings({
                          ...approvalSettings,
                          onMissedSchedule: e.target.value as 'reject' | 'publish',
                        })
                      }
                      className="mt-1 accent-[var(--accent)]"
                    />
                    <span>
                      <span className="block text-sm text-text">{label}</span>
                      <span className="block text-xs text-text-muted">{detail}</span>
                    </span>
                  </label>
                ))}
              </div>

              {approvalsInPlan && !approvalSettings.requireApproval && (
                <Alert tone="info" className="mt-4">
                  These rules only apply while approval is required.
                </Alert>
              )}

              <Button
                className="mt-8"
                variant="primary"
                icon={<SaveIcon fontSize="small" />}
                onClick={handleSaveApproval}
                loading={savingApproval}
              >
                Save Changes
              </Button>
              </>
              )}
            </CardBody>
          )}

          {/* Notification Settings */}
          {currentTab === tabIndex('notifications') && (
            <CardBody>
              <h2 className={PANEL_TITLE}>Email Notifications</h2>

              <SettingRow
                title="Enable email notifications"
                control={
                  <Switch
                    label="Enable email notifications"
                    checked={notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        emailNotifications: checked,
                      })
                    }
                  />
                }
              />

              <h3 className="mb-2 mt-6 text-sm font-semibold text-text">Post Notifications</h3>

              <SettingRow
                title="Post successfully published"
                control={
                  <Switch
                    label="Post successfully published"
                    checked={notificationSettings.postPublished}
                    disabled={!notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        postPublished: checked,
                      })
                    }
                  />
                }
              />
              <SettingRow
                title="Post failed to publish"
                control={
                  <Switch
                    label="Post failed to publish"
                    checked={notificationSettings.postFailed}
                    disabled={!notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        postFailed: checked,
                      })
                    }
                  />
                }
              />

              <SettingRow
                title="AI editor replies"
                description="What you asked the video editor's AI, what it replied and what it changed."
                control={
                  <Switch
                    label="AI editor replies"
                    checked={notificationSettings.aiAssistantReplies}
                    disabled={!notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        aiAssistantReplies: checked,
                      })
                    }
                  />
                }
              />

              <h3 className="mb-2 mt-6 text-sm font-semibold text-text">Reports</h3>

              <SettingRow
                title="Weekly performance report"
                control={
                  <Switch
                    label="Weekly performance report"
                    checked={notificationSettings.weeklyReport}
                    disabled={!notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        weeklyReport: checked,
                      })
                    }
                  />
                }
              />
              <SettingRow
                title="Monthly performance report"
                control={
                  <Switch
                    label="Monthly performance report"
                    checked={notificationSettings.monthlyReport}
                    disabled={!notificationSettings.emailNotifications}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        monthlyReport: checked,
                      })
                    }
                  />
                }
              />
              <SettingRow
                title="Marketing emails and product updates"
                control={
                  <Switch
                    label="Marketing emails and product updates"
                    checked={notificationSettings.marketingEmails}
                    onChange={(checked) =>
                      setNotificationSettings({
                        ...notificationSettings,
                        marketingEmails: checked,
                      })
                    }
                  />
                }
              />

              <Button
                className="mt-6"
                variant="primary"
                icon={<SaveIcon fontSize="small" />}
                onClick={handleSaveNotifications}
                loading={savingNotifications}
              >
                Save Preferences
              </Button>
            </CardBody>
          )}

          {currentTab === tabIndex('activity') && (
            <CardBody>
              <h2 className="mb-1 text-lg font-semibold text-text">Your activity</h2>
              <p className="mb-6 text-sm text-text-muted">
                Everything this account has changed, newest first. Only you can see this, whatever
                your role. Kept for 90 days.
              </p>

              {activityLoading ? (
                <div className="flex justify-center py-8">
                  <Loading />
                </div>
              ) : activity.length === 0 ? (
                <p className="text-sm text-text-muted">Nothing recorded yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {activity.map((entry) => (
                    <li key={entry.id} className="flex items-start gap-3 py-3">
                      <Badge
                        tone={ACTIVITY_CATEGORY_TONES[entry.category] ?? 'neutral'}
                        className="mt-0.5 min-w-[96px] justify-center"
                      >
                        {ACTIVITY_CATEGORY_LABELS[entry.category] ?? 'Other'}
                      </Badge>
                      <div>
                        <p className="text-sm font-medium text-text">{entry.title}</p>
                        <p className="text-xs text-text-muted">
                          {formatDateTime(entry.createdAt)}
                          {entry.ipAddress ? ` · ${entry.ipAddress}` : ''}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          )}

          {currentTab === tabIndex('security') && (
            <CardBody>
              <h2 className={PANEL_TITLE}>Security Preferences</h2>

              <SettingRow
                title={
                  <span className="flex items-center gap-2">
                    Enable Two-Factor Authentication (2FA)
                    {securitySettings.twoFactorEnabled && <Badge tone="success">Enabled</Badge>}
                  </span>
                }
                description="Require a code from an authenticator app (Google Authenticator, Authy, 1Password…) when signing in."
                control={
                  <Switch
                    label="Enable Two-Factor Authentication"
                    checked={securitySettings.twoFactorEnabled}
                    onChange={handleToggle2FA}
                  />
                }
              />

              <div className="mt-6 max-w-md">
                <Input
                  label="Session Timeout (minutes)"
                  type="number"
                  min={1}
                  max={1440}
                  value={securitySettings.sessionTimeout}
                  onChange={(e) =>
                    setSecuritySettings({
                      ...securitySettings,
                      sessionTimeout: parseInt(e.target.value) || 30,
                    })
                  }
                  hint="Automatically log out after this many minutes of inactivity (1–1440)"
                />
              </div>

              <hr className="my-6 border-border" />

              <h3 className="mb-2 text-sm font-semibold text-text">Password</h3>
              <Button onClick={openPasswordDialog}>Change Password</Button>

              <hr className="my-6 border-border" />

              {/* Login Sessions / Devices */}
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-text">Login Sessions &amp; Devices</p>
                  <p className="text-xs text-text-muted">
                    Devices currently signed in to your account. If you don&apos;t recognize one,
                    sign it out.
                  </p>
                </div>
                <div className="flex gap-2">
                  <Tooltip title="Refresh">
                    <IconButton
                      label="Refresh sessions"
                      onClick={loadSessions}
                      disabled={sessionsLoading}
                    >
                      <RefreshIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<LogoutIcon fontSize="small" />}
                    loading={revokingAll}
                    disabled={sessions.filter((s) => !s.isCurrent).length === 0}
                    onClick={handleRevokeAllOthers}
                  >
                    Sign out all other devices
                  </Button>
                </div>
              </div>

              {sessionsLoading ? (
                <div className="flex justify-center py-8">
                  <Loading />
                </div>
              ) : sessions.length === 0 ? (
                <Alert tone="info" className="mt-2">
                  No active sessions found.
                </Alert>
              ) : (
                <ul className="mt-2 flex flex-col gap-3">
                  {sessions.map((session) => (
                    <li
                      key={session.id}
                      className={`flex items-center gap-3 rounded-xl border p-4 ${
                        session.isCurrent ? 'border-brand bg-surface-muted' : 'border-border'
                      }`}
                    >
                      <span
                        className={`grid size-10 shrink-0 place-items-center rounded-full ${
                          session.isCurrent
                            ? 'bg-brand text-white'
                            : 'bg-surface-sunken text-text-muted'
                        }`}
                      >
                        <DeviceTypeIcon type={session.deviceType} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-text">
                          {session.browser} · {session.os}
                        </p>
                        <p className="flex items-center gap-1 text-xs text-text-muted">
                          <LocationOnIcon style={{ fontSize: 14 }} />
                          {session.location || 'Unknown location'}
                          {session.ipAddress ? ` · ${session.ipAddress}` : ''}
                        </p>
                        <p className="text-xs text-text-muted">
                          {session.device} · Last active {formatDateTime(session.lastActiveAt)}
                        </p>
                      </div>
                      {session.isCurrent ? (
                        <Badge tone="info">This device</Badge>
                      ) : (
                        <Tooltip title="Sign out this device">
                          <IconButton
                            label="Sign out this device"
                            className="text-danger"
                            onClick={() => handleRevokeSession(session.id)}
                            disabled={revokingId === session.id}
                          >
                            <LogoutIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <hr className="my-6 border-border" />

              <Button
                variant="primary"
                icon={<SaveIcon fontSize="small" />}
                onClick={handleSaveSecurity}
                loading={savingSecurity}
              >
                Save Security Settings
              </Button>
              <p className="mt-2 text-xs text-text-muted">
                Saves your session timeout. Two-factor authentication is applied immediately when
                you enable or disable it above.
              </p>
            </CardBody>
          )}

          {/* Appearance Settings */}
          {currentTab === tabIndex('appearance') && (
            <CardBody>
              <h2 className="mb-1 text-lg font-semibold text-text">Appearance &amp; Theme</h2>
              <p className="mb-6 text-sm text-text-muted">
                Choose how Soocify looks. &quot;System&quot; follows your device&apos;s light/dark
                setting automatically.
              </p>

              <div className="grid gap-4 sm:grid-cols-3">
                {(
                  [
                    {
                      value: 'light',
                      label: 'Light',
                      icon: <LightModeIcon />,
                      desc: 'Bright background',
                    },
                    {
                      value: 'dark',
                      label: 'Dark',
                      icon: <DarkModeIcon />,
                      desc: 'Easy on the eyes',
                    },
                    {
                      value: 'system',
                      label: 'System',
                      icon: <SystemModeIcon />,
                      desc: 'Match your device',
                    },
                  ] as {
                    value: ThemePreference;
                    label: string;
                    icon: React.ReactNode;
                    desc: string;
                  }[]
                ).map((opt) => {
                  const selected = themePreference === opt.value;

                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setThemePreference(opt.value)}
                      className={`relative rounded-xl border-2 py-6 text-center transition-colors ${
                        selected ? 'border-brand' : 'border-border hover:border-brand/50'
                      }`}
                    >
                      {selected && (
                        <span className="absolute right-2 top-2 grid size-[22px] place-items-center rounded-full bg-brand text-white">
                          <CheckIcon style={{ fontSize: 16 }} />
                        </span>
                      )}
                      <span
                        className={`mb-3 inline-grid size-12 place-items-center rounded-xl ${
                          selected ? 'bg-brand text-white' : 'bg-surface-muted text-text-muted'
                        }`}
                      >
                        {opt.icon}
                      </span>
                      <span className="block font-semibold text-text">{opt.label}</span>
                      <span className="block text-xs text-text-muted">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>

              <p className="mt-6 text-xs text-text-muted">
                Currently showing <strong>{resolvedThemeMode === 'dark' ? 'Dark' : 'Light'}</strong>{' '}
                mode
                {themePreference === 'system' ? ' (from your device settings).' : '.'} Your choice
                is saved on this device and also available from the toggle in the top bar.
              </p>
            </CardBody>
          )}

          {eeSettingsPanels.map((panel) =>
            currentTab === tabIndex(panel.key) ? (
              <CardBody key={panel.key}>{panel.render()}</CardBody>
            ) : null,
          )}
        </Card>

        {/* Change Password dialog */}
        <Modal
          open={pwDialogOpen}
          onClose={() => !pwSaving && setPwDialogOpen(false)}
          size="sm"
          title="Change Password"
          footer={
            <>
              <Button onClick={() => setPwDialogOpen(false)} disabled={pwSaving}>
                Cancel
              </Button>
              <Button variant="primary" onClick={handleChangePassword} loading={pwSaving}>
                Change Password
              </Button>
            </>
          }
        >
          {pwError && (
            <Alert tone="danger" className="mb-4">
              {pwError}
            </Alert>
          )}
          <div className="flex flex-col gap-4">
            <Input
              label="Current Password"
              type="password"
              autoComplete="current-password"
              value={pwForm.current}
              onChange={(e) => setPwForm({ ...pwForm, current: e.target.value })}
            />
            <Input
              label="New Password"
              type="password"
              autoComplete="new-password"
              value={pwForm.next}
              onChange={(e) => setPwForm({ ...pwForm, next: e.target.value })}
              hint="At least 8 characters"
            />
            <Input
              label="Confirm New Password"
              type="password"
              autoComplete="new-password"
              value={pwForm.confirm}
              onChange={(e) => setPwForm({ ...pwForm, confirm: e.target.value })}
            />
          </div>
          <p className="mt-4 text-xs text-text-muted">
            For your security, you&apos;ll be signed out of all devices and need to sign in again.
          </p>
        </Modal>

        {/* Enable 2FA dialog */}
        <Modal
          open={twoFADialogOpen}
          onClose={() => !twoFABusy && twoFAStep === 'verify' && setTwoFADialogOpen(false)}
          size="sm"
          title={
            twoFAStep === 'verify' ? 'Set up Two-Factor Authentication' : 'Save Your Recovery Codes'
          }
          footer={
            twoFAStep === 'verify' ? (
              <>
                <Button onClick={() => setTwoFADialogOpen(false)} disabled={twoFABusy}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={handleConfirmEnable2FA}
                  loading={twoFABusy && !!twoFASetup}
                  disabled={!twoFASetup}
                >
                  Verify &amp; Enable
                </Button>
              </>
            ) : (
              <Button variant="primary" onClick={finish2FASetup}>
                Done
              </Button>
            )
          }
        >
          {twoFAStep === 'verify' ? (
            <>
              {twoFAError && (
                <Alert tone="danger" className="mb-4">
                  {twoFAError}
                </Alert>
              )}
              <p className="mb-4 text-text">
                Scan this QR code with your authenticator app, then enter the 6-digit code to
                confirm.
              </p>
              {twoFABusy && !twoFASetup ? (
                <div className="flex justify-center py-8">
                  <Loading />
                </div>
              ) : twoFASetup ? (
                <div className="flex flex-col items-center gap-4">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={twoFASetup.qrCode} alt="2FA QR code" width={180} height={180} />
                  <p className="text-center text-xs text-text-muted">
                    Can&apos;t scan? Enter this key manually:
                  </p>
                  <Badge className="font-mono">{twoFASetup.secret}</Badge>
                  <Input
                    fieldClassName="w-full"
                    label="6-digit code"
                    value={twoFACode}
                    onChange={(e) => setTwoFACode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    inputMode="numeric"
                    maxLength={6}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <Alert tone="warning" className="mb-4">
                Store these somewhere safe. Each code can be used once to sign in if you lose access
                to your authenticator. They won&apos;t be shown again.
              </Alert>
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-surface-muted p-4 font-mono">
                {recoveryCodes.map((c) => (
                  <p key={c} className="text-sm text-text">
                    {c}
                  </p>
                ))}
              </div>
              <Button
                size="sm"
                className="mt-2"
                onClick={() => navigator.clipboard?.writeText(recoveryCodes.join('\n'))}
              >
                Copy codes
              </Button>
            </>
          )}
        </Modal>

        {/* Disable 2FA dialog */}
        <Modal
          open={disable2FAOpen}
          onClose={() => !disableBusy && setDisable2FAOpen(false)}
          size="sm"
          title="Disable Two-Factor Authentication"
          footer={
            <>
              <Button onClick={() => setDisable2FAOpen(false)} disabled={disableBusy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={handleConfirmDisable2FA} loading={disableBusy}>
                Disable 2FA
              </Button>
            </>
          }
        >
          {disable2FAError && (
            <Alert tone="danger" className="mb-4">
              {disable2FAError}
            </Alert>
          )}
          <p className="mb-4 text-text">
            Enter a current code from your authenticator app (or a recovery code) to turn off 2FA.
          </p>
          <Input
            label="Authentication or recovery code"
            value={disableCode}
            onChange={(e) => setDisableCode(e.target.value)}
          />
        </Modal>

        {/* Add an email address */}
        <Modal
          open={addEmailOpen}
          onClose={() => !addingEmail && setAddEmailOpen(false)}
          size="sm"
          title="Add an email address"
          footer={
            <>
              <Button onClick={() => setAddEmailOpen(false)} disabled={addingEmail}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon={<SendIcon fontSize="small" />}
                onClick={handleAddEmail}
                loading={addingEmail}
                disabled={!newEmail.trim()}
              >
                {addingEmail ? 'Sending…' : 'Send verification link'}
              </Button>
            </>
          }
        >
          <p className="mb-4 text-text">
            We will send a verification link to this address. It is added to your account once you
            open that link.
          </p>
          <Input
            autoFocus
            type="email"
            label="Email address"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !addingEmail) handleAddEmail();
            }}
            error={emailError}
            disabled={addingEmail}
          />
        </Modal>

        {/* Remove an email address */}
        <Modal
          open={Boolean(emailToRemove)}
          onClose={() => !busyEmailId && setEmailToRemove(null)}
          size="sm"
          title="Remove this address?"
          footer={
            <>
              <Button onClick={() => setEmailToRemove(null)} disabled={Boolean(busyEmailId)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                icon={<DeleteIcon fontSize="small" />}
                onClick={handleRemoveEmail}
                loading={Boolean(busyEmailId)}
              >
                {busyEmailId ? 'Removing…' : 'Remove'}
              </Button>
            </>
          }
        >
          <p className="text-text">
            <strong>{emailToRemove?.email}</strong> will stop receiving notifications from your
            account. You can add it again later.
          </p>
        </Modal>
      </div>
    </>
  );
}
