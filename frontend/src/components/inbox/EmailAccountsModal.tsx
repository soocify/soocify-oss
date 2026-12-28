'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/services/api';
import { OpenInNew, Upgrade as UpgradeIcon } from '@/components/icons';
import { Alert, Badge, Button, Input, Loading, Modal, Select, Switch, Textarea } from '@/components/ui';
import {
  SignatureIconBadges,
  SignatureLinksEditor,
  SignaturePreview,
  getSignaturePlatform,
  isValidSignatureUrl,
  sanitizeSignatureLinks,
  type ConnectedSocialAccountOption,
  type SignatureLink,
} from './SignatureSocialLinks';

export type EmailAuthType = 'password' | 'oauth_microsoft' | 'oauth_google' | 'oauth_zoho' | 'oauth_yahoo';
export type EmailOAuthProvider = 'microsoft' | 'google' | 'zoho' | 'yahoo';

export interface EmailAccount {
  id: string;
  emailAddress: string;
  displayName: string | null;
  authType?: EmailAuthType;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasPassword: boolean;
  signature: string | null;
  signatureLinks?: SignatureLink[] | null;
  importMode: 'replies' | 'all';
  isActive: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  historyImport?: EmailHistoryImport | null;
}

export interface EmailHistoryImport {
  status: 'running' | 'done' | 'failed' | 'cancelled';
  since: string;
  phase: 'inbox' | 'sent';
  total: number;
  scanned: number;
  imported: number;
  capped: boolean;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const ZOHO_REGIONS = [
  { id: 'com', label: 'Global / US (.com)', mailHost: 'mail.zoho.com' },
  { id: 'eu', label: 'Europe (.eu)', mailHost: 'mail.zoho.eu' },
  { id: 'in', label: 'India (.in)', mailHost: 'mail.zoho.in' },
  { id: 'com.au', label: 'Australia (.com.au)', mailHost: 'mail.zoho.com.au' },
  { id: 'jp', label: 'Japan (.jp)', mailHost: 'mail.zoho.jp' },
  { id: 'ca', label: 'Canada (.ca)', mailHost: 'mail.zohocloud.ca' },
] as const;

const zohoMailSettingsUrl = (regionId: string) => {
  const host = ZOHO_REGIONS.find((r) => r.id === regionId)?.mailHost || 'mail.zoho.com';
  return `https://${host}/zm/#settings/all/mailaccounts`;
};

const PRESET_TO_OAUTH_PROVIDER: Partial<Record<string, EmailOAuthProvider>> = {
  gmail: 'google',
  outlook: 'microsoft',
  zoho: 'zoho',
  yahoo: 'yahoo',
};

const OAUTH_PROVIDER_META: Record<
  EmailOAuthProvider,
  {
    label: string;
    badge: string;
    title: string;
    description: string;
    buttonLabel: string;
    manualToggleLabel: string;
  }
> = {
  google: {
    label: 'Google',
    badge: 'Google OAuth',
    title: 'Sign in with Google (2-way sync)',
    description: 'Connect Gmail or Google Workspace directly to send emails and receive replies in Soocify — no app password needed.',
    buttonLabel: 'Sign in with Google',
    manualToggleLabel: 'Use an app password instead',
  },
  microsoft: {
    label: 'Microsoft',
    badge: 'Microsoft OAuth',
    title: 'Sign in with Microsoft (2-way sync)',
    description: 'Microsoft 365 blocks IMAP passwords — sign in directly to send emails and receive replies in Soocify.',
    buttonLabel: 'Sign in with Microsoft',
    manualToggleLabel: 'Use an app password instead (personal accounts only)',
  },
  zoho: {
    label: 'Zoho',
    badge: 'Zoho OAuth',
    title: 'Sign in with Zoho Mail (2-way sync)',
    description: 'Connect your Zoho Mail account directly to send emails and receive replies in Soocify.',
    buttonLabel: 'Sign in with Zoho',
    manualToggleLabel: 'Use an app password instead',
  },
  yahoo: {
    label: 'Yahoo',
    badge: 'Yahoo OAuth',
    title: 'Sign in with Yahoo Mail (2-way sync)',
    description: 'Connect Yahoo Mail directly to send emails and receive replies in Soocify — no app password needed.',
    buttonLabel: 'Sign in with Yahoo',
    manualToggleLabel: 'Use an app password instead',
  },
};

function authTypeToOAuthProvider(authType?: EmailAuthType): EmailOAuthProvider | null {
  if (authType === 'oauth_microsoft') return 'microsoft';
  if (authType === 'oauth_google') return 'google';
  if (authType === 'oauth_zoho') return 'zoho';
  if (authType === 'oauth_yahoo') return 'yahoo';
  return null;
}

function OAuthProviderIcon({ provider }: { provider: EmailOAuthProvider }) {
  if (provider === 'microsoft') {
    return (
      <svg viewBox="0 0 21 21" className="h-4 w-4 shrink-0" aria-hidden="true">
        <rect x="1" y="1" width="9" height="9" fill="#F25022" />
        <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
        <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
        <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
      </svg>
    );
  }
  if (provider === 'google') {
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
        <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
        <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
        <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
        <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
      </svg>
    );
  }
  if (provider === 'zoho') {
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
        <rect x="2" y="4" width="20" height="16" rx="3" fill="#FFFFFF" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M4 7l8 6 8-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path fill="currentColor" d="M4 5h4.1l3.9 7.2L15.9 5H20l-6.1 10.6V20h-3.8v-4.4L4 5z" />
    </svg>
  );
}

export interface EmailOverview {
  accounts: EmailAccount[];
  allowed: boolean;
  limit: number;
  costPerEmail: number;
}

interface Preset {
  id: string;
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  /** Where to make an app password, and what to say about it. */
  help?: { text: string; url?: string };
}

/** Server settings for the common providers, so most people only type their address and an app password. */
const PRESETS: Preset[] = [
  {
    id: 'gmail', label: 'Gmail / Google Workspace',
    imapHost: 'imap.gmail.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true,
    help: { text: 'Turn on 2-Step Verification, then create an app password and paste it below.', url: 'https://myaccount.google.com/apppasswords' },
  },
  {
    id: 'outlook', label: 'Outlook / Microsoft 365',
    imapHost: 'outlook.office365.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.office365.com', smtpPort: 587, smtpSecure: false,
  },
  {
    id: 'zoho', label: 'Zoho Mail',
    imapHost: 'imap.zoho.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.zoho.com', smtpPort: 465, smtpSecure: true,
    help: { text: 'Enable IMAP in Zoho Mail settings, and use an app-specific password if two-factor sign-in is on.' },
  },
  {
    id: 'yahoo', label: 'Yahoo Mail',
    imapHost: 'imap.mail.yahoo.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465, smtpSecure: true,
    help: { text: 'Generate an app password under Account security.', url: 'https://login.yahoo.com/account/security' },
  },
  {
    id: 'icloud', label: 'iCloud Mail',
    imapHost: 'imap.mail.me.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.mail.me.com', smtpPort: 587, smtpSecure: false,
    help: { text: 'Create an app-specific password for your Apple Account.', url: 'https://account.apple.com' },
  },
  {
    id: 'custom', label: 'Other (hosting, cPanel, own server)',
    imapHost: '', imapPort: 993, imapSecure: true, smtpHost: '', smtpPort: 465, smtpSecure: true,
    help: { text: 'Your host lists these as "IMAP" and "SMTP" (or "outgoing") server settings.' },
  },
];

type Form = {
  emailAddress: string;
  displayName: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  imapUser: string;
  imapPassword: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  signature: string;
  signatureLinks: SignatureLink[];
  importMode: 'replies' | 'all';
};

const emptyForm = (preset: Preset = PRESETS[0]): Form => ({
  emailAddress: '',
  displayName: '',
  imapHost: preset.imapHost,
  imapPort: preset.imapPort,
  imapSecure: preset.imapSecure,
  imapUser: '',
  imapPassword: '',
  smtpHost: preset.smtpHost,
  smtpPort: preset.smtpPort,
  smtpSecure: preset.smtpSecure,
  smtpUser: '',
  smtpPassword: '',
  signature: '',
  signatureLinks: [],
  importMode: 'replies',
});

const errorText = (err: any, fallback: string) => {
  const details = err?.response?.data?.data;
  if (Array.isArray(details) && details.length > 0 && typeof details[0] === 'string') {
    return details.join(', ');
  }
  const message = err?.response?.data?.message;
  return Array.isArray(message) ? message.join(', ') : message || fallback;
};

const timeAgo = (iso: string | null) => {
  if (!iso) return 'never';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : new Date(iso).toLocaleDateString();
};

/**
 * Inbox → Email: connect mailboxes over IMAP/SMTP. Replies to emails sent from
 * Soocify come back into the inbox; optionally all new mail does.
 */
export function EmailAccountsModal({
  open,
  onClose,
  canManage,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  canManage: boolean;
  onChanged?: (overview: EmailOverview) => void;
}) {
  const router = useRouter();
  const [overview, setOverview] = useState<EmailOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id?: string;
    authType?: EmailAuthType;
    form: Form;
    preset: string;
    hadSignatureLinks?: boolean;
  } | null>(null);
  const [outlookAccountType, setOutlookAccountType] = useState<'m365' | 'personal' | null>(null);
  const [zohoRegion, setZohoRegion] = useState<string>('com');
  const [showManualForm, setShowManualForm] = useState(false);
  const [showLimitUpgrade, setShowLimitUpgrade] = useState(false);
  const [socialAccounts, setSocialAccounts] = useState<ConnectedSocialAccountOption[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ imap: string | null; smtp: string | null; ok: boolean } | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const goToUpgrade = () => {
    setEditing(null);
    setShowLimitUpgrade(false);
    onClose();
    router.push('/subscribe');
  };

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const { data } = await api.getEmailAccounts();
      setOverview(data);
      onChangedRef.current?.(data);
      setError(null);
    } catch (err) {
      setError(errorText(err, 'Could not load mailboxes'));
    } finally {
      setLoading(false);
    }
  }, []);

  // While an import runs, refresh its progress every few seconds.
  const importing = Boolean(overview?.accounts.some((a) => a.historyImport?.status === 'running'));
  useEffect(() => {
    if (!open || !importing) return;
    const id = window.setInterval(() => load({ silent: true }), 3000);
    return () => window.clearInterval(id);
  }, [open, importing, load]);

  useEffect(() => {
    if (!open) return;
    setShowLimitUpgrade(false);
    setUpgradeError(false);
    load();
    api
      .getSocialAccounts()
      .then((res) => {
        const list = Array.isArray(res?.data) ? res.data : Array.isArray(res?.data?.data) ? res.data.data : [];
        setSocialAccounts(list);
      })
      .catch(() => setSocialAccounts([]));
  }, [open, load]);

  const startAdd = () => {
    if (overview && !overview.allowed) {
      goToUpgrade();
      return;
    }
    if (atLimit) {
      setShowLimitUpgrade(true);
      return;
    }
    setShowLimitUpgrade(false);
    setUpgradeError(false);
    setError(null);
    setOutlookAccountType(null);
    setZohoRegion('com');
    setShowManualForm(false);
    setEditing({ form: emptyForm(), preset: PRESETS[0].id, hadSignatureLinks: false });
    setShowAdvanced(false);
    setTestResult(null);
  };

  const startEdit = (account: EmailAccount) => {
    const preset = PRESETS.find((p) => p.imapHost === account.imapHost && p.smtpHost === account.smtpHost)?.id || 'custom';
    const existingLinks = Array.isArray(account.signatureLinks) ? account.signatureLinks : [];
    setShowLimitUpgrade(false);
    setUpgradeError(false);
    setError(null);
    setOutlookAccountType(null);
    setZohoRegion('com');
    setShowManualForm(!authTypeToOAuthProvider(account.authType));
    setEditing({
      id: account.id,
      authType: account.authType || 'password',
      preset,
      hadSignatureLinks: existingLinks.length > 0,
      form: {
        emailAddress: account.emailAddress,
        displayName: account.displayName || '',
        imapHost: account.imapHost,
        imapPort: account.imapPort,
        imapSecure: account.imapSecure,
        imapUser: account.imapUser,
        imapPassword: '',
        smtpHost: account.smtpHost,
        smtpPort: account.smtpPort,
        smtpSecure: account.smtpSecure,
        smtpUser: account.smtpUser,
        smtpPassword: '',
        signature: account.signature || '',
        signatureLinks: existingLinks,
        importMode: account.importMode,
      },
    });
    setShowAdvanced(preset === 'custom');
    setTestResult(null);
  };

  const choosePreset = (id: string) => {
    if (!editing) return;
    const preset = PRESETS.find((p) => p.id === id) || PRESETS[PRESETS.length - 1];
    setOutlookAccountType(null);
    setZohoRegion('com');
    setShowManualForm(false);
    setEditing({
      ...editing,
      preset: id,
      form: {
        ...editing.form,
        imapHost: preset.imapHost, imapPort: preset.imapPort, imapSecure: preset.imapSecure,
        smtpHost: preset.smtpHost, smtpPort: preset.smtpPort, smtpSecure: preset.smtpSecure,
      },
    });
    setShowAdvanced(id === 'custom');
  };

  const startOAuth = async (provider: EmailOAuthProvider, accountId?: string) => {
    if (overview && !overview.allowed) {
      goToUpgrade();
      return;
    }
    if (!accountId && atLimit) {
      setShowLimitUpgrade(true);
      return;
    }
    const meta = OAUTH_PROVIDER_META[provider];
    setBusy(`oauth-${provider}`);
    setError(null);
    setUpgradeError(false);
    try {
      const returnTo = typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/inbox';
      const { data } = await api.getEmailOAuthUrl(provider, {
        ...(provider === 'microsoft' ? { accountType: outlookAccountType ?? 'm365' } : {}),
        ...(provider === 'zoho' ? { region: zohoRegion } : {}),
        returnTo,
        ...(accountId ? { accountId } : {}),
      });
      const url = data?.url || data?.authUrl || data?.data?.url || data?.data?.authUrl;
      if (!url) {
        setError(`${meta.label} OAuth URL was not returned by the server.`);
        setBusy(null);
        return;
      }
      window.location.href = url;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404 || status === 501) {
        setError(`${meta.label} OAuth sign-in is not enabled on the backend yet.`);
      } else {
        const msg = errorText(err, `Could not start ${meta.label} sign-in`);
        setUpgradeError(status === 403 || /plan|upgrade|limit/i.test(msg));
        setError(msg);
      }
      setBusy(null);
    }
  };

  /** What the server needs; blank passwords keep the saved ones, blank users mean the address. */
  const payload = (form: Form, forUpdate: boolean, includeEmptySignatureLinks = false) => {
    const cleanLinks = sanitizeSignatureLinks(form.signatureLinks);
    if (forUpdate && authTypeToOAuthProvider(editing?.authType)) {
      const oauthPatch: Record<string, any> = {
        displayName: form.displayName.trim() || null,
        signature: form.signature.trim() || null,
        importMode: form.importMode,
      };
      if (cleanLinks.length > 0 || includeEmptySignatureLinks) {
        oauthPatch.signatureLinks = cleanLinks;
      }
      return oauthPatch;
    }
    const body: Record<string, any> = {
      displayName: form.displayName.trim() || null,
      imapHost: form.imapHost.trim(),
      imapPort: Number(form.imapPort),
      imapSecure: form.imapSecure,
      smtpHost: form.smtpHost.trim(),
      smtpPort: Number(form.smtpPort),
      smtpSecure: form.smtpSecure,
      signature: form.signature.trim() || null,
      importMode: form.importMode,
    };
    if (cleanLinks.length > 0 || (forUpdate && includeEmptySignatureLinks)) {
      body.signatureLinks = cleanLinks;
    }
    if (!forUpdate) body.emailAddress = form.emailAddress.trim();
    if (form.imapUser.trim()) body.imapUser = form.imapUser.trim();
    if (form.smtpUser.trim()) body.smtpUser = form.smtpUser.trim();
    if (form.imapPassword) body.imapPassword = form.imapPassword;
    if (form.smtpPassword) body.smtpPassword = form.smtpPassword;
    return body;
  };

  const test = async () => {
    if (!editing) return;
    setBusy('test');
    setTestResult(null);
    try {
      const body = payload(editing.form, false);
      const { data } = await api.testEmailAccount(body, editing.id);
      setTestResult(data);
    } catch (err) {
      setError(errorText(err, 'Could not check the settings'));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!editing) return;
    const invalidLink = editing.form.signatureLinks.find(
      (link) => link.url.trim() && !isValidSignatureUrl(link.url, link.platform),
    );
    if (invalidLink) {
      const meta = getSignaturePlatform(invalidLink.platform);
      setError(`Check your ${meta.label} link — enter a valid URL like ${meta.placeholder}`);
      return;
    }
    setBusy('save');
    setError(null);
    setUpgradeError(false);
    try {
      if (editing.id) {
        await api.updateEmailAccount(editing.id, payload(editing.form, true, Boolean(editing.hadSignatureLinks)));
      } else {
        await api.createEmailAccount(payload(editing.form, false));
      }
      setNotice(editing.id ? 'Mailbox saved.' : 'Mailbox connected. Replies to emails you send will show in the inbox.');
      setEditing(null);
      await load();
    } catch (err: any) {
      const msg = errorText(err, 'Could not save the mailbox');
      const status = err?.response?.status;
      setUpgradeError(status === 403 || /plan|upgrade|limit/i.test(msg));
      setError(msg);
    } finally {
      setBusy(null);
    }
  };

  const toggleActive = async (account: EmailAccount) => {
    setBusy(account.id);
    try {
      await api.updateEmailAccount(account.id, { isActive: !account.isActive });
      await load();
    } catch (err) {
      setError(errorText(err, 'Could not change the mailbox'));
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async (account: EmailAccount) => {
    setBusy(account.id);
    try {
      const { data } = await api.syncEmailAccount(account.id);
      setNotice(data?.lastError ? null : `Checked ${account.emailAddress}: ${data?.stored || 0} new email${data?.stored === 1 ? '' : 's'}.`);
      if (data?.lastError) setError(data.lastError);
      await load();
    } catch (err) {
      setError(errorText(err, 'Could not check the mailbox'));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (account: EmailAccount) => {
    setConfirmRemove(null);
    setBusy(account.id);
    try {
      await api.deleteEmailAccount(account.id);
      await load();
    } catch (err) {
      setError(errorText(err, 'Could not disconnect the mailbox'));
    } finally {
      setBusy(null);
    }
  };

  const atLimit = overview ? overview.limit !== -1 && overview.accounts.length >= overview.limit : false;
  const editingOAuthProvider = editing?.id ? authTypeToOAuthProvider(editing.authType) : null;
  const isOAuthEdit = Boolean(editingOAuthProvider);
  const presetOAuthProvider = editing ? PRESET_TO_OAUTH_PROVIDER[editing.preset] || null : null;
  const isNewOAuthFirst = Boolean(editing && !editing.id && presetOAuthProvider && !showManualForm);
  const preset = editing ? PRESETS.find((p) => p.id === editing.preset) : null;
  const set = (patch: Partial<Form>) => editing && setEditing({ ...editing, form: { ...editing.form, ...patch } });

  return (
    <Modal
      open={open}
      onClose={() => !busy && (editing ? setEditing(null) : onClose())}
      size="lg"
      title={editing ? (editing.id ? 'Mailbox settings' : 'Connect a mailbox') : 'Email'}
      description={
        editing
          ? undefined
          : 'Send email to leads and customers from Soocify, and see their replies in the inbox.'
      }
      footer={
        editing ? (
          <>
            <Button onClick={() => setEditing(null)} disabled={Boolean(busy)}>
              Back
            </Button>
            {!isOAuthEdit && !isNewOAuthFirst && (
              <Button onClick={test} loading={busy === 'test'} disabled={Boolean(busy) && busy !== 'test'}>
                Test connection
              </Button>
            )}
            {!isNewOAuthFirst && (
              <Button variant="primary" onClick={save} loading={busy === 'save'} disabled={Boolean(busy) && busy !== 'save'}>
                {editing.id ? 'Save' : 'Connect'}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button onClick={onClose}>Close</Button>
            {overview && (!overview.allowed || atLimit) && (
              <Button variant="primary" onClick={goToUpgrade}>
                <UpgradeIcon fontSize="small" />
                Upgrade plan
              </Button>
            )}
          </>
        )
      }
    >
      <div className="space-y-4">
        {error && (
          <Alert
            tone="danger"
            onClose={() => {
              setError(null);
              setUpgradeError(false);
            }}
            action={
              upgradeError ? (
                <Button size="sm" variant="primary" onClick={goToUpgrade}>
                  Upgrade plan
                </Button>
              ) : undefined
            }
          >
            {error}
          </Alert>
        )}
        {notice && !editing && (
          <Alert tone="success" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {!editing && (
          <>
            {loading && !overview ? (
              <Loading />
            ) : overview && !overview.allowed ? (
              <div className="rounded-xl border border-border bg-surface-muted/40 p-5 text-center">
                <div className="mx-auto mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full bg-brand/15 text-brand">
                  <UpgradeIcon fontSize="small" />
                </div>
                <h3 className="text-[15px] font-semibold text-text">
                  Upgrade your plan to connect email
                </h3>
                <p className="mx-auto mt-1.5 max-w-md text-[13px] leading-relaxed text-muted">
                  Your current subscription plan does not include connecting email mailboxes to the inbox. Upgrade to
                  connect Gmail, Microsoft 365, Outlook, Zoho, or custom mailboxes.
                </p>
                <div className="mt-4 flex justify-center">
                  <Button variant="primary" onClick={goToUpgrade}>
                    <UpgradeIcon fontSize="small" />
                    Upgrade plan
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
                  <span>
                    {overview?.costPerEmail
                      ? `Each email sent costs ${overview.costPerEmail.toFixed(2)} credits from your balance.`
                      : 'Sending email is free.'}{' '}
                    {overview && overview.limit !== -1 && (
                      <>
                        Your plan allows {overview.limit} mailbox{overview.limit === 1 ? '' : 'es'} ({overview.accounts.length}/{overview.limit} used).
                      </>
                    )}
                  </span>
                  {canManage && (
                    <Button variant="primary" size="sm" onClick={startAdd}>
                      {atLimit ? 'Upgrade to add more' : 'Connect a mailbox'}
                    </Button>
                  )}
                </div>

                {showLimitUpgrade && overview && (
                  <Alert
                    tone="warning"
                    title="Mailbox limit reached"
                    onClose={() => setShowLimitUpgrade(false)}
                    action={
                      <Button size="sm" variant="primary" onClick={goToUpgrade}>
                        <UpgradeIcon fontSize="small" />
                        Upgrade plan
                      </Button>
                    }
                  >
                    Your current plan includes up to {overview.limit} mailbox{overview.limit === 1 ? '' : 'es'}. Upgrade
                    your subscription plan to connect more email accounts.
                  </Alert>
                )}

                {overview?.accounts.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-[13px] text-muted">
                    No mailbox yet. Connect Gmail, Outlook, Zoho, Yahoo, or your own domain&apos;s email with OAuth or an app password.
                  </div>
                )}

                <div className="space-y-2">
                  {overview?.accounts.map((account) => {
                    const accountOAuthProvider = authTypeToOAuthProvider(account.authType);
                    return (
                    <div key={account.id} className="rounded-lg border border-border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-text">{account.emailAddress}</span>
                            {accountOAuthProvider && (
                              <Badge tone="info">{OAUTH_PROVIDER_META[accountOAuthProvider].badge}</Badge>
                            )}
                            {!account.isActive ? (
                              <Badge>Paused</Badge>
                            ) : account.lastError ? (
                              <Badge tone="danger">Needs attention</Badge>
                            ) : (
                              <Badge tone="success">Connected</Badge>
                            )}
                          </div>
                          <div className="text-[12px] text-muted">
                            {account.displayName ? `Sends as "${account.displayName}" · ` : ''}
                            {account.importMode === 'all' ? 'Imports all new mail' : 'Imports replies only'} · checked {timeAgo(account.lastSyncedAt)}
                          </div>
                          {account.signatureLinks && account.signatureLinks.length > 0 && (
                            <div className="mt-2">
                              <SignatureIconBadges links={account.signatureLinks} size="sm" />
                            </div>
                          )}
                        </div>
                        {canManage && (
                          <div className="flex flex-wrap items-center gap-1">
                            {accountOAuthProvider && account.lastError && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => startOAuth(accountOAuthProvider, account.id)}
                                loading={busy === `oauth-${accountOAuthProvider}`}
                              >
                                Reconnect
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" onClick={() => syncNow(account)} loading={busy === account.id} disabled={!account.isActive}>
                              Check now
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => startEdit(account)}>
                              Settings
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => toggleActive(account)}>
                              {account.isActive ? 'Pause' : 'Resume'}
                            </Button>
                            {confirmRemove === account.id ? (
                              <Button size="sm" variant="danger" onClick={() => remove(account)}>
                                Confirm disconnect
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(account.id)}>
                                Disconnect
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                      {account.lastError && <p className="mt-2 text-[12px] text-danger">{account.lastError}</p>}
                      {canManage && account.isActive && (
                        <ImportPastEmails account={account} onChanged={() => load({ silent: true })} onError={setError} />
                      )}
                      {confirmRemove === account.id && (
                        <p className="mt-2 text-[12px] text-muted">
                          Its email conversations are removed from the inbox. Nothing is deleted from the mailbox itself.{' '}
                          <button type="button" className="text-brand hover:underline" onClick={() => setConfirmRemove(null)}>
                            Keep it
                          </button>
                        </p>
                      )}
                    </div>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}

        {editing && (
          <div className="space-y-4">
            {!isOAuthEdit && (
              <Select label="Email provider" value={editing.preset} onChange={(e) => choosePreset(e.target.value)}>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            )}

            {editingOAuthProvider ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-muted/40 p-3">
                  <div>
                    <div className="text-[13px] font-medium text-text">{editing.form.emailAddress}</div>
                    <div className="text-[12px] text-muted">
                      Connected via {OAUTH_PROVIDER_META[editingOAuthProvider].badge} (2-way send &amp; receive sync).
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => startOAuth(editingOAuthProvider, editing.id)}
                    loading={busy === `oauth-${editingOAuthProvider}`}
                  >
                    Reconnect {OAUTH_PROVIDER_META[editingOAuthProvider].label}
                  </Button>
                </div>
                {editingOAuthProvider === 'zoho' && (
                  <Alert tone="info">
                    <span className="font-medium text-text">Mailbox requirement:</span> Make sure{' '}
                    <span className="font-medium text-text">IMAP Access</span> is turned on in Zoho Mail (
                    <span className="font-medium text-text">Settings → Mail Accounts → IMAP Access</span>) so incoming
                    replies sync into Soocify.
                  </Alert>
                )}
              </div>
            ) : presetOAuthProvider ? (
              <div className="space-y-3 rounded-lg border border-border bg-surface-muted/50 p-3.5">
                {presetOAuthProvider === 'microsoft' && (
                  <>
                    <div className="text-[13px] font-medium text-text">
                      Which Microsoft account are you connecting?
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setOutlookAccountType('m365')}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                          outlookAccountType === 'm365'
                            ? 'border-brand bg-brand/10 text-text'
                            : 'border-border bg-surface text-muted hover:border-border-strong hover:text-text'
                        }`}
                      >
                        <div className="text-[13px] font-medium text-text">Microsoft 365 (Work / School)</div>
                        <div className="mt-0.5 text-[12px] text-muted">Custom business domain or work email</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutlookAccountType('personal')}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                          outlookAccountType === 'personal'
                            ? 'border-brand bg-brand/10 text-text'
                            : 'border-border bg-surface text-muted hover:border-border-strong hover:text-text'
                        }`}
                      >
                        <div className="text-[13px] font-medium text-text">Personal Microsoft account</div>
                        <div className="mt-0.5 text-[12px] text-muted">@outlook.com, @hotmail.com, or @live.com</div>
                      </button>
                    </div>
                  </>
                )}

                {presetOAuthProvider === 'zoho' && (
                  <>
                    <Select
                      label="Zoho data center region"
                      value={zohoRegion}
                      onChange={(e) => setZohoRegion(e.target.value)}
                    >
                      {ZOHO_REGIONS.map((region) => (
                        <option key={region.id} value={region.id}>
                          {region.label}
                        </option>
                      ))}
                    </Select>
                    <Alert tone="info">
                      <span className="font-medium text-text">Mailbox requirement:</span> Turn on{' '}
                      <span className="font-medium text-text">IMAP Access</span> in Zoho Mail (
                      <span className="font-medium text-text">Settings → Mail Accounts → IMAP Access</span>) so incoming
                      replies sync into Soocify.{' '}
                      <a
                        className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                        href={zohoMailSettingsUrl(zohoRegion)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open Zoho Mail Settings
                        <OpenInNew size={12} />
                      </a>
                    </Alert>
                  </>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3">
                  <div className="min-w-0 flex-1 text-[12px] text-muted">
                    <div className="text-[13px] font-medium text-text">
                      {OAUTH_PROVIDER_META[presetOAuthProvider].title}
                    </div>
                    {OAUTH_PROVIDER_META[presetOAuthProvider].description}
                  </div>
                  <Button
                    variant="primary"
                    onClick={() => startOAuth(presetOAuthProvider, editing.id)}
                    loading={busy === `oauth-${presetOAuthProvider}`}
                    disabled={(presetOAuthProvider === 'microsoft' && !outlookAccountType) || Boolean(busy)}
                  >
                    <OAuthProviderIcon provider={presetOAuthProvider} />
                    {OAUTH_PROVIDER_META[presetOAuthProvider].buttonLabel}
                  </Button>
                </div>

                {presetOAuthProvider === 'microsoft' && !outlookAccountType && (
                  <p className="text-[12px] text-subtle">
                    Select Microsoft 365 or Personal above to continue with Microsoft sign-in.
                  </p>
                )}

                {!editing.id && (
                  <button
                    type="button"
                    className="text-[12px] text-muted hover:text-text hover:underline"
                    onClick={() => setShowManualForm((v) => !v)}
                  >
                    {showManualForm
                      ? 'Hide manual app password fields'
                      : OAUTH_PROVIDER_META[presetOAuthProvider].manualToggleLabel}
                  </button>
                )}

                {showManualForm && presetOAuthProvider === 'microsoft' && outlookAccountType && (
                  <p className="text-[12px] text-muted">
                    {outlookAccountType === 'm365' ? (
                      <>
                        Note: Microsoft 365 disables app passwords for IMAP.{' '}
                        <a
                          className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                          href="https://mysignins.microsoft.com/security-info"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open Microsoft 365 Security Info
                          <OpenInNew size={12} />
                        </a>
                      </>
                    ) : (
                      <>
                        Turn on two-step verification and create an app password.{' '}
                        <a
                          className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                          href="https://account.live.com/proofs/AppPassword"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open Personal Microsoft Security
                          <OpenInNew size={12} />
                        </a>
                      </>
                    )}
                  </p>
                )}

                {showManualForm && presetOAuthProvider !== 'microsoft' && preset?.help && (
                  <p className="text-[12px] text-muted">
                    {preset.help.text}{' '}
                    {preset.help.url && (
                      <a
                        className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                        href={preset.help.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open
                        <OpenInNew size={12} />
                      </a>
                    )}
                  </p>
                )}
              </div>
            ) : (
              preset?.help && (
                <p className="rounded-lg bg-surface-muted px-3 py-2 text-[13px] text-muted">
                  {preset.help.text}{' '}
                  {preset.help.url && (
                    <a className="text-brand hover:underline" href={preset.help.url} target="_blank" rel="noopener noreferrer">
                      Open
                    </a>
                  )}
                </p>
              )
            )}

            {isOAuthEdit ? (
              <Input
                label="Name recipients see"
                autoComplete="off"
                data-1p-ignore
                value={editing.form.displayName}
                onChange={(e) => set({ displayName: e.target.value })}
                placeholder="Hotel Lakeside"
              />
            ) : (
              !isNewOAuthFirst && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input
                      label="Email address"
                      type="email"
                      autoComplete="off"
                      data-1p-ignore
                      value={editing.form.emailAddress}
                      disabled={Boolean(editing.id)}
                      onChange={(e) => set({ emailAddress: e.target.value })}
                      placeholder="bookings@yourhotel.com"
                    />
                    <Input
                      label="Name recipients see"
                      autoComplete="off"
                      data-1p-ignore
                      value={editing.form.displayName}
                      onChange={(e) => set({ displayName: e.target.value })}
                      placeholder="Hotel Lakeside"
                    />
                    <Input
                      label={editing.id ? 'App password (leave empty to keep)' : 'App password'}
                      type="password"
                      autoComplete="new-password"
                      data-1p-ignore
                      value={editing.form.imapPassword}
                      onChange={(e) => set({ imapPassword: e.target.value })}
                      fieldClassName="sm:col-span-2"
                    />
                  </div>

                  <button type="button" className="text-[13px] text-brand hover:underline" onClick={() => setShowAdvanced((v) => !v)}>
                    {showAdvanced ? 'Hide server settings' : 'Show server settings'}
                  </button>

                  {showAdvanced && (
                    <div className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
                      <p className="text-[12px] font-semibold uppercase tracking-wide text-muted sm:col-span-2">Incoming (IMAP)</p>
                      <Input label="Server" value={editing.form.imapHost} onChange={(e) => set({ imapHost: e.target.value })} placeholder="mail.yourdomain.com" />
                      <Select
                        label="Port and security"
                        value={`${editing.form.imapPort}:${editing.form.imapSecure ? 'ssl' : 'tls'}`}
                        onChange={(e) => {
                          const [port, mode] = e.target.value.split(':');
                          set({ imapPort: Number(port), imapSecure: mode === 'ssl' });
                        }}
                      >
                        <option value="993:ssl">993 · SSL/TLS</option>
                        <option value="143:tls">143 · STARTTLS</option>
                      </Select>
                      <Input
                        label="Username (if not the email address)"
                        value={editing.form.imapUser}
                        onChange={(e) => set({ imapUser: e.target.value })}
                        fieldClassName="sm:col-span-2"
                      />

                      <p className="mt-2 text-[12px] font-semibold uppercase tracking-wide text-muted sm:col-span-2">Outgoing (SMTP)</p>
                      <Input label="Server" value={editing.form.smtpHost} onChange={(e) => set({ smtpHost: e.target.value })} placeholder="mail.yourdomain.com" />
                      <Select
                        label="Port and security"
                        value={`${editing.form.smtpPort}:${editing.form.smtpSecure ? 'ssl' : 'tls'}`}
                        onChange={(e) => {
                          const [port, mode] = e.target.value.split(':');
                          set({ smtpPort: Number(port), smtpSecure: mode === 'ssl' });
                        }}
                      >
                        <option value="465:ssl">465 · SSL/TLS</option>
                        <option value="587:tls">587 · STARTTLS</option>
                        <option value="2525:tls">2525 · STARTTLS</option>
                        <option value="25:tls">25 · STARTTLS</option>
                      </Select>
                      <Input
                        label="Username (if different)"
                        value={editing.form.smtpUser}
                        onChange={(e) => set({ smtpUser: e.target.value })}
                      />
                      <Input
                        label="Password (if different)"
                        type="password"
                        autoComplete="new-password"
                        value={editing.form.smtpPassword}
                        onChange={(e) => set({ smtpPassword: e.target.value })}
                      />
                    </div>
                  )}
                </>
              )
            )}

            {!isNewOAuthFirst && (
              <>
                <Textarea
                  label="Signature"
                  rows={3}
                  maxLength={2000}
                  value={editing.form.signature}
                  onChange={(e) => set({ signature: e.target.value })}
                  placeholder={'Ram Shrestha\nHotel Lakeside, Pokhara\n+977 61 000000'}
                />

                <SignatureLinksEditor
                  links={editing.form.signatureLinks}
                  onChange={(signatureLinks) => set({ signatureLinks })}
                  connectedAccounts={socialAccounts}
                />

                <SignaturePreview
                  signature={editing.form.signature}
                  links={editing.form.signatureLinks}
                />

                <div className="flex items-start gap-3 rounded-lg border border-border p-3">
                  <Switch
                    checked={editing.form.importMode === 'all'}
                    onChange={(on) => set({ importMode: on ? 'all' : 'replies' })}
                    label="Import all new mail"
                  />
                  <div className="text-[13px]">
                    <div className="font-medium text-text">Import all new mail</div>
                    <div className="text-muted">
                      Off: only replies to emails sent from Soocify come in. On: every new email in the inbox becomes a
                      conversation (newsletters and automatic replies are skipped).
                    </div>
                  </div>
                </div>
              </>
            )}

            {testResult && (
              <Alert tone={testResult.ok ? 'success' : 'danger'}>
                {testResult.ok ? 'Both sign-ins worked. You can connect it.' : [testResult.imap, testResult.smtp].filter(Boolean).join(' ')}
              </Alert>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** A day `days` ago, as YYYY-MM-DD in local time. */
function dayAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * "Import past emails since [date]": brings existing mail (received, and your replies
 * from the Sent folder) into the inbox, with progress while it runs.
 */
function ImportPastEmails({
  account,
  onChanged,
  onError,
}: {
  account: EmailAccount;
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const job = account.historyImport ?? null;
  const [open, setOpen] = useState(false);
  const [since, setSince] = useState(dayAgo(30));
  const [busy, setBusy] = useState(false);
  const running = job?.status === 'running';

  const start = async () => {
    setBusy(true);
    try {
      await api.importEmailHistory(account.id, since);
      setOpen(false);
      onChanged();
    } catch (err) {
      onError(errorText(err, 'Could not start the import'));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await api.cancelEmailImport(account.id);
      onChanged();
    } catch (err) {
      onError(errorText(err, 'Could not stop the import'));
    } finally {
      setBusy(false);
    }
  };

  const sinceLabel = job ? new Date(`${job.since}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';

  if (running && job) {
    const pct = job.total > 0 ? Math.min(100, Math.round((job.scanned / job.total) * 100)) : 0;
    return (
      <div className="mt-3 rounded-lg bg-surface-muted/60 p-3">
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="text-text">
            Importing emails since {sinceLabel} · {job.phase === 'inbox' ? 'received mail' : 'your sent replies'}
          </span>
          <button type="button" onClick={stop} disabled={busy} className="text-muted hover:text-danger">
            Stop
          </button>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-full rounded-full bg-brand transition-all ${job.total ? '' : 'w-1/3 animate-pulse'}`} style={job.total ? { width: `${pct}%` } : undefined} />
        </div>
        <div className="mt-1.5 text-[12px] text-muted">
          {job.total ? `${job.scanned.toLocaleString()} of ${job.total.toLocaleString()} read` : 'Looking for emails…'} ·{' '}
          {job.imported.toLocaleString()} added to the inbox. You can close this window; it carries on.
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2">
      {job && !open && (
        <p className={`text-[12px] ${job.status === 'failed' ? 'text-danger' : 'text-muted'}`}>
          {job.status === 'done' &&
            `Imported ${job.imported.toLocaleString()} email${job.imported === 1 ? '' : 's'} since ${sinceLabel}${
              job.capped ? ' (stopped at the 5,000-email limit; import a later date for the rest)' : ''
            }.`}
          {job.status === 'cancelled' && `Import since ${sinceLabel} stopped after ${job.imported.toLocaleString()} emails.`}
          {job.status === 'failed' && `Import since ${sinceLabel} failed: ${job.error || 'unknown error'}`}{' '}
        </p>
      )}
      {open ? (
        <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg bg-surface-muted/60 p-3">
          <Input
            label="Import emails received since"
            type="date"
            value={since}
            max={dayAgo(0)}
            min={dayAgo(365 * 5)}
            onChange={(e) => setSince(e.target.value)}
            fieldClassName="w-[200px]"
          />
          <Button size="sm" variant="primary" onClick={start} loading={busy} disabled={!since}>
            Import
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <p className="w-full text-[12px] text-muted">
            Brings in received mail and your replies from the Sent folder, grouped into conversations. Newsletters and
            automated mail are skipped; old emails are not marked unread and the AI never answers them. Up to 5,000 emails.
          </p>
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="mt-1 text-[12px] font-medium text-brand hover:underline">
          {job ? 'Import again from a date' : 'Import past emails'}
        </button>
      )}
    </div>
  );
}
