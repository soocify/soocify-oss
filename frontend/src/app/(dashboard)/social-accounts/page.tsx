'use client';


// frontend/src/app/social-accounts/page.tsx
import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTourAction } from '@/hooks/useTourAction';
import { isAllowedOAuthOrigin } from '@/utils/safeUrl';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  IconButton,
  Loading,
  Modal,
  OptionCard,
  PageHeader,
  Spinner,
  cn,
} from '@/components/ui';
import {
  CheckIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UserCircleIcon,
  WarningIcon,
} from '@/components/icons/UiIcons';
import { platformInstructions } from '@/data/platformInstructions';
import { PLATFORMS, PlatformIcon } from '@/config/platforms';
import { PlatformType } from '@/types/post';
import { useUser } from '@/hooks/useUser';
import { canAddSocialAccount, getUsagePercentage, isNearingLimit } from '@/utils/accessControl';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import UpgradeDialog from '@/components/UpgradeDialog';
import { ConnectAccountDialog } from '@/components/social-accounts/ConnectAccountDialog';
import api from '@/services/api';
import toast from '@/utils/toast';
import { HelpButton } from '@/components/help/HelpProvider';
import { usePermissions } from '@/hooks/usePermissions';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys, useClients, useSocialAccounts } from '@/hooks/useQueries';

/**
 * Every channel the backend has an adapter for, rendered straight from the shared
 * catalogue so this page and the composer can never drift apart.
 */
const socialPlatforms = PLATFORMS.map(platform => ({
  ...platform,
  authUrl: `/social-accounts/${platform.id}/connect`,
}));

interface ConnectedAccount {
  id: string;
  platform: string;
  accountName: string;
  accountId: string;
  profileImageUrl?: string;
  followerCount: number;
  isActive: boolean;
  lastSyncedAt: string;
  tokenExpiresAt?: string;
  /** The platform refused this account's login; it has to be connected again. */
  needsReconnect?: boolean;
  reconnectReason?: string | null;
  clientId?: string | null;
  metadata?: {
    username?: string;
    bioDescription?: string;
    biography?: string;
    isVerified?: boolean;
    profileDeepLink?: string;
    profileWebLink?: string;
    [key: string]: unknown;
  };
}

interface AgencyClient {
  id: string;
  name: string;
  logoUrl?: string | null;
}

// The API wraps every successful response in { success, data, message, statusCode }.
// Sync actions talk to it with raw fetch, so unwrap the envelope before use.
const unwrapApiResponse = (body: any) =>
  body && typeof body === 'object' && 'data' in body && 'statusCode' in body
    ? body.data
    : body;

export default function SocialAccountsPage() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const {
    data: rawConnectedAccounts = [],
    isLoading: initialLoading,
    refetch: refetchSocialAccounts,
  } = useSocialAccounts();
  // Right after a connect the cached list is still the old (empty) one, so without
  // this the page showed the empty state, or nothing, until the refetch landed.
  const [refreshingAfterConnect, setRefreshingAfterConnect] = useState(false);
  const loading = initialLoading || refreshingAfterConnect;
  const connectedAccounts = rawConnectedAccounts as ConnectedAccount[];
  const setConnectedAccounts = (
    updater: (prev: ConnectedAccount[]) => ConnectedAccount[],
  ) => {
    queryClient.setQueryData<ConnectedAccount[]>(queryKeys.socialAccounts, (prev = []) =>
      updater(prev),
    );
  };
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [addChannelOpen, setAddChannelOpen] = useState(false);
  /**
   * Instagram can be connected two ways, and which one is chosen decides what the
   * account can do afterwards — so it is asked before the OAuth window opens, not
   * discovered later when the inbox turns out to be empty.
   */
  const [instagramRouteOpen, setInstagramRouteOpen] = useState(false);
  const [pageLinkedInstagram, setPageLinkedInstagram] = useState<any[]>([]);
  const [connectingViaPage, setConnectingViaPage] = useState<string | null>(null);
  const [linkedinRouteOpen, setLinkedinRouteOpen] = useState(false);
  const [linkedinMode, setLinkedinMode] = useState<'personal' | 'community'>('personal');

  // The tour's connect step. The dialog needs a platform chosen first, so this
  // brings the picker into view instead of opening an empty dialog.
  useTourAction('connect', () => {
    document.getElementById('connect-platforms')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  const [selectedPlatform, setSelectedPlatform] = useState<any>(null);
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false);
  const [accountToDisconnect, setAccountToDisconnect] = useState<ConnectedAccount | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connectionMethod, setConnectionMethod] = useState<'oauth' | 'manual'>('oauth');
  // Keyed by the field names in platformInstructions, which differ per channel
  // (a Bluesky handle and app password, a Mastodon instance URL, a Page ID).
  const [manualTokenData, setManualTokenData] = useState<Record<string, string>>({});
  const [manualConnecting, setManualConnecting] = useState(false);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [pageSelectionOpen, setPageSelectionOpen] = useState(false);
  const [facebookPages, setFacebookPages] = useState<any[]>([]);
  const [selectedPage, setSelectedPage] = useState<any>(null);
  const [connectingPage, setConnectingPage] = useState(false);
  const [pageSelectionData, setPageSelectionData] = useState<any>(null);
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [upgradeDialogOpen, setUpgradeDialogOpen] = useState(false);
  // Limits come from the backend subscription_plans table.
  const { limits: planLimits, nextPlanLimits, nextPlanName, accountType } = usePlanLimits({ withNextPlan: true });
  const searchParams = useSearchParams();
  const urlClientId = searchParams?.get('clientId') || '';
  const isAgency =
    (accountType || user?.organization?.accountType || '').toLowerCase() === 'agency';
  const { data: rawClients = [] } = useClients({ enabled: isAgency });
  const clients: AgencyClient[] = useMemo(
    () => (isAgency && Array.isArray(rawClients) ? rawClients : []),
    [isAgency, rawClients],
  );
  const [clientFilter, setClientFilter] = useState<string>(urlClientId || 'all');
  const [targetClientId, setTargetClientId] = useState<string>(urlClientId || '');
  const [assigningAccountId, setAssigningAccountId] = useState<string | null>(null);
  const [accessCheckResult, setAccessCheckResult] = useState<any>(null);
  const [isBraveBrowser, setIsBraveBrowser] = useState(false);

  useEffect(() => {
    if (urlClientId) {
      setClientFilter(urlClientId);
      setTargetClientId(urlClientId);
    }
  }, [urlClientId]);

  const clientsById = useMemo(
    () => new Map(clients.map((c) => [c.id, c])),
    [clients],
  );

  const filteredAccounts = useMemo(() => {
    if (!isAgency || clientFilter === 'all') return connectedAccounts;
    if (clientFilter === 'unassigned') return connectedAccounts.filter((a) => !a.clientId);
    return connectedAccounts.filter((a) => a.clientId === clientFilter);
  }, [isAgency, clientFilter, connectedAccounts]);

  const targetClient = targetClientId ? clientsById.get(targetClientId) || null : null;
  const connectTargetLabel = isAgency
    ? targetClient
      ? { name: targetClient.name, logoUrl: targetClient.logoUrl, isClient: true }
      : { name: user?.organization?.name || 'Agency (unassigned)', isClient: false }
    : null;

  useEffect(() => {
    console.log('[Social Accounts] Component mounted, setting up message listener');

    // Detect Brave browser
    if ((navigator as any).brave && (navigator as any).brave.isBrave) {
      (navigator as any).brave.isBrave().then((isBrave: boolean) => {
        setIsBraveBrowser(isBrave);
      });
    }

    // Store popup reference
    let oauthPopup: Window | null = null;

    // Listen for OAuth success messages from popup
    const handleMessage = (event: MessageEvent) => {
      // Log ALL messages for debugging
      console.log('========== MESSAGE RECEIVED ==========');
      console.log('[Message] Origin:', event.origin);
      console.log('[Message] Data:', event.data);
      console.log('[Message] Type:', event.data?.type);
      console.log('[Message] Full event:', event);

      if (!isAllowedOAuthOrigin(event.origin)) {
        return;
      }

      if (event.data.type === 'oauth-success' || event.data.type === 'social-account-connected') {
        fetchConnectedAccounts();
        setConnectDialogOpen(false);

        // Close the popup if still open
        if (event.source) {
          (event.source as Window).postMessage({ type: 'close-popup' }, event.origin);
        }
      } else if (event.data.type === 'oauth-page-selection') {
        oauthPopup = event.source as Window;

        const pages = event.data.pages || [];
        setFacebookPages(pages);

        const selectionData = {
          userAccessToken: event.data.userAccessToken,
          organizationId: event.data.organizationId,
          userId: event.data.userId,
          popupWindow: oauthPopup,
          popupOrigin: event.origin,
        };
        setPageSelectionData(selectionData);
        setConnectDialogOpen(false);
        setPageSelectionOpen(true);
      } else if (event.data.type === 'oauth-error') {
        console.error('[OAuth] Error:', event.data.error);
        toast.error(`Failed to connect: ${event.data.error}`);

        // Close the popup if still open
        if (event.source) {
          (event.source as Window).postMessage({ type: 'close-popup' }, event.origin);
        }
      } else {
        console.log('[Message] Unknown type:', event.data.type);
      }
    };

    console.log('[Social Accounts] Registering message listener on window');
    window.addEventListener('message', handleMessage);
    console.log('[Social Accounts] Message listener registered successfully');

    return () => {
      console.log('[Social Accounts] Component unmounting, removing message listener');
      window.removeEventListener('message', handleMessage);
    };
  }, []);

  const fetchConnectedAccounts = async () => {
    setRefreshingAfterConnect(true);
    try {
      await refetchSocialAccounts();
    } finally {
      setRefreshingAfterConnect(false);
    }
  };

  // What this person may do here, rather than what the API will refuse afterwards.
  // Someone with read access still reaches this page — the menu offers it — so every
  // control that would come back 403 is withheld instead of failing in an alert box.
  //
  // Each flag names the permission its own route requires, rather than one blanket
  // "can edit": connecting, syncing and disconnecting are separate grants, and a role
  // holding only one of them should keep exactly that one control.
  const { can, resolved: permissionsResolved, failed: permissionsFailed } = usePermissions();

  // Shown once the permissions are known, never offered and then taken away.
  const may = (action: string) => can('social_accounts', action);

  const canConnect = may('write');
  const canSync = may('update');
  const canDisconnect = may('delete');

  const handleConnectAccount = (platform: any, reconnect = false) => {
    setAddChannelOpen(false);

    // Reconnecting goes through the same flow, which updates the existing account
    // with a new login; it is not a second account, so neither check below applies.
    const isAlreadyConnected = connectedAccounts.some((acc) => {
      if (acc.platform !== platform.id) return false;
      if (isAgency) return (acc.clientId || '') === (targetClientId || '');
      return true;
    });

    // Discord accounts are servers: connect as many as you run.
    if (isAlreadyConnected && !reconnect && platform.id !== PlatformType.DISCORD) {
      toast.warning(
        isAgency && targetClient
          ? `${targetClient.name} already has a ${platform.name} account connected.`
          : `You have already connected a ${platform.name} account. You can only connect one account per platform.`,
      );
      return;
    }

    // Check plan limits
    const accessCheck = canAddSocialAccount(connectedAccounts.length, planLimits);

    if (!accessCheck.allowed && !reconnect) {
      setAccessCheckResult(accessCheck);
      setUpgradeDialogOpen(true);
      return;
    }

    setSelectedPlatform(platform);

    if (platform.id === 'instagram') {
      // Which Pages already have an Instagram account on them, so the second route
      // can say what it would connect rather than offering an empty choice.
      api
        .getInstagramViaFacebook()
        .then((response) => setPageLinkedInstagram(response.data || []))
        .catch(() => setPageLinkedInstagram([]));
      setInstagramRouteOpen(true);
      return;
    }

    if (platform.id === 'linkedin') {
      setLinkedinRouteOpen(true);
      return;
    }

    setConnectionMethod(platform.connectMethod === 'credentials' ? 'manual' : 'oauth');
    setManualTokenData({});
    setManualError(null);
    setConnectDialogOpen(true);
  };

  /** Required credential fields for the selected channel, per platformInstructions. */
  const requiredManualFields = selectedPlatform
    ? (platformInstructions[selectedPlatform.id]?.requiredFields || []).filter(f => f.required)
    : [];

  const manualFormComplete =
    requiredManualFields.length > 0 &&
    requiredManualFields.every(field => (manualTokenData[field.field] || '').trim());

  const handleManualConnect = async () => {
    if (!selectedPlatform || !manualFormComplete || manualConnecting) return;

    setManualConnecting(true);
    setManualError(null);

    try {
      if (selectedPlatform.id === PlatformType.BLUESKY) {
        // Bluesky exchanges a handle and app password for a session on the server.
        await api.connectBlueskyAccount({
          identifier: manualTokenData.identifier.trim(),
          appPassword: manualTokenData.appPassword.trim(),
          serviceUrl: manualTokenData.serviceUrl?.trim() || undefined,
          clientId: isAgency && targetClientId ? targetClientId : undefined,
        });
      } else {
        const { accessToken, refreshToken, accountName, accountId, ...platformSpecific } =
          manualTokenData;

        // Anything the channel needs beyond a token — a Mastodon instance URL, a Facebook
        // Page ID — rides along as additionalData and reaches the adapter as metadata.
        await api.manualConnectSocialAccount(selectedPlatform.id, {
          accessToken,
          refreshToken,
          accountName,
          accountId,
          clientId: isAgency && targetClientId ? targetClientId : undefined,
          additionalData: platformSpecific,
        });
      }

      setConnectDialogOpen(false);
      setManualTokenData({});
      await fetchConnectedAccounts();
    } catch (error: any) {
      console.error('Failed to connect account manually:', error);
      setManualError(
        error?.response?.data?.message ||
          error?.message ||
          'Could not connect the account. Check the credentials and try again.',
      );
    } finally {
      setManualConnecting(false);
    }
  };

  const handleOAuthConnect = async () => {
    console.log('[DEBUG] handleOAuthConnect called');
    console.log('[DEBUG] selectedPlatform:', selectedPlatform);

    if (!selectedPlatform || oauthConnecting) {
      console.log('[DEBUG] No selectedPlatform or already connecting, returning');
      return;
    }
    setOauthConnecting(true);

    // IMPORTANT: Open popup IMMEDIATELY (before async API call)
    // This prevents browser popup blockers from blocking it
    const width = 600;
    const height = 700;
    // Use screenLeft/screenTop for better multi-monitor support
    const screenLeft = window.screenLeft ?? window.screenX;
    const screenTop = window.screenTop ?? window.screenY;
    const left = screenLeft + (window.innerWidth - width) / 2;
    const top = screenTop + (window.innerHeight - height) / 2;

    // Open blank popup immediately (direct user action)
    // Use popup=yes and more explicit features for Brave compatibility
    console.log('[DEBUG] Opening popup window...');
    const popup = window.open(
      'about:blank',
      `oauth-popup-${Date.now()}`,
      `popup=yes,width=${width},height=${height},left=${left},top=${top},toolbar=no,location=no,status=no,menubar=no,scrollbars=yes,resizable=yes`
    );
    console.log('[DEBUG] Popup opened:', Boolean(popup));

    if (!popup) {
      setOauthConnecting(false);
      console.log('[DEBUG] Popup was blocked!');
      toast.warning(
        'Popup was blocked by your browser. Please allow popups for this site and try again.',
      );
      return;
    }

    // Check if popup was converted to a tab (Brave behavior)
    // If popup has same dimensions as screen, it was likely converted to tab
    setTimeout(() => {
      if (popup && !popup.closed) {
        // Try to resize the window to ensure it's a popup
        try {
          popup.resizeTo(width, height);
          popup.moveTo(left, top);
          popup.focus();
        } catch (e) {
          // Brave might block resize on tabs
          console.warn('Could not resize popup - might be opened as tab');
        }
      }
    }, 100);

    // Show loading message in popup (guarded against cross-origin SecurityError)
    try {
      popup.document.write(`
      <html>
        <head>
          <title>Connecting to ${selectedPlatform.name}...</title>
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
              display: flex;
              align-items: center;
              justify-content: center;
              height: 100vh;
              margin: 0;
              background: #0f1012;
              color: #f4f4f5;
            }
            .loader {
              text-align: center;
            }
            .spinner {
              border: 4px solid rgba(255,138,82,0.22);
              border-top: 4px solid #ff8a52;
              border-radius: 50%;
              width: 40px;
              height: 40px;
              animation: spin 1s linear infinite;
              margin: 0 auto 20px;
            }
            @keyframes spin {
              0% { transform: rotate(0deg); }
              100% { transform: rotate(360deg); }
            }
          </style>
        </head>
        <body>
          <div class="loader">
            <div class="spinner"></div>
            <h2>Connecting to ${selectedPlatform.name}...</h2>
            <p>Please wait while we redirect you...</p>
          </div>
        </body>
      </html>
    `);
    } catch {
      // Ignore cross-origin frame access errors if the browser reused an existing window
    }

    try {
      // Get the OAuth URL from the authenticated endpoint
      const response = selectedPlatform.id === PlatformType.DISCORD
        ? await api.getDiscordInstallUrl(
            isAgency && targetClientId ? targetClientId : undefined,
            manualTokenData.discordManage === '1',
          )
        : await api.getOAuthUrl(
        selectedPlatform.id,
        undefined,
        isAgency && targetClientId ? targetClientId : undefined,
        selectedPlatform.id === 'linkedin' ? linkedinMode : undefined,
        selectedPlatform.id === PlatformType.BLUESKY
          ? manualTokenData.blueskyHandle?.trim() || undefined
          : undefined,
      );
      const oauthUrl = response.data.url;

      console.log('OAuth URL:', oauthUrl);

      // Navigate the popup to the OAuth URL
      popup.location.href = oauthUrl;

      // Focus the popup window
      popup.focus();

      // The message listener in useEffect will handle the OAuth callback
      // After success, popup will post message to this window and close
    } catch (error) {
      console.error('Failed to get OAuth URL:', error);

      // Show error in popup (guarded against cross-origin SecurityError)
      try {
        popup.document.write(`
        <html>
          <head>
            <title>Connection Failed</title>
            <style>
              body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                display: flex;
                align-items: center;
                justify-content: center;
                height: 100vh;
                margin: 0;
                background: #0f1012;
                color: #f4f4f5;
              }
              .error {
                text-align: center;
                padding: 30px;
                background: #18191d;
                border: 1px solid #2b2d34;
                border-radius: 12px;
                box-shadow: 0 20px 50px rgba(0,0,0,0.45);
              }
              button {
                margin-top: 20px;
                padding: 10px 20px;
                background: #c2470f;
                color: white;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                font-size: 14px;
                font-weight: 600;
              }
              button:hover {
                background: #a63c0c;
              }
            </style>
          </head>
          <body>
            <div class="error">
              <h2>❌ Connection Failed</h2>
              <p>Failed to initiate OAuth connection. Please try again.</p>
              <button onclick="window.close()">Close</button>
            </div>
          </body>
        </html>
      `);
      } catch {
        popup.close();
      }
    } finally {
      setOauthConnecting(false);
    }
  };

  const handleDisconnectAccount = async () => {
    if (!accountToDisconnect || disconnecting) return;

    setDisconnecting(true);
    try {
      await api.disconnectSocialAccount(accountToDisconnect.id);

      // Drop it locally too, so the list updates without a round trip.
      setConnectedAccounts(prev =>
        prev.filter(acc => acc.id !== accountToDisconnect.id)
      );
      setDisconnectDialogOpen(false);
      setAccountToDisconnect(null);
    } catch (error: any) {
      console.error('Failed to disconnect account:', error);
      toast.error(error.response?.data?.message || 'Failed to disconnect account. Please try again.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleRefreshAccount = async (account: ConnectedAccount) => {
    if (!account?.id) {
      console.error('Cannot sync account: account.id is undefined');
      toast.error('Cannot sync account: missing account ID');
      return;
    }
    if (syncingAccountId === account.id || syncingAll) return;
    setSyncingAccountId(account.id);
    try {
      console.log('Syncing account:', account);

      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/social-accounts/${account.id}/sync`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const updatedAccount = unwrapApiResponse(await response.json());
        console.log('✅ Account synced successfully:', updatedAccount);

        // Update the specific account in the list
        setConnectedAccounts(prev =>
          prev.map(acc => acc.id === account.id ? updatedAccount : acc)
        );
      } else {
        // statusText is empty over HTTP/2, which left the toast as a bare "Failed to
        // sync account:". The API's own message says what happened.
        const body = await response.json().catch(() => null);
        const message = body?.message || response.statusText || `HTTP ${response.status}`;
        toast.error(`Failed to sync ${account.accountName || 'account'}: ${message}`);
        // A dead login is flagged on the server; reload so its Reconnect button shows.
        void fetchConnectedAccounts();
      }
    } catch (error) {
      console.error('Failed to sync account:', error);
      toast.error('Failed to sync account. Please try again.');
    } finally {
      setSyncingAccountId(null);
    }
  };

  const handleRefreshAllAccounts = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      console.log('Syncing all accounts for organization...');

      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/social-accounts/sync/organization`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const result = unwrapApiResponse(await response.json());
        console.log('✅ All accounts synced:', result);

        // Refresh the accounts list to show updated data
        await fetchConnectedAccounts();

        toast.success(`Synced ${result.success}/${result.total} accounts.`);
      } else {
        console.error('Failed to sync accounts:', response.statusText);
        toast.error(`Failed to sync accounts: ${response.statusText}`);
      }
    } catch (error) {
      console.error('Failed to sync accounts:', error);
      toast.error('Failed to sync accounts. Please try again.');
    } finally {
      setSyncingAll(false);
    }
  };

  /**
   * Abandoning page selection.
   *
   * The OAuth popup is still sitting open behind this dialog at this point — closing only
   * the dialog leaves an orphaned window that nothing will ever close, and reopening the
   * flow then fights with it over the same message channel.
   */
  const closePageSelection = () => {
    if (pageSelectionData?.popupWindow && !pageSelectionData.popupWindow.closed) {
      const targetOrigin = (pageSelectionData as any)?.popupOrigin || window.location.origin;
      pageSelectionData.popupWindow.postMessage({ type: 'close-popup' }, targetOrigin);
    }

    setPageSelectionOpen(false);
    setSelectedPage(null);
    setFacebookPages([]);
    setPageSelectionData(null);
  };

  const handleSelectFacebookPage = async () => {
    console.log('[Frontend] handleSelectFacebookPage called');
    console.log('[Frontend] Selected page:', selectedPage);

    if (connectingPage) return;
    if (!selectedPage) {
      toast.warning('Please select a page');
      return;
    }

    setConnectingPage(true);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      console.log('[Frontend] Sending request to connect page:', selectedPage.name);
      console.log('[Frontend] Page ID:', selectedPage.id);

      // Don't send organizationId - let backend use the authenticated user's organizationId
      const response = await fetch(`${apiUrl}/social-accounts/facebook/connect-page`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pageId: selectedPage.id,
          pageName: selectedPage.name,
          pageAccessToken: selectedPage.accessToken,
          profileImage: selectedPage.profileImage,
          followerCount: selectedPage.followerCount,
          // organizationId will be taken from authenticated user
        }),
      });

      if (response.ok) {
        console.log('[Frontend] Page connected successfully');

        closePageSelection();

        // Refresh the connected accounts list
        fetchConnectedAccounts();
      } else {
        const error = await response.json();
        console.error('[Frontend] Failed to connect page:', error);
        toast.error(`Failed to connect page: ${error.message || 'Unknown error'}`);
      }
    } catch (error) {
      console.error('[Frontend] Error connecting page:', error);
      toast.error('Failed to connect page. Please try again.');
    } finally {
      setConnectingPage(false);
    }
  };

  const getPlatformColor = (platformId: string) => {
    const platform = socialPlatforms.find(p => p.id === platformId);
    return platform?.color || '#000';
  };

  const getPlatformName = (platformId: string) => {
    const platform = socialPlatforms.find(p => p.id === platformId);
    return platform?.name || platformId;
  };

  // Get plan information
  const currentAccountCount = connectedAccounts.length;
  const accountAccessCheck = canAddSocialAccount(currentAccountCount, planLimits);
  const usagePercentage = getUsagePercentage(currentAccountCount, accountAccessCheck.limit);
  const nearingLimit = isNearingLimit(currentAccountCount, accountAccessCheck.limit);

  return (
    <>
      <div className="w-full">
        <PageHeader
          title="Social accounts"
          description="Connect a channel to start scheduling posts to it."
          action={<HelpButton topic="connecting-accounts" />}
        />

        {/* Until the list arrives there is nothing to count: showing "0 of 5" and
            "No channels connected yet" read as the channels having gone. */}
        {loading && (
          <Card className="mb-6">
            <Loading label="Loading your channels…" />
          </Card>
        )}

        {/* How much of the plan is used, and the upgrade prompt beside it, are only
            actionable by someone who can add an account or change the plan. */}
        {!loading && canConnect && accountAccessCheck.limit !== -1 && currentAccountCount > 0 && (
          <Card className="mb-6">
            <CardBody className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[13px] font-semibold text-text">Connected channels</p>
                  <p className="text-[13px] text-muted">
                    {currentAccountCount} of {accountAccessCheck.limit}
                  </p>
                </div>

                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className={cn(
                      'h-full rounded-full transition-[width] duration-300',
                      nearingLimit ? 'bg-warning' : 'bg-brand',
                    )}
                    style={{ width: `${Math.min(100, usagePercentage)}%` }}
                  />
                </div>
              </div>

              {!accountAccessCheck.allowed && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setAccessCheckResult(accountAccessCheck);
                    setUpgradeDialogOpen(true);
                  }}
                >
                  Upgrade
                </Button>
              )}
            </CardBody>
          </Card>
        )}

        {/* Said once at the top, not only on the row: a broken connection means its
            posts, comments and numbers have quietly stopped updating. */}
        {!loading && connectedAccounts.some((a) => a.needsReconnect) && (
          <Alert tone="warning" className="mb-6" title="A channel needs reconnecting">
            {connectedAccounts
              .filter((a) => a.needsReconnect)
              .map((a) => `${a.accountName} (${getPlatformName(a.platform)})`)
              .join(', ')}{' '}
            stopped working because the platform no longer accepts its login. Until it is
            reconnected, its posts won&apos;t publish and its comments and analytics won&apos;t update.
          </Alert>
        )}

        {/* Connected accounts */}
        {loading ? null : connectedAccounts.length > 0 ? (
          <Card className="mb-6">
            <CardHeader
              title={
                isAgency && clientFilter !== 'all'
                  ? `Connected (${filteredAccounts.length} of ${connectedAccounts.length})`
                  : `Connected (${connectedAccounts.length})`
              }
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {isAgency && (
                    <select
                      aria-label="Filter connected channels by client"
                      value={clientFilter}
                      onChange={(e) => {
                        const val = e.target.value;
                        setClientFilter(val);
                        if (val !== 'all' && val !== 'unassigned') {
                          setTargetClientId(val);
                        }
                      }}
                      className="h-8 rounded-[8px] border border-border bg-surface px-2.5 text-[12.5px] font-medium text-text focus:border-brand focus:outline-none"
                    >
                      <option value="all">All clients ({connectedAccounts.length})</option>
                      {clients.map((c) => {
                        const count = connectedAccounts.filter((a) => a.clientId === c.id).length;
                        return (
                          <option key={c.id} value={c.id}>
                            {c.name} ({count})
                          </option>
                        );
                      })}
                      <option value="unassigned">
                        Agency / unassigned ({connectedAccounts.filter((a) => !a.clientId).length})
                      </option>
                    </select>
                  )}
                  {canSync && (
                    <Button
                      size="sm"
                      onClick={handleRefreshAllAccounts}
                      loading={syncingAll}
                      disabled={syncingAll}
                      icon={<RefreshIcon />}
                    >
                      {syncingAll ? 'Refreshing…' : 'Refresh all'}
                    </Button>
                  )}
                </div>
              }
            />

            {filteredAccounts.length === 0 ? (
              <div className="px-5 py-8 text-center">
                <p className="text-[13px] text-muted">No channels connected for this filter yet.</p>
                {canConnect && (
                  <Button
                    size="sm"
                    variant="primary"
                    className="mt-3"
                    onClick={() => setAddChannelOpen(true)}
                  >
                    <PlusIcon size={14} />
                    Add a channel
                  </Button>
                )}
              </div>
            ) : (
            <ul className="divide-y divide-border">
              {filteredAccounts.map(account => {
                const assignedClient = account.clientId ? clientsById.get(account.clientId) : null;
                return (
                <li key={account.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
                    style={{ background: getPlatformColor(account.platform) }}
                  >
                    <PlatformIcon platform={account.platform} size={20} />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-[14px] font-semibold text-text">
                        {account.accountName}
                      </p>
                      {account.metadata?.username &&
                        account.metadata.username.toLowerCase() !==
                          account.accountName.toLowerCase() && (
                          <span className="truncate text-[12px] text-muted">
                            @{account.metadata.username.replace(/^@/, '')}
                          </span>
                        )}
                      {account.metadata?.isVerified && (
                        <Badge tone="info" className="text-[10px]">
                          Verified
                        </Badge>
                      )}
                      {account.isActive && !account.needsReconnect ? (
                        <CheckIcon className="shrink-0 text-success" size={14} />
                      ) : (
                        <WarningIcon className="shrink-0 text-warning" size={14} />
                      )}
                      {isAgency && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-muted">
                          {assignedClient ? (
                            <>
                              {assignedClient.logoUrl && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={assignedClient.logoUrl}
                                  alt=""
                                  className="h-3.5 w-3.5 rounded object-cover"
                                />
                              )}
                              {assignedClient.name}
                            </>
                          ) : (
                            'Agency (unassigned)'
                          )}
                        </span>
                      )}
                    </div>

                    {account.needsReconnect && (
                      <p className="mt-0.5 text-[12px] font-medium text-danger" title={account.reconnectReason || undefined}>
                        Needs reconnecting
                        {account.reconnectReason ? ` · ${account.reconnectReason}` : ''}
                      </p>
                    )}

                    <p className="truncate text-[13px] text-muted">
                      {getPlatformName(account.platform)} ·{' '}
                      {account.followerCount.toLocaleString()} followers
                      {(account.metadata?.profileWebLink || account.metadata?.profileDeepLink) && (
                        <>
                          {' '}·{' '}
                          <a
                            href={
                              account.metadata.profileWebLink || account.metadata.profileDeepLink
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-brand hover:underline"
                          >
                            View profile ↗
                          </a>
                        </>
                      )}
                    </p>
                    {(account.metadata?.bioDescription || account.metadata?.biography) && (
                      <p className="mt-0.5 line-clamp-1 text-[12px] text-muted">
                        {account.metadata.bioDescription || account.metadata.biography}
                      </p>
                    )}
                    <p className="truncate text-[12px] text-subtle">
                      Last synced {new Date(account.lastSyncedAt).toLocaleString()}
                    </p>
                  </div>

                  {isAgency && (canConnect || canSync) && (
                    <select
                      aria-label={`Assign ${account.accountName} to client`}
                      value={account.clientId || ''}
                      disabled={assigningAccountId === account.id}
                      onChange={async (e) => {
                        const nextId = e.target.value || null;
                        setAssigningAccountId(account.id);
                        try {
                          await api.assignSocialAccountClient(account.id, nextId);
                          setConnectedAccounts((prev) =>
                            prev.map((a) => (a.id === account.id ? { ...a, clientId: nextId } : a)),
                          );
                        } catch (err) {
                          console.error('Failed to assign client:', err);
                        } finally {
                          setAssigningAccountId(null);
                        }
                      }}
                      className="h-8 max-w-[170px] rounded-[8px] border border-border bg-surface px-2 text-[12px] font-medium text-text focus:border-brand focus:outline-none"
                    >
                      <option value="">Agency (unassigned)</option>
                      {clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}

                  {canConnect && (
                    <Button
                      size="sm"
                      variant={account.needsReconnect ? 'primary' : 'secondary'}
                      title="Sign in again to renew access or grant missing permissions"
                      onClick={() => {
                        if (isAgency) setTargetClientId(account.clientId || '');
                        const platform = socialPlatforms.find((p) => p.id === account.platform);
                        if (platform) handleConnectAccount(platform, true);
                      }}
                    >
                      Reconnect
                    </Button>
                  )}

                  {canSync && (
                    <IconButton
                      label={`Refresh ${account.accountName}`}
                      onClick={() => handleRefreshAccount(account)}
                      disabled={syncingAccountId === account.id || syncingAll}
                    >
                      {syncingAccountId === account.id ? (
                        <Spinner className="h-4 w-4" />
                      ) : (
                        <RefreshIcon size={16} />
                      )}
                    </IconButton>
                  )}

                  {canDisconnect && (
                    <IconButton
                      label={`Disconnect ${account.accountName}`}
                      onClick={() => {
                        setAccountToDisconnect(account);
                        setDisconnectDialogOpen(true);
                      }}
                      disabled={syncingAll}
                      className="hover:text-danger"
                    >
                      <TrashIcon size={16} />
                    </IconButton>
                  )}
                </li>
                );
              })}
            </ul>
            )}
          </Card>
        ) : (
          <Card className="mb-6">
            <EmptyState
              icon={<UserCircleIcon size={40} />}
              title="Connect your first channel"
              description={
                canConnect
                  ? 'Everything you schedule goes to a connected channel, so this is the first step. It takes a minute.'
                  : 'Nothing has been connected to this organization yet. An administrator can connect the first one.'
              }
              action={
                canConnect ? (
                  <Button variant="primary" onClick={() => setAddChannelOpen(true)}>
                    <PlusIcon size={16} />
                    Add a channel
                  </Button>
                ) : undefined
              }
            />
          </Card>
        )}

        {isBraveBrowser && (
          <Alert tone="info" className="mb-6" title="Brave detected">
            Connections open in a new tab rather than a popup. Authorise there, close the
            tab, and the channel appears here on its own.
          </Alert>
        )}

        {/* Add a channel */}
        {/* Nothing until the permissions are in: the read-only note is only true once
            we know this role cannot connect. */}
        {!permissionsResolved && !permissionsFailed ? null : !canConnect ? (
          <Alert tone="info">
            You can see this organization&apos;s connected accounts but not add one.
            {canSync || canDisconnect
              ? ' '
              : ' Refreshing and disconnecting are an administrator’s to do as well.'}
            Ask an administrator if you need a change here.
          </Alert>
        ) : (
          // With nothing connected the empty state above already holds this button.
          !loading && currentAccountCount === 0 ? null : (
          <>
            <div className="mt-8 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-text">Channels</h2>
              <Button onClick={() => setAddChannelOpen(true)}>
                <PlusIcon size={16} />
                Add a channel
              </Button>
            </div>
          </>
          )
        )}

        {/* The catalogue, behind a button: it is a one-off action, and a permanent
            twelve-card grid buried the channels that are actually connected. */}
        <Modal
          open={addChannelOpen && canConnect}
          onClose={() => setAddChannelOpen(false)}
          size="lg"
          title="Add a channel"
        >
            {loading ? (
              <Loading label="Loading channels…" />
            ) : (
              <div className="space-y-4">
                {isAgency && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-border bg-surface-muted px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      {targetClient?.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={targetClient.logoUrl}
                          alt={targetClient.name}
                          className="h-7 w-7 rounded-lg object-cover ring-1 ring-border"
                        />
                      ) : (
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand/15 text-[12px] font-bold text-brand">
                          {(connectTargetLabel?.name || 'A').charAt(0).toUpperCase()}
                        </span>
                      )}
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-subtle">
                          Integrating channel for
                        </p>
                        <p className="text-[13px] font-semibold text-text">
                          {connectTargetLabel?.name}
                        </p>
                      </div>
                    </div>

                    <select
                      aria-label="Select client for new channel"
                      value={targetClientId}
                      onChange={(e) => setTargetClientId(e.target.value)}
                      className="h-9 rounded-[8px] border border-border bg-surface px-3 text-[13px] font-medium text-text focus:border-brand focus:outline-none"
                    >
                      <option value="">Agency (unassigned)</option>
                      {clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div
                  id="connect-platforms"
                  className="grid gap-3 sm:grid-cols-2"
                >
                  {socialPlatforms.map(platform => {
                    const connectedAccount = connectedAccounts.find((account) => {
                      if (account.platform !== platform.id) return false;
                      if (isAgency) return (account.clientId || '') === (targetClientId || '');
                      return true;
                    });
                    const isConnected = Boolean(connectedAccount);

                  return (
                    <button
                      key={platform.id}
                      type="button"
                      // Connected channels stay on the grid so the set reads as complete,
                      // but there is nothing left to do to them from here.
                      disabled={isConnected}
                      onClick={() => handleConnectAccount(platform)}
                      className={cn(
                        'flex h-full flex-col rounded-[14px] border bg-surface p-4 text-left transition-[transform,border-color,box-shadow]',
                        isConnected
                          ? 'cursor-default border-success/50'
                          : 'border-border hover:-translate-y-0.5 hover:border-border-strong hover:shadow-[var(--shadow-pop)]',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <PlatformIcon
                          platform={platform.id}
                          size={28}
                          style={{ color: platform.color }}
                        />
                        {isConnected ? (
                          <Badge tone="success">Connected</Badge>
                        ) : (
                          <PlusIcon size={16} className="text-subtle" />
                        )}
                      </div>

                      <p className="mt-3 text-[15px] font-semibold text-text">{platform.name}</p>
                      <p className="mt-1 text-[13px] leading-[1.6] text-muted">
                        {isConnected
                          ? `Connected as ${connectedAccount!.accountName}`
                          : platform.description}
                      </p>

                      {!isConnected && (
                        <span className="mt-3 text-[13px] font-semibold text-brand">
                          {platform.id === 'tiktok' ? 'Continue with TikTok' : 'Connect'}
                        </span>
                      )}
                    </button>
                    );
                  })}
                </div>
              </div>
            )}
        </Modal>

        {/* LinkedIn: Personal Profile vs. Company Page */}
        <Modal
          open={linkedinRouteOpen}
          onClose={() => setLinkedinRouteOpen(false)}
          size="md"
          title="How would you like to connect LinkedIn?"
        >
          <div className="space-y-3">
            <p className="text-[13px] text-muted">
              LinkedIn separates personal posting and Company Page management into two apps. Choose
              which account type you want to connect.
            </p>

            <div className="rounded-[10px] border border-border p-4">
              <p className="text-[15px] font-semibold text-text">Personal Profile</p>
              <p className="mt-0.5 text-[13px] text-muted">
                Publish posts directly to your personal LinkedIn profile.
              </p>
              <Button
                className="mt-3"
                onClick={() => {
                  setLinkedinMode('personal');
                  setLinkedinRouteOpen(false);
                  setConnectionMethod('oauth');
                  setManualTokenData({});
                  setManualError(null);
                  setConnectDialogOpen(true);
                }}
              >
                Connect Personal Profile
              </Button>
            </div>

            <div className="rounded-[10px] border border-border p-4">
              <p className="text-[15px] font-semibold text-text">Company Page</p>
              <p className="mt-0.5 text-[13px] text-muted">
                Publish posts and read analytics for LinkedIn Company Pages you admin (requires
                LinkedIn Community Management API credentials).
              </p>
              <Button
                className="mt-3"
                variant="secondary"
                onClick={() => {
                  setLinkedinMode('community');
                  setLinkedinRouteOpen(false);
                  setConnectionMethod('oauth');
                  setManualTokenData({});
                  setManualError(null);
                  setConnectDialogOpen(true);
                }}
              >
                Connect Company Page
              </Button>
            </div>
          </div>
        </Modal>

        {/* Instagram: which route */}
        <Modal
          open={instagramRouteOpen}
          onClose={() => setInstagramRouteOpen(false)}
          size="md"
          title="How would you like to connect Instagram?"
        >
          <div className="space-y-3">
            <p className="text-[13px] text-muted">
              What the account can do afterwards depends on the route.
            </p>

            <div className="rounded-[10px] border border-border p-4">
              <p className="text-[15px] font-semibold text-text">Instagram Login</p>
              <p className="mt-0.5 text-[13px] text-muted">
                Professional (Business or Creator) accounts. No Facebook Page needed.
              </p>
              <ul className="mt-2 space-y-1 text-[13px] text-muted">
                <li>• Automatic publishing, including Reels and stories</li>
                <li>• Comments and post metrics</li>
              </ul>
              <Button
                className="mt-3"
                onClick={() => {
                  setInstagramRouteOpen(false);
                  setConnectionMethod('oauth');
                  setManualTokenData({});
                  setManualError(null);
                  setConnectDialogOpen(true);
                }}
              >
                Connect to Instagram
              </Button>
            </div>

            <div className="rounded-[10px] border border-border p-4">
              <p className="text-[15px] font-semibold text-text">Through Facebook</p>
              <p className="mt-0.5 text-[13px] text-muted">
                For an Instagram account linked to a Page you have already connected.
                Meta serves direct messages and full insights on the Page&apos;s token, so this
                is the route that fills the inbox and the reach figures.
              </p>

              {pageLinkedInstagram.length === 0 ? (
                <p className="mt-2 text-[13px] text-subtle">
                  No connected Page has an Instagram professional account linked to it.
                  Connect the Facebook Page first.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {pageLinkedInstagram.map((entry: any) => (
                    <div
                      key={entry.instagramId}
                      className="flex items-center gap-3 rounded-[8px] border border-border px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-medium text-text">
                          @{entry.username}
                        </p>
                        <p className="truncate text-[12px] text-muted">via {entry.pageName}</p>
                      </div>
                      <Button
                        variant="secondary"
                        loading={connectingViaPage === entry.pageId}
                        disabled={Boolean(connectingViaPage)}
                        onClick={async () => {
                          if (connectingViaPage) return;
                          setConnectingViaPage(entry.pageId);
                          try {
                            await api.connectInstagramViaFacebook(entry.pageId);
                            setInstagramRouteOpen(false);
                            await fetchConnectedAccounts();
                          } catch (err: any) {
                            setManualError(
                              err?.response?.data?.message || 'Could not connect that account',
                            );
                          } finally {
                            setConnectingViaPage(null);
                          }
                        }}
                      >
                        {connectingViaPage === entry.pageId ? 'Connecting…' : 'Connect'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Modal>

        <ConnectAccountDialog
          open={connectDialogOpen}
          onClose={() => setConnectDialogOpen(false)}
          platform={selectedPlatform}
          method={connectionMethod}
          onMethodChange={setConnectionMethod}
          values={manualTokenData}
          onValuesChange={setManualTokenData}
          error={manualError}
          onDismissError={() => setManualError(null)}
          connecting={manualConnecting || oauthConnecting}
          onOAuthConnect={handleOAuthConnect}
          onManualConnect={handleManualConnect}
          targetLabel={connectTargetLabel}
          clientId={isAgency && targetClientId ? targetClientId : undefined}
          onConnected={() => {
            setConnectDialogOpen(false);
            setManualTokenData({});
            void fetchConnectedAccounts();
          }}
        />

        <Modal
          open={disconnectDialogOpen}
          onClose={() => {
            if (!disconnecting) setDisconnectDialogOpen(false);
          }}
          size="sm"
          title="Disconnect this channel?"
          footer={
            <>
              <Button
                variant="ghost"
                disabled={disconnecting}
                onClick={() => setDisconnectDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={disconnecting}
                disabled={disconnecting}
                onClick={handleDisconnectAccount}
              >
                Disconnect
              </Button>
            </>
          }
        >
          <p className="text-[14px] leading-relaxed text-muted">
            <span className="font-semibold text-text">{accountToDisconnect?.accountName}</span>{' '}
            will be removed and anything still scheduled to it will stop going out. You can
            connect it again later, but the schedule will not come back.
          </p>
        </Modal>

        {/* Facebook page selection, after OAuth hands back the pages this person admins */}
        <Modal
          open={pageSelectionOpen}
          onClose={() => {
            if (!connectingPage) closePageSelection();
          }}
          title="Choose a Facebook Page"
          description="Soocify posts to a Page, not to a personal profile. Pick the one to connect."
          footer={
            <>
              <Button variant="ghost" disabled={connectingPage} onClick={closePageSelection}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={handleSelectFacebookPage}
                loading={connectingPage}
                disabled={!selectedPage || connectingPage}
              >
                Connect Page
              </Button>
            </>
          }
        >
          {facebookPages.length === 0 ? (
            <Alert tone="warning">
              No Pages came back from Facebook. Soocify can only connect a Page you are an
              admin of — check your role on the Page, then try again.
            </Alert>
          ) : (
            <div className="flex flex-col gap-3">
              {facebookPages.map(page => (
                <OptionCard
                  key={page.id}
                  name="facebook-page"
                  selected={selectedPage?.id === page.id}
                  onSelect={() => setSelectedPage(page)}
                  icon={<Avatar src={page.profileImage} name={page.name} size={40} />}
                  title={page.name}
                  description={
                    <>
                      {page.category && <span>{page.category} · </span>}
                      {(page.followerCount || 0).toLocaleString()} followers
                    </>
                  }
                />
              ))}
            </div>
          )}
        </Modal>

        {/* How this works, for the first time through */}
        <Card className="mt-8">
          <CardHeader title="How connecting works" />
          <CardBody className="grid gap-6 md:grid-cols-2">
            <div>
              <p className="text-[13px] font-semibold text-text">For your own accounts</p>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-[13px] leading-[1.7] text-muted">
                <li>Pick the platform above.</li>
                <li>Authorise Soocify at that platform.</li>
                <li>Choose the page or profile to manage.</li>
                <li>Start scheduling.</li>
              </ol>
            </div>

            <div>
              <p className="text-[13px] font-semibold text-text">For client accounts</p>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-[13px] leading-[1.7] text-muted">
                <li>Make sure you have admin access to the client&apos;s account.</li>
                <li>Connect each client&apos;s channels separately.</li>
                <li>Switch between clients from the organization menu.</li>
                <li>Set up approvals per client.</li>
              </ol>
            </div>
          </CardBody>
        </Card>

        <UpgradeDialog
          open={upgradeDialogOpen}
          onClose={() => setUpgradeDialogOpen(false)}
          limitType="social_accounts"
          currentUsage={accessCheckResult?.currentUsage || currentAccountCount}
          limit={accessCheckResult?.limit || accountAccessCheck.limit}
          nextPlan={nextPlanLimits}
        />
      </div>
    </>
  );
}
