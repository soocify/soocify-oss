'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  IconButton,
  Input,
  Select,
  Skeleton,
  Tabs,
  Textarea,
  Tooltip,
} from '@/components/ui';
import {
  Search as SearchIcon,
  Refresh as RefreshIcon,
  Send as SendIcon,
  OpenInNew as OpenInNewIcon,
  DoneAll as CloseThreadIcon,
  StarBorder as StarBorderIcon,
  Star as StarIcon,
  Email as EmailIcon,
} from '@/components/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import { usePermissions } from '@/hooks/usePermissions';
import { connectSocket } from '@/services/socket';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import {
  AiRepliesSettings,
  aiRepliesSummary,
  type AiReplySettings,
} from '@/components/inbox/AiRepliesSettings';
import { InboxDeliveryStatus } from '@/components/inbox/InboxDeliveryStatus';
import { LeadsPanel, type Lead } from '@/components/inbox/LeadsPanel';
import { DEFAULT_STAGES, StageBadge, useLeadSettings } from '@/components/inbox/leadStages';
import { EmailAccountsModal, type EmailOverview } from '@/components/inbox/EmailAccountsModal';
import { ComposeEmailModal } from '@/components/inbox/ComposeEmailModal';

/** A reply the AI drafted, waiting on the conversation for a person. */
interface AiSuggestion {
  text: string;
  forMessageId: string;
  generatedAt: string;
  needsHuman: boolean;
  reason: string | null;
  sendError?: string | null;
}

const AiSparkle = ({ className = 'h-4 w-4' }: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="currentColor" className={className} aria-hidden="true">
    <path d="M10 1.5c.4 3.9 2.6 6.1 6.5 6.5-3.9.4-6.1 2.6-6.5 6.5-.4-3.9-2.6-6.1-6.5-6.5 3.9-.4 6.1-2.6 6.5-6.5Zm5.5 10c.2 1.9 1.1 2.8 3 3-1.9.2-2.8 1.1-3 3-.2-1.9-1.1-2.8-3-3 1.9-.2 2.8-1.1 3-3Z" />
  </svg>
);

interface ThreadSummary {
  id: string;
  platform: string;
  channel: 'comment' | 'dm' | 'review' | 'email';
  participantName: string | null;
  participantAvatarUrl: string | null;
  subject: string | null;
  permalinkUrl: string | null;
  rating: number | null;
  status: 'open' | 'pending' | 'closed';
  unreadCount: number;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  metadata?: {
    /** Someone stopped AI replies for this conversation. */
    aiPaused?: boolean;
    mediaId?: string;
    commentId?: string;
    mediaUrl?: string;
    mediaType?: string;
    videoId?: string;
    postTitle?: string;
    aiSuggestion?: AiSuggestion;
  } | null;
  post?: {
    id: string;
    title: string | null;
    thumbnailUrl: string | null;
    contentType: string | null;
  } | null;
  account: { id: string; name: string } | null;
}

interface Message {
  id: string;
  direction: 'inbound' | 'outbound';
  authorName: string | null;
  text: string | null;
  mediaUrls: string[];
  status: string;
  errorMessage: string | null;
  sentAt: string;
  metadata?: { autoReply?: boolean } | null;
}

/**
 * The channel strip along the top.
 *
 * Split by platform *and* channel rather than by channel alone: someone working
 * through Instagram comments is doing a different job from someone answering
 * Messenger, and a single "Comments" tab mixes them.
 */
const TABS: Array<{
  key: string;
  label: string;
  match: (thread: ThreadSummary) => boolean;
  /** The platform whose account this tab needs; the tab is hidden while none is connected. */
  platform?: string;
}> = [
  // Messages only. Comments and reviews have their own tabs, and listing them here as well
  // made "All messages" a mix of conversations and replies under posts.
  { key: 'all', label: 'All messages', match: (t) => t.channel === 'dm' || t.channel === 'email' },
  { key: 'email', label: 'Email', match: (t) => t.platform === 'email' },
  { key: 'messenger', label: 'Messenger', platform: 'facebook', match: (t) => t.platform === 'facebook' && t.channel === 'dm' },
  { key: 'instagram', label: 'Instagram', platform: 'instagram', match: (t) => t.platform === 'instagram' && t.channel === 'dm' },
  { key: 'whatsapp', label: 'WhatsApp', platform: 'whatsapp', match: (t) => t.platform === 'whatsapp' },
  {
    key: 'facebook-comments',
    label: 'Facebook comments',
    platform: 'facebook',
    match: (t) => t.platform === 'facebook' && t.channel === 'comment',
  },
  {
    key: 'instagram-comments',
    label: 'Instagram comments',
    platform: 'instagram',
    match: (t) => t.platform === 'instagram' && t.channel === 'comment',
  },
  { key: 'reviews', label: 'Reviews', match: (t) => t.channel === 'review' },
  {
    key: 'other',
    label: 'Other channels',
    match: (t) =>
      !['facebook', 'instagram', 'whatsapp', 'email'].includes(t.platform) && t.channel !== 'review',
  },
];

type StatusFilter = '' | 'unread' | 'open' | 'closed';

const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'unread', label: 'Unread' },
  { key: 'open', label: 'Open' },
  { key: 'closed', label: 'Done' },
];

/**
 * Who a conversation is with.
 *
 * A comment thread started by the account itself (the first comment posted with a post)
 * has no one else in it yet, so there is no participant to name. It reads as the account's
 * own comment rather than as "Unknown".
 */
function threadName(thread: ThreadSummary): string {
  if (thread.participantName) return thread.participantName;
  if (thread.channel === 'comment') return thread.account?.name ? `${thread.account.name} (you)` : 'You';
  return 'Unknown';
}

/** "Sun", "Aug 30" — the short stamp a conversation list is scanned by. */
function listStamp(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  const days = (Date.now() - date.getTime()) / 86400000;

  if (days < 1) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** The heading above a run of messages sent on the same day. */
function daySeparator(value: string): string {
  const date = new Date(value);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (sameDay) return `Today ${time}`;
  if ((today.getTime() - date.getTime()) / 86400000 < 7) {
    return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

export default function InboxPage() {
  const searchParams = useSearchParams();
  // Each action here is its own permission on the server. A content creator can read and
  // reply but not sync or close threads, so offering the buttons only ended in a refusal.
  const { can: may } = usePermissions();
  const canSync = may('inbox', 'manage');
  const canReply = may('inbox', 'reply');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tab, setTab] = useState('all');
  // Top-level view: the conversations themselves, or the leads found in them.
  const [view, setView] = useState<'conversations' | 'leads'>(
    searchParams?.get('view') === 'leads' ? 'leads' : 'conversations',
  );
  const [leadCount, setLeadCount] = useState<number | undefined>(undefined);
  const [threadLead, setThreadLead] = useState<Lead | null>(null);
  const leadSettings = useLeadSettings();
  const [savingLead, setSavingLead] = useState(false);
  // The sidebar can open one channel's conversations; the id arrives in the URL.
  const accountFilter = searchParams?.get('account') || '';
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  /** Optional start date for the next manual sync. Empty means the default window. */
  const [syncSince, setSyncSince] = useState('');
  /** Which platform the next manual sync covers. Empty means every connected account. */
  const [syncPlatform, setSyncPlatform] = useState('');
  const [reply, setReply] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<Array<{ platform: string; channels: string[] }>>([]);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  /** Platforms with at least one connected, active account. Null until they have loaded. */
  const [connectedPlatforms, setConnectedPlatforms] = useState<string[] | null>(null);
  const [aiSettings, setAiSettings] = useState<AiReplySettings | null>(null);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  // Email: connected mailboxes (for the tab and the compose button) and the two dialogs.
  const [emailMailboxes, setEmailMailboxes] = useState(0);
  const [emailAllowed, setEmailAllowed] = useState(false);
  const [emailSettingsOpen, setEmailSettingsOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const onEmailOverview = useCallback((overview: EmailOverview) => {
    setEmailMailboxes(overview.accounts.filter((a) => a.isActive).length);
    setEmailAllowed(overview.allowed);
  }, []);
  const handleLeadCountsChange = useCallback((counts: { all: number }) => {
    setLeadCount(counts.all);
  }, []);
  const handleOpenEmailSettings = useCallback(() => {
    setEmailSettingsOpen(true);
  }, []);
  useEffect(() => {
    api
      .getEmailAccounts()
      .then(({ data }) => data && onEmailOverview(data))
      .catch(() => undefined);
  }, [onEmailOverview]);

  // Handle return from email OAuth mailbox connection (?emailConnected=1 or ?emailError=...).
  useEffect(() => {
    if (!searchParams) return;
    const connected = searchParams.get('emailConnected');
    const connectedAddress = searchParams.get('email');
    const oauthError = searchParams.get('emailError');
    if (!connected && !oauthError) return;

    if (connected) {
      setNotice(
        connectedAddress
          ? `Connected ${connectedAddress} with 2-way sync. You can customize its signature and social icons under Email settings.`
          : 'Mailbox connected with 2-way sync.',
      );
      setEmailSettingsOpen(true);
      api
        .getEmailAccounts()
        .then(({ data }) => data && onEmailOverview(data))
        .catch(() => undefined);
    } else if (oauthError) {
      setError(oauthError);
      setEmailSettingsOpen(true);
    }

    const url = new URL(window.location.href);
    url.searchParams.delete('emailConnected');
    url.searchParams.delete('email');
    url.searchParams.delete('emailError');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, [searchParams, onEmailOverview]);
  const [suggestion, setSuggestion] = useState<AiSuggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);

  const selected = threads.find((thread) => thread.id === selectedId) || null;

  // Platforms with no conversation API at all — worth naming, so their silence
  // does not read as a bug.
  const unsupported = capabilities
    .filter((capability) => capability.channels.length === 0)
    // These are brand names, and "pinterest has no conversation API" reads as a typo.
    .map((capability) =>
      capability.platform
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (character) => character.toUpperCase()),
    );

  // Only platforms that actually have a conversation API are worth syncing on their
  // own; the rest would report "0 new" every time.
  // And only ones with a connected account: offering Pinterest to someone with no Pinterest
  // would sync nothing and read as a broken button.
  const syncablePlatforms = capabilities
    .filter((capability) => capability.channels.length > 0)
    .map((capability) => capability.platform)
    .filter((platform) => connectedPlatforms === null || connectedPlatforms.includes(platform));

  const loadThreads = useCallback(async () => {
    try {
      // Everything at once: the tab strip counts unread per channel, which it cannot
      // do from a server-side filtered page.
      const response = await api.getInboxThreads({
        search: search || undefined,
        limit: 100,
      });
      setThreads(response.data?.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load the inbox');
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    setLoading(true);
    loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    api
      .getSocialAccounts()
      .then((response) => {
        const accounts: Array<{ platform: string; isActive?: boolean }> = response.data || [];
        setConnectedPlatforms([
          ...new Set(accounts.filter((account) => account.isActive !== false).map((a) => a.platform)),
        ]);
      })
      .catch(() => setConnectedPlatforms(null)); // unknown: show everything rather than nothing
  }, []);

  useEffect(() => {
    api
      .getInboxAutoReply()
      .then((response) => setAiSettings(response.data || null))
      .catch(() => setAiSettings(null));
  }, []);

  useEffect(() => {
    api
      .getInboxCapabilities()
      .then((response) => setCapabilities(response.data || []))
      .catch(() => setCapabilities([]));
  }, []);

  // New messages arrive over the same socket the rest of the app uses, so an open
  // inbox updates without polling. After a reconnect it re-reads once, since
  // anything pushed while the socket was down never arrived.
  useEffect(() => {
    const refreshActive = () => {
      loadThreads();
      if (selectedId) openThread(selectedId, { silent: true });
    };

    const socket = connectSocket();
    let wasDisconnected = false;
    const onDisconnect = () => {
      wasDisconnected = true;
    };
    const onConnect = () => {
      if (wasDisconnected) {
        wasDisconnected = false;
        refreshActive();
      }
    };
    // Imported emails and teammates' changes arrive as "something changed": refresh,
    // at most once a second.
    let pending: ReturnType<typeof setTimeout> | null = null;
    const onOrgChanged = (payload: { resources?: string[] }) => {
      if (!payload?.resources?.includes('inbox') || pending) return;
      pending = setTimeout(() => {
        pending = null;
        loadThreads();
      }, 1000);
    };
    if (socket) {
      socket.on('org:changed', onOrgChanged);
      socket.on('inbox:message', refreshActive);
      socket.on('disconnect', onDisconnect);
      socket.on('connect', onConnect);
    }

    return () => {
      if (socket) {
        socket.off('org:changed', onOrgChanged);
        if (pending) clearTimeout(pending);
        socket.off('inbox:message', refreshActive);
        socket.off('disconnect', onDisconnect);
        socket.off('connect', onConnect);
      }
    };
  }, [loadThreads, selectedId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const activeTab = TABS.find((entry) => entry.key === tab) || TABS[0];

  // The Platform control narrows the list as well as the next sync: a filter that only
  // changed what Sync now fetched left the list looking as though it had been ignored.
  const platformThreads = useMemo(
    () => (syncPlatform ? threads.filter((thread) => thread.platform === syncPlatform) : threads),
    [threads, syncPlatform],
  );

  const visibleThreads = useMemo(
    () =>
      platformThreads.filter((thread) => {
        if (accountFilter && thread.account?.id !== accountFilter) return false;
        if (!activeTab.match(thread)) return false;
        if (statusFilter === 'unread') return thread.unreadCount > 0;
        if (statusFilter === 'open') return thread.status !== 'closed';
        if (statusFilter === 'closed') return thread.status === 'closed';
        return true;
      }),
    [platformThreads, activeTab, statusFilter, accountFilter],
  );

  /** Unread conversations per tab — the red badges in the strip. */
  const unreadPerTab = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of TABS) {
      counts[entry.key] = platformThreads.filter(
        (thread) => entry.match(thread) && thread.unreadCount > 0,
      ).length;
    }
    return counts;
  }, [platformThreads]);

  /**
   * Tabs worth showing: "All messages", any whose platform has a connected account, and the
   * rest (reviews, other channels) only when they hold something. A WhatsApp tab for an
   * organization with no WhatsApp is just clutter.
   */
  const visibleTabs = useMemo(
    () =>
      TABS.filter((entry) => {
        if (entry.key === 'all') return true;
        if (entry.key === 'email') return emailMailboxes > 0 || threads.some((thread) => entry.match(thread));
        if (entry.platform) return connectedPlatforms === null || connectedPlatforms.includes(entry.platform);
        return threads.some((thread) => entry.match(thread));
      }),
    [connectedPlatforms, threads, emailMailboxes],
  );

  // A tab or platform that is no longer on offer (an account was disconnected) must not stay
  // selected behind a list that cannot be reached any other way.
  useEffect(() => {
    if (!visibleTabs.some((entry) => entry.key === tab)) setTab('all');
  }, [visibleTabs, tab]);
  useEffect(() => {
    if (syncPlatform && connectedPlatforms && !syncablePlatforms.includes(syncPlatform)) setSyncPlatform('');
  }, [syncPlatform, connectedPlatforms, syncablePlatforms]);

  // A conversation the current tab no longer lists must not stay open beside an
  // empty list — the reader would be answering Messenger from the Instagram tab.
  useEffect(() => {
    if (selectedId && !visibleThreads.some((thread) => thread.id === selectedId)) {
      setSelectedId(null);
      setMessages([]);
    }
  }, [visibleThreads, selectedId]);

  // The lead saved from the open conversation, if any.
  useEffect(() => {
    setThreadLead(null);
    if (!selectedId) return;
    let cancelled = false;
    api
      .getThreadLead(selectedId)
      .then(({ data }) => !cancelled && setThreadLead(data?.lead || null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // The Leads tab shows how many there are before it is opened.
  useEffect(() => {
    api
      .getInboxLeads({ limit: 1 })
      .then(({ data }) => setLeadCount(data?.counts?.all))
      .catch(() => undefined);
  }, []);

  const switchView = (next: 'conversations' | 'leads') => {
    setView(next);
    // Keep the choice in the URL, so a refresh or a shared link opens the same tab.
    const params = new URLSearchParams(window.location.search);
    if (next === 'leads') params.set('view', 'leads');
    else params.delete('view');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const handleSaveLead = async () => {
    if (!selectedId) return;
    setSavingLead(true);
    try {
      const { data } = await api.saveThreadAsLead(selectedId);
      setThreadLead(data || null);
      setNotice('Saved as a lead. Find it under the Leads tab.');
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save this conversation as a lead');
    } finally {
      setSavingLead(false);
    }
  };

  const openThread = async (threadId: string, options: { silent?: boolean } = {}) => {
    setSelectedId(threadId);
    if (!options.silent) {
      setLoadingThread(true);
      setSuggestion(null);
    }

    try {
      const response = await api.getInboxThread(threadId);
      setMessages(response.data?.messages || []);
      setSuggestion(response.data?.metadata?.aiSuggestion || null);

      if (response.data?.unreadCount) {
        await api.markInboxThreadRead(threadId);
        setThreads((current) =>
          current.map((thread) => (thread.id === threadId ? { ...thread, unreadCount: 0 } : thread)),
        );
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not open that conversation');
    } finally {
      setLoadingThread(false);
    }
  };

  const handleSend = async () => {
    const trimmed = reply.trim();
    if (!selectedId || !trimmed) return;

    const tempId = `temp-${Date.now()}`;
    const optimistic: Message = {
      id: tempId,
      direction: 'outbound',
      authorName: null,
      text: trimmed,
      mediaUrls: [],
      status: 'sending',
      errorMessage: null,
      sentAt: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, optimistic]);
    setReply('');
    setSending(true);
    setError(null);
    try {
      await api.replyToInboxThread(selectedId, trimmed);
      await openThread(selectedId, { silent: true });
      await loadThreads();
    } catch (err: any) {
      const msg = err.response?.data?.message || 'The reply could not be sent';
      setError(msg);
      // Reload the thread so the optimistic bubble is replaced by the persisted
      // failed message (with its real DB id so Delete removes it permanently).
      await openThread(selectedId, { silent: true });
    } finally {
      setSending(false);
    }
  };

  /** Ask for a draft now, for a conversation the automatic replies did not cover. */
  const handleSuggest = async () => {
    if (!selectedId) return;
    setSuggesting(true);
    setError(null);
    try {
      const response = await api.suggestInboxReply(selectedId);
      setSuggestion(response.data || null);
    } catch (err: any) {
      setError(err.response?.data?.message || 'The AI could not write a reply');
    } finally {
      setSuggesting(false);
    }
  };

  const sendSuggestion = async () => {
    if (!selectedId || !suggestion) return;
    const text = suggestion.text;
    setSuggestion(null);
    setSending(true);
    setError(null);
    try {
      await api.replyToInboxThread(selectedId, text);
      await openThread(selectedId, { silent: true });
      await loadThreads();
    } catch (err: any) {
      setError(err.response?.data?.message || 'The reply could not be sent');
      await openThread(selectedId, { silent: true });
    } finally {
      setSending(false);
    }
  };

  const editSuggestion = () => {
    if (!selectedId || !suggestion) return;
    setReply(suggestion.text);
    setSuggestion(null);
    api.dismissInboxSuggestion(selectedId).catch(() => undefined);
  };

  const dismissSuggestion = () => {
    if (!selectedId) return;
    setSuggestion(null);
    api.dismissInboxSuggestion(selectedId).catch(() => undefined);
  };

  const handleDeleteFailedMessage = async (messageId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== messageId));
    if (messageId.startsWith('temp-')) return;
    try {
      await api.deleteInboxMessage(messageId);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not delete failed message');
      if (selectedId) await openThread(selectedId, { silent: true });
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      // A date left blank keeps the routine window; picking one is how an account
      // connected long after the conversations happened catches up.
      const response = await api.syncInbox(syncSince || undefined, syncPlatform || undefined);
      const found = response.data?.newMessages ?? 0;
      const checked = response.data?.accounts ?? 0;
      // Naming what was actually swept: a "0 new" against the wrong scope reads as
      // a broken sync rather than as an empty one.
      const scope = `${checked} ${checked === 1 ? 'account' : 'accounts'}${
        syncPlatform ? ` on ${getPlatformName(syncPlatform)}` : ''
      }`;
      setNotice(
        found
          ? `${found} new message${found === 1 ? '' : 's'} from ${scope}`
          : `Nothing new — checked ${scope}`,
      );
      await loadThreads();
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleClose = async () => {
    if (!selectedId) return;
    try {
      await api.setInboxThreadStatus(selectedId, 'closed');
      await loadThreads();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not close the conversation');
    }
  };

  const [togglingAi, setTogglingAi] = useState(false);
  /** Stop or resume AI replies for just this conversation. */
  const handleToggleAi = async () => {
    if (!selected) return;
    const paused = !selected.metadata?.aiPaused;
    setTogglingAi(true);
    try {
      await api.setInboxThreadAiPaused(selected.id, paused);
      setThreads((current) =>
        current.map((t) => (t.id === selected.id ? { ...t, metadata: { ...(t.metadata || {}), aiPaused: paused } } : t)),
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not change AI replies for this conversation');
    } finally {
      setTogglingAi(false);
    }
  };

  /** The avatar with its platform badge, as it appears in the list and the header. */
  /** The person, with the channel they wrote from pinned to the corner. */
  const participantAvatar = (thread: ThreadSummary, size: number) => (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <Avatar
        src={thread.participantAvatarUrl || undefined}
        name={thread.participantName || '?'}
        // Sized by the caller — the list and the header want different ones.
        size={size}
      />
      <span
        className="absolute bottom-0 right-0 grid place-items-center rounded-full bg-surface shadow"
        style={{ width: size / 2.4, height: size / 2.4 }}
      >
        <PlatformIcon
          platform={thread.platform}
          sx={{ fontSize: size / 3.4, color: getPlatformColor(thread.platform) }}
        />
      </span>
    </span>
  );

  return (
    <>
      <div className="flex h-[calc(100vh-64px-2rem)] flex-col sm:h-[calc(100vh-64px-3rem)]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Inbox</h1>
            <HelpButton topic="inbox" />
          </div>
          <div className="ml-auto flex flex-wrap items-end gap-2">
            {canReply && emailAllowed && emailMailboxes > 0 && (
              <Button icon={<EmailIcon fontSize="small" />} onClick={() => setComposeOpen(true)}>
                New email
              </Button>
            )}
            {(canSync || emailMailboxes > 0) && (
              <Button variant="ghost" onClick={() => setEmailSettingsOpen(true)}>
                {emailMailboxes > 0 ? 'Email settings' : 'Connect email'}
              </Button>
            )}
          </div>
          {view === 'conversations' && (
          <div className="flex flex-wrap items-end gap-2">
            {canSync && (
              <Button
                icon={<AiSparkle />}
                onClick={() => setAiSettingsOpen(true)}
                className={aiSettings?.enabled ? 'border-brand text-brand' : ''}
              >
                {aiRepliesSummary(aiSettings)}
              </Button>
            )}
            <Select
              label="Platform"
              fieldClassName="w-[170px]"
              value={syncPlatform}
              onChange={(e) => setSyncPlatform(e.target.value)}
            >
              <option value="">All platforms</option>
              {syncablePlatforms.map((platform) => (
                <option key={platform} value={platform}>
                  {getPlatformName(platform)}
                </option>
              ))}
            </Select>
            {canSync && (
              <>
                <Input
                  type="date"
                  label="Sync from"
                  fieldClassName="w-[170px]"
                  value={syncSince}
                  onChange={(e) => setSyncSince(e.target.value)}
                  max={new Date().toISOString().slice(0, 10)}
                />
                <Button
                  icon={<RefreshIcon fontSize="small" />}
                  onClick={handleSync}
                  loading={syncing}
                >
                  Sync now
                </Button>
              </>
            )}
          </div>
          )}
        </div>

        <Tabs
          className="mb-4"
          tone="brand"
          value={view}
          onChange={(id) => switchView(id as 'conversations' | 'leads')}
          items={[
            { id: 'conversations', label: 'Conversations' },
            { id: 'leads', label: 'Leads', count: leadCount },
          ]}
        />

        {view === 'conversations' && <InboxDeliveryStatus />}

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-4" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {view === 'leads' ? (
          <LeadsPanel
            canEdit={canReply}
            canManage={canSync}
            onCountsChange={handleLeadCountsChange}
            onManageMailboxes={handleOpenEmailSettings}
            onOpenConversation={(threadId) => {
              switchView('conversations');
              setTab('all');
              openThread(threadId);
            }}
          />
        ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
          {/* Channel strip: the whole inbox narrows to one channel at a time. */}
          <Tabs
            className="overflow-x-auto px-2"
            value={tab}
            onChange={(id) => setTab(id as typeof tab)}
            items={visibleTabs.map((entry) => ({
              id: entry.key,
              label: entry.label,
              count: unreadPerTab[entry.key] || undefined,
            }))}
          />

          <div className="flex min-h-0 flex-1">
            {/* Conversation list */}
            <div className="flex min-h-0 w-[340px] shrink-0 flex-col border-r border-border">
              <div className="p-3 pb-2">
                <Input
                  placeholder="Search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  icon={<SearchIcon fontSize="small" />}
                />
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {STATUS_FILTERS.map((filter) => (
                    <button
                      key={filter.key}
                      type="button"
                      onClick={() =>
                        setStatusFilter((current) => (current === filter.key ? '' : filter.key))
                      }
                      className={
                        statusFilter === filter.key
                          ? 'rounded-full border border-brand bg-brand px-3 py-0.5 text-xs font-medium text-white'
                          : 'rounded-full border border-border px-3 py-0.5 text-xs font-medium text-text transition-colors hover:bg-surface-muted'
                      }
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
              </div>

              <hr className="border-border" />

              <div className="flex-1 overflow-y-auto">
                {loading ? (
                  <ConversationListSkeleton />
                ) : visibleThreads.length === 0 ? (
                  <div className="p-8 text-center">
                    <p className="text-sm text-text-muted">
                      {threads.length === 0
                        ? 'Nothing here yet. Connect an account, then use Sync now.'
                        : activeTab.key === 'all'
                          ? 'Nothing matches these filters.'
                          : `No ${activeTab.label} to show.`}
                    </p>
                    {/* Only where it explains the emptiness in front of you. On the
                        Instagram tab, a note about Pinterest reads as the reason
                        Instagram is empty — which it is not. */}
                    {unsupported.length > 0 &&
                      (activeTab.key === 'all' || activeTab.key === 'other') && (
                        <p className="mt-4 text-xs text-text-muted">
                          {unsupported.join(', ')} {unsupported.length === 1 ? 'has' : 'have'} no
                          conversation API, so nothing from{' '}
                          {unsupported.length === 1 ? 'it' : 'them'} can appear here.
                        </p>
                      )}
                  </div>
                ) : (
                  visibleThreads.map((thread) => (
                    <div
                      key={thread.id}
                      onClick={() => openThread(thread.id)}
                      className={`group flex cursor-pointer gap-3 border-b border-l-[3px] border-border px-4 py-3.5 transition-colors hover:bg-surface-muted ${
                        thread.id === selectedId
                          ? 'border-l-brand bg-surface-muted'
                          : 'border-l-transparent'
                      }`}
                    >
                      {participantAvatar(thread, 44)}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          <span
                            className={`flex-1 truncate text-sm text-text ${
                              thread.unreadCount ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {threadName(thread)}
                          </span>
                          <span className="shrink-0 text-xs text-text-muted">
                            {listStamp(thread.lastMessageAt)}
                          </span>
                        </div>
                        <p
                          className={`truncate text-sm ${
                            thread.unreadCount ? 'font-semibold text-text' : 'text-text-muted'
                          }`}
                        >
                          {thread.lastMessagePreview || thread.subject || '—'}
                        </p>
                        {thread.channel === 'comment' && (thread.post?.title || thread.subject) && (
                          <p className="mt-0.5 truncate text-[11px] text-text-subtle">
                            On: {thread.post?.title || thread.subject}
                          </p>
                        )}
                        {thread.metadata?.aiSuggestion && (
                          <span className="mt-1 mr-1 inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand">
                            <AiSparkle className="h-3 w-3" />
                            {thread.metadata.aiSuggestion.needsHuman ? 'Needs you' : 'AI draft ready'}
                          </span>
                        )}
                        {thread.status === 'closed' && <Badge className="mt-1">Done</Badge>}
                      </div>

                      <div className="flex flex-col items-center opacity-0 transition-opacity group-hover:opacity-100">
                        <Tooltip title="Mark as done">
                          <IconButton
                            label="Mark as done"
                            onClick={(e) => {
                              e.stopPropagation();
                              api
                                .setInboxThreadStatus(thread.id, 'closed')
                                .then(loadThreads)
                                .catch(() => setError('Could not close the conversation'));
                            }}
                          >
                            <CloseThreadIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        {thread.permalinkUrl && (
                          <Tooltip title="Open on the platform">
                            <a
                              href={thread.permalinkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label="Open on the platform"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-muted transition-colors hover:bg-surface-muted hover:text-text"
                            >
                              <OpenInNewIcon fontSize="small" />
                            </a>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Conversation */}
            <div className="flex min-h-0 flex-1 flex-col">
              {!selected ? (
                loading ? (
                  <ConversationPaneSkeleton />
                ) : (
                  <p className="m-auto p-8 text-center text-sm text-text-muted">
                    Pick a conversation to read and reply.
                  </p>
                )
              ) : (
                <>
                  <div className="flex items-center gap-3 border-b border-border p-4">
                    {participantAvatar(selected, 40)}
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-text">
                        {threadName(selected)}
                      </p>
                      <p className="truncate text-xs text-text-muted">
                        {getPlatformName(selected.platform)}
                        {selected.account ? ` · ${selected.account.name}` : ''}
                        {selected.subject ? ` · ${selected.subject.slice(0, 60)}` : ''}
                      </p>
                    </div>
                    {selected.rating != null && <Stars value={selected.rating} />}
                    {canSync && (
                      <Tooltip title="Mark as done">
                        <IconButton label="Mark as done" onClick={handleClose}>
                          <CloseThreadIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto p-6">
                    {loadingThread ? (
                      <ThreadMessagesSkeleton />
                    ) : (
                      messages.map((message, index) => {
                        const previous = messages[index - 1];
                        // One stamp per run of messages, not one per bubble: the
                        // timestamps otherwise outnumber the words.
                        const newDay =
                          !previous ||
                          new Date(previous.sentAt).toDateString() !==
                            new Date(message.sentAt).toDateString();
                        const outbound = message.direction === 'outbound';

                        return (
                          <React.Fragment key={message.id}>
                            {newDay && (
                              <p className="my-4 text-center text-xs text-text-muted">
                                {daySeparator(message.sentAt)}
                              </p>
                            )}
                            <div
                              className={`mb-2 flex ${outbound ? 'justify-end' : 'justify-start'}`}
                            >
                              <div className="max-w-[68%]">
                                {!outbound && message.authorName && (
                                  <p className="mb-0.5 ml-3 text-xs text-text-muted">
                                    {message.authorName}
                                  </p>
                                )}
                                <div
                                  className={`rounded-3xl px-4 py-2.5 ${
                                    outbound ? 'bg-brand text-white' : 'bg-surface-muted text-text'
                                  } ${message.status === 'failed' ? 'opacity-70' : ''}`}
                                >
                                  <p className="whitespace-pre-wrap text-sm">{message.text}</p>
                                  {message.mediaUrls?.map((url) => (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      key={url}
                                      src={url}
                                      alt=""
                                      className="mt-2 block max-w-full rounded-lg"
                                    />
                                  ))}
                                </div>
                                {(outbound || message.status === 'failed') && (
                                  <p
                                    className={`mr-3 mt-0.5 flex items-center justify-end gap-2 text-xs ${
                                      message.status === 'failed' ? 'text-danger' : 'text-text-muted'
                                    }`}
                                  >
                                    <span className="inline-flex items-center gap-1">
                                      {message.metadata?.autoReply && message.status !== 'failed' && (
                                        <AiSparkle className="h-3 w-3 text-brand" />
                                      )}
                                      {message.status === 'failed'
                                        ? `Not sent: ${message.errorMessage}`
                                        : message.status === 'sending'
                                          ? 'Sending…'
                                          : message.metadata?.autoReply
                                            ? 'Sent by AI'
                                            : 'Sent'}
                                    </span>
                                    {message.status === 'failed' && (
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteFailedMessage(message.id)}
                                        className="font-medium underline underline-offset-2 hover:opacity-80"
                                      >
                                        Delete
                                      </button>
                                    )}
                                  </p>
                                )}
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      })
                    )}
                    <div ref={bottomRef} />
                  </div>

                  {canReply && suggestion && (
                    <div className="mx-4 mb-3 rounded-xl border border-brand/40 bg-brand/5 p-3">
                      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-brand">
                        <AiSparkle className="h-3.5 w-3.5" />
                        AI suggested reply
                      </p>
                      {suggestion.needsHuman && (
                        <p className="mb-2 text-xs font-medium text-warning">
                          Needs a person{suggestion.reason ? `: ${suggestion.reason}` : ''}. Check it before sending.
                        </p>
                      )}
                      {suggestion.sendError && (
                        <p className="mb-2 text-xs text-danger">Could not send automatically: {suggestion.sendError}</p>
                      )}
                      <p className="whitespace-pre-wrap text-sm text-text">{suggestion.text}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" variant="primary" icon={<SendIcon fontSize="small" />} onClick={sendSuggestion} loading={sending}>
                          Send
                        </Button>
                        <Button size="sm" onClick={editSuggestion}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={dismissSuggestion}>
                          Dismiss
                        </Button>
                      </div>
                    </div>
                  )}

                  {canReply && (
                  <div className="p-4 pt-0">
                    <div className="flex items-end gap-2 rounded-xl border border-border p-2">
                      <span className="grid place-items-center p-1">
                        <PlatformIcon
                          platform={selected.platform}
                          sx={{ color: getPlatformColor(selected.platform) }}
                        />
                      </span>
                      <Textarea
                        fieldClassName="flex-1"
                        className="resize-none border-0 bg-transparent px-0 focus:ring-0"
                        rows={1}
                        placeholder={
                          selected.channel === 'review'
                            ? 'Reply to this review…'
                            : `Reply on ${getPlatformName(selected.platform)}…`
                        }
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSend();
                          }
                        }}
                      />
                      {!suggestion && !reply.trim() && (
                        <Tooltip title="Write a reply with AI (1 AI credit)">
                          <Button size="sm" variant="ghost" icon={<AiSparkle />} onClick={handleSuggest} loading={suggesting}>
                            Suggest reply
                          </Button>
                        </Tooltip>
                      )}
                      <IconButton
                        label="Send reply"
                        className="text-brand"
                        onClick={handleSend}
                        disabled={sending || !reply.trim()}
                      >
                        <SendIcon fontSize="small" />
                      </IconButton>
                    </div>
                  </div>
                  )}
                </>
              )}
            </div>

            {/* Contact panel */}
            {selected && (
              <div className="hidden min-h-0 w-[300px] shrink-0 flex-col overflow-y-auto border-l border-border lg:flex">
                <div className="flex items-center gap-3 p-4">
                  {participantAvatar(selected, 48)}
                  <div className="min-w-0">
                    <p className="truncate font-bold text-text">
                      {threadName(selected)}
                    </p>
                    {selected.permalinkUrl && (
                      <a
                        href={selected.permalinkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-brand no-underline hover:underline"
                      >
                        View on {getPlatformName(selected.platform)}
                      </a>
                    )}
                  </div>
                </div>

                <hr className="border-border" />

                <div className="p-4">
                  <p className="mb-2 text-sm font-bold text-text">Conversation</p>
                  {(
                    [
                      ['Channel', selected.channel === 'dm' ? 'Direct message' : selected.channel],
                      ['Platform', getPlatformName(selected.platform)],
                      ['Account', selected.account?.name || '—'],
                      ['Status', selected.status],
                    ] as [string, string][]
                  ).map(([label, value]) => (
                    <div key={label} className="flex justify-between py-1">
                      <span className="text-sm text-text-muted">{label}</span>
                      <span className="text-sm capitalize text-text">{value}</span>
                    </div>
                  ))}
                </div>

                {selected.channel === 'comment' &&
                (selected.post || selected.subject || selected.metadata?.mediaUrl || selected.permalinkUrl) ? (
                  <>
                    <hr className="border-border" />
                    <div className="p-4">
                      <p className="mb-2 text-sm font-bold text-text">Post</p>
                      <div className="space-y-2 rounded-lg border border-border bg-surface-subtle/50 p-2.5">
                        {(selected.post?.thumbnailUrl || selected.metadata?.mediaUrl) && (
                          <img
                            src={selected.post?.thumbnailUrl || selected.metadata?.mediaUrl}
                            alt={selected.post?.title || selected.subject || 'Post preview'}
                            className="h-36 w-full rounded-md object-cover"
                          />
                        )}
                        {(selected.post?.title || selected.subject) && (
                          <p className="line-clamp-3 text-xs text-text-muted">
                            {selected.post?.title || selected.subject}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-3">
                          {selected.post?.id && (
                            <Link
                              href={`/posts/${selected.post.id}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-brand no-underline hover:underline"
                            >
                              Open in Soocify
                            </Link>
                          )}
                          {selected.permalinkUrl && (
                            <a
                              href={selected.permalinkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-brand no-underline hover:underline"
                            >
                              View on {getPlatformName(selected.platform)}
                              <OpenInNewIcon sx={{ fontSize: 13 }} />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  selected.subject && (
                    <>
                      <hr className="border-border" />
                      <div className="p-4">
                        <p className="mb-2 text-sm font-bold text-text">About</p>
                        <p className="text-sm text-text-muted">{selected.subject}</p>
                      </div>
                    </>
                  )
                )}

                {selected.rating != null && (
                  <>
                    <hr className="border-border" />
                    <div className="p-4">
                      <p className="mb-2 text-sm font-bold text-text">Rating</p>
                      <Stars value={selected.rating} />
                    </div>
                  </>
                )}

                {canSync && (
                  <>
                    <hr className="border-border" />
                    <div className="p-4">
                      <Button
                        fullWidth
                        icon={<StarBorderIcon fontSize="small" />}
                        onClick={handleClose}
                        disabled={selected.status === 'closed'}
                      >
                        {selected.status === 'closed' ? 'Marked as done' : 'Mark as done'}
                      </Button>
                      <Button fullWidth className="mt-2" onClick={handleToggleAi} loading={togglingAi}>
                        {selected.metadata?.aiPaused ? 'Resume AI replies' : 'Stop AI for this conversation'}
                      </Button>
                      {selected.metadata?.aiPaused && (
                        <p className="mt-2 text-xs text-text-muted">
                          AI won&apos;t reply here, even in automatic mode. You can still ask it for a suggestion.
                        </p>
                      )}
                    </div>
                  </>
                )}

                {(canReply || threadLead) && (
                  <>
                    <hr className="border-border" />
                    <div className="p-4">
                      <p className="mb-2 text-sm font-bold text-text">Lead</p>
                      {threadLead ? (
                        <div className="space-y-2 text-[13px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-text">{threadLead.name}</span>
                            <StageBadge stages={leadSettings?.stages ?? DEFAULT_STAGES} status={threadLead.status} />
                          </div>
                          {threadLead.email && <div className="truncate text-muted">{threadLead.email}</div>}
                          {threadLead.phone && <div className="text-muted">{threadLead.phone}</div>}
                          <Button fullWidth size="sm" onClick={() => switchView('leads')}>
                            View in Leads
                          </Button>
                        </div>
                      ) : (
                        <Button fullWidth onClick={handleSaveLead} loading={savingLead}>
                          Save as lead
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </div>
      <EmailAccountsModal
        open={emailSettingsOpen}
        onClose={() => setEmailSettingsOpen(false)}
        canManage={canSync}
        onChanged={onEmailOverview}
      />
      <ComposeEmailModal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onManageMailboxes={() => {
          setComposeOpen(false);
          setEmailSettingsOpen(true);
        }}
        onSent={({ threadId }) => {
          setNotice('Email sent. Replies will show here.');
          switchView('conversations');
          loadThreads().then(() => openThread(threadId));
        }}
      />
      <AiRepliesSettings
        open={aiSettingsOpen}
        onClose={() => setAiSettingsOpen(false)}
        onSaved={setAiSettings}
      />
    </>
  );
}

/** Shimmering placeholder rows for the conversation list while threads load. */
function ConversationListSkeleton() {
  const rows = [
    { name: 'w-28', preview: 'w-5/6', badge: true },
    { name: 'w-24', preview: 'w-4/5', badge: false },
    { name: 'w-32', preview: 'w-3/4', badge: true },
    { name: 'w-20', preview: 'w-5/6', badge: false },
    { name: 'w-36', preview: 'w-2/3', badge: false },
    { name: 'w-24', preview: 'w-4/5', badge: true },
    { name: 'w-28', preview: 'w-3/5', badge: false },
  ];
  return (
    <div role="status" aria-label="Loading conversations" className="divide-y divide-border">
      {rows.map((row, idx) => (
        <div key={idx} className="flex gap-3 border-l-[3px] border-l-transparent px-4 py-3.5">
          <Skeleton className="h-11 w-11 shrink-0" rounded="full" />
          <div className="min-w-0 flex-1 space-y-2 pt-0.5">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className={`h-3.5 ${row.name}`} />
              <Skeleton className="h-3 w-11 shrink-0" />
            </div>
            <Skeleton className={`h-3 ${row.preview}`} />
            {row.badge && <Skeleton className="h-4 w-20" rounded="full" />}
          </div>
        </div>
      ))}
      <span className="sr-only">Loading conversations…</span>
    </div>
  );
}

/** Shimmering placeholder bubbles while a conversation's messages load. */
function ThreadMessagesSkeleton() {
  const bubbles = [
    { outbound: false, width: 'w-64', height: 'h-12' },
    { outbound: false, width: 'w-48', height: 'h-9' },
    { outbound: true, width: 'w-72', height: 'h-14' },
    { outbound: false, width: 'w-56', height: 'h-10' },
    { outbound: true, width: 'w-44', height: 'h-10' },
  ];
  return (
    <div role="status" aria-label="Loading messages" className="space-y-3">
      <Skeleton className="mx-auto my-3 h-3 w-20" rounded="full" />
      {bubbles.map((bubble, idx) => (
        <div key={idx} className={`flex ${bubble.outbound ? 'justify-end' : 'justify-start'}`}>
          <div className="space-y-1">
            {!bubble.outbound && idx === 0 && <Skeleton className="ml-3 h-2.5 w-20" />}
            <Skeleton className={`${bubble.height} ${bubble.width} max-w-full rounded-3xl`} />
            {bubble.outbound && <Skeleton className="ml-auto mr-3 h-2.5 w-10" />}
          </div>
        </div>
      ))}
      <span className="sr-only">Loading messages…</span>
    </div>
  );
}

/** Shimmering right pane while the inbox is performing its initial load. */
function ConversationPaneSkeleton() {
  return (
    <div role="status" aria-label="Loading inbox" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-border p-4">
        <Skeleton className="h-10 w-10 shrink-0" rounded="full" />
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3 w-44" />
        </div>
      </div>
      <div className="flex-1 overflow-hidden p-6">
        <ThreadMessagesSkeleton />
      </div>
      <div className="p-4 pt-0">
        <Skeleton className="h-12 w-full" rounded="lg" />
      </div>
      <span className="sr-only">Loading inbox…</span>
    </div>
  );
}

/** A review's star rating, read-only — the only place ratings appear. */
function Stars({ value }: { value: number }) {
  return (
    <span className="flex shrink-0" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((star) =>
        star <= Math.round(value) ? (
          <StarIcon key={star} fontSize="small" className="text-warning" />
        ) : (
          <StarBorderIcon key={star} fontSize="small" className="text-subtle" />
        ),
      )}
    </span>
  );
}
