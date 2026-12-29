'use client';


// frontend/src/app/clients/[clientId]/page.tsx
import React, { useState, useEffect } from 'react';
import { isAllowedOAuthOrigin } from '@/utils/safeUrl';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  IconButton,
  Input,
  Loading,
  Modal,
  Select,
  SettingRow,
  Switch,
  Tabs,
  Textarea,
} from '@/components/ui';
import {
  ArrowBack as ArrowBackIcon,
  Business as BusinessIcon,
  Facebook as FacebookIcon,
  Instagram as InstagramIcon,
  Twitter as TwitterIcon,
  LinkedIn as LinkedInIcon,
  YouTube as YouTubeIcon,
  VideoLibrary as TikTokIcon,
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  Person as PersonIcon,
  Mail as MailIcon,
  Phone as PhoneIcon,
  Settings as SettingsIcon,
  Share as ShareIcon,
  Link as LinkIcon,
  Send as SendIcon,
  Refresh as RefreshIcon,
  Receipt as ReceiptIcon,
  Payment as PaymentIcon,
  Visibility as VisibilityIcon,
  Download as DownloadIcon,
  AttachMoney as AttachMoneyIcon,
} from '@/components/icons';
import { PLATFORMS, PlatformIcon, getPlatformColor, getPlatformIcon, getPlatformName } from '@/config/platforms';
import { PlatformType } from '@/types/post';
import { useRouter, useParams } from 'next/navigation';
import { useUser } from '@/hooks/useUser';
import api from '@/services/api';
import { useConfirm } from '@/hooks/useConfirm';
import ClientCalendar from '@/components/calendar/ClientCalendar';
import toast from '@/utils/toast';

// Icon per channel, taken from the shared catalogue so every connected account renders
// with its own mark rather than falling through to a blank avatar.
const platformIcons = Object.fromEntries(
  PLATFORMS.map(platform => [platform.id, getPlatformIcon(platform.id)]),
) as Record<string, React.ComponentType<any>>;

export default function ClientDetailPage() {
  const confirm = useConfirm();
  const router = useRouter();
  const params = useParams();
  const { user } = useUser();
  const [tabValue, setTabValue] = useState(0);
  const [client, setClient] = useState<any>(null);
  const [socialAccounts, setSocialAccounts] = useState<any[]>([]);
  const [addSocialOpen, setAddSocialOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [addMethodDialogOpen, setAddMethodDialogOpen] = useState(false);
  const [oauthPlatformSelect, setOauthPlatformSelect] = useState(false);
  const [linkedinRouteOpen, setLinkedinRouteOpen] = useState(false);
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);

  const [addingSocialAccount, setAddingSocialAccount] = useState(false);
  const [newSocialAccount, setNewSocialAccount] = useState({
    platform: '',
    accountName: '',
    accountId: '',
    accessToken: '',
  });

  // Billing state
  const [billingSettings, setBillingSettings] = useState<any>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [billingSummary, setBillingSummary] = useState<any>(null);
  const [billingLoading, setBillingLoading] = useState(false);
  const [createInvoiceOpen, setCreateInvoiceOpen] = useState(false);
  const [editBillingOpen, setEditBillingOpen] = useState(false);
  const [editingBillingSettings, setEditingBillingSettings] = useState({
    billingCycle: 'monthly',
    rate: 0,
    currency: 'USD',
    billingDay: 1,
    autoGenerateInvoice: true,
    sendInvoiceEmail: false,
  });
  const [newInvoice, setNewInvoice] = useState({
    items: [{ description: '', quantity: 1, unitPrice: 0 }],
    dueDate: '',
    notes: '',
    taxRate: 0,
    currency: 'USD',
  });

  const [clientAnalytics, setClientAnalytics] = useState<any>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [openAnalyticsPost, setOpenAnalyticsPost] = useState<any>(null);

  // Team members state
  const [assignedMembers, setAssignedMembers] = useState<any[]>([]);
  const [availableMembers, setAvailableMembers] = useState<any[]>([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [selectedAccessRole, setSelectedAccessRole] = useState<'manager' | 'editor' | 'viewer'>('editor');
  const [assigningMember, setAssigningMember] = useState(false);

  const currencies = [
    { code: 'USD', symbol: '$', name: 'US Dollar' },
    { code: 'EUR', symbol: '\u20AC', name: 'Euro' },
    { code: 'GBP', symbol: '\u00A3', name: 'British Pound' },
    { code: 'INR', symbol: '\u20B9', name: 'Indian Rupee' },
    { code: 'AUD', symbol: 'A$', name: 'Australian Dollar' },
    { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar' },
    { code: 'JPY', symbol: '\u00A5', name: 'Japanese Yen' },
    { code: 'CNY', symbol: '\u00A5', name: 'Chinese Yuan' },
    { code: 'NPR', symbol: '\u0930\u0942', name: 'Nepalese Rupee' },
  ];

  useEffect(() => {
    fetchClientDetails();
    fetchSocialAccounts();
    // Note: Team members are agency users assigned to this client
    // This would need a different API endpoint for client-team assignments
  }, [params.clientId]);

  // Fetch billing / team / analytics data when their tab is selected
  useEffect(() => {
    if (tabValue === 2) {
      fetchTeamMembers();
    } else if (tabValue === 3) {
      fetchClientAnalytics();
    } else if (tabValue === 4) { // Billing tab index
      fetchBillingData();
    }
  }, [tabValue, params.clientId]);

  const fetchTeamMembers = async () => {
    setTeamLoading(true);
    try {
      const res = await api.getClientTeamMembers(params.clientId as string);
      setAssignedMembers(res.data?.assigned || []);
      setAvailableMembers(res.data?.available || []);
    } catch (error) {
      console.error('Failed to fetch team members:', error);
    } finally {
      setTeamLoading(false);
    }
  };

  const handleAssignTeamMember = async () => {
    if (!selectedMemberId) return;
    setAssigningMember(true);
    try {
      const res = await api.assignClientTeamMember(
        params.clientId as string,
        selectedMemberId,
        selectedAccessRole,
      );
      setAssignedMembers(res.data?.assigned || []);
      setAvailableMembers(res.data?.available || []);
      setSelectedMemberId('');
      toast.success('Team member assigned');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to assign team member');
    } finally {
      setAssigningMember(false);
    }
  };

  const handleUpdateTeamMemberRole = async (
    userId: string,
    accessRole: 'manager' | 'editor' | 'viewer',
  ) => {
    try {
      const res = await api.updateClientTeamMemberRole(
        params.clientId as string,
        userId,
        accessRole,
      );
      setAssignedMembers(res.data?.assigned || []);
      setAvailableMembers(res.data?.available || []);
      toast.success('Access role updated');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to update access role');
    }
  };

  const handleRemoveTeamMember = async (userId: string) => {
    try {
      const res = await api.removeClientTeamMember(params.clientId as string, userId);
      setAssignedMembers(res.data?.assigned || []);
      setAvailableMembers(res.data?.available || []);
      toast.success('Team member removed');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to remove team member');
    }
  };

  const fetchClientAnalytics = async () => {
    setAnalyticsLoading(true);
    try {
      const res = await api.getDashboard(params.clientId as string);
      setClientAnalytics(res.data || null);
    } catch (error) {
      console.error('Failed to fetch client analytics:', error);
    } finally {
      setAnalyticsLoading(false);
    }
  };

  const fetchClientDetails = async () => {
    try {
      const response = await api.getClient(params.clientId as string);
      setClient(response.data);
    } catch (error) {
      console.error('Failed to fetch client details:', error);
    }
  };

  const fetchSocialAccounts = async () => {
    try {
      const response = await api.getSocialAccountsByClient(params.clientId as string);
      setSocialAccounts(response.data || []);
    } catch (error) {
      console.error('Failed to fetch social accounts:', error);
      setSocialAccounts([]);
    } finally {
      setLoading(false);
    }
  };

  const fetchBillingData = async () => {
    setBillingLoading(true);
    try {
      const clientId = params.clientId as string;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');
      const headers = {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      // Fetch billing settings, invoices, and summary in parallel
      const [settingsRes, invoicesRes, summaryRes] = await Promise.all([
        fetch(`${apiUrl}/clients/${clientId}/billing/settings`, { headers }),
        fetch(`${apiUrl}/clients/${clientId}/billing/invoices`, { headers }),
        fetch(`${apiUrl}/clients/${clientId}/billing/summary`, { headers }),
      ]);

      if (settingsRes.ok) {
        const settingsData = await settingsRes.json();
        const settings = settingsData.data || settingsData;
        setBillingSettings(settings);
        // Set default currency from billing settings
        if (settings?.currency) {
          setNewInvoice(prev => ({ ...prev, currency: settings.currency }));
        }
      }

      if (invoicesRes.ok) {
        const invoicesData = await invoicesRes.json();
        setInvoices((invoicesData.data?.invoices || invoicesData.invoices) || []);
      }

      if (summaryRes.ok) {
        const summaryData = await summaryRes.json();
        setBillingSummary(summaryData.data || summaryData);
      }
    } catch (error) {
      console.error('Failed to fetch billing data:', error);
    } finally {
      setBillingLoading(false);
    }
  };

  const handleCreateInvoice = async () => {
    try {
      const clientId = params.clientId as string;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/clients/${clientId}/billing/invoices`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: newInvoice.items.filter(item => item.description && item.unitPrice > 0),
          dueDate: newInvoice.dueDate ? new Date(newInvoice.dueDate).toISOString() : undefined,
          notes: newInvoice.notes,
          taxRate: newInvoice.taxRate,
          currency: newInvoice.currency,
        }),
      });

      if (response.ok) {
        setCreateInvoiceOpen(false);
        setNewInvoice({
          items: [{ description: '', quantity: 1, unitPrice: 0 }],
          dueDate: '',
          notes: '',
          taxRate: 0,
          currency: 'USD',
        });
        fetchBillingData();
        toast.success('Invoice created successfully!');
      } else {
        throw new Error('Failed to create invoice');
      }
    } catch (error) {
      console.error('Failed to create invoice:', error);
      toast.error('Failed to create invoice. Please try again.');
    }
  };

  const handleUpdateInvoiceStatus = async (invoiceId: string, status: string) => {
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/clients/${params.clientId}/billing/invoices/${invoiceId}/status`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status }),
      });

      if (response.ok) {
        fetchBillingData();
      } else {
        throw new Error('Failed to update invoice status');
      }
    } catch (error) {
      console.error('Failed to update invoice status:', error);
      toast.error('Failed to update invoice status. Please try again.');
    }
  };

  const addInvoiceItem = () => {
    setNewInvoice({
      ...newInvoice,
      items: [...newInvoice.items, { description: '', quantity: 1, unitPrice: 0 }],
    });
  };

  const removeInvoiceItem = (index: number) => {
    setNewInvoice({
      ...newInvoice,
      items: newInvoice.items.filter((_, i) => i !== index),
    });
  };

  const updateInvoiceItem = (index: number, field: string, value: any) => {
    const updatedItems = [...newInvoice.items];
    updatedItems[index] = { ...updatedItems[index], [field]: value };
    setNewInvoice({ ...newInvoice, items: updatedItems });
  };

  const getStatusTone = (status: string): 'success' | 'info' | 'danger' | 'warning' | 'neutral' => {
    switch (status) {
      case 'paid': return 'success';
      case 'sent': case 'pending': return 'info';
      case 'overdue': return 'danger';
      case 'partially_paid': return 'warning';
      default: return 'neutral';
    }
  };

  const formatCurrency = (amount: number, currency = 'USD') => {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  };

  const handleOpenEditBilling = () => {
    if (billingSettings) {
      setEditingBillingSettings({
        billingCycle: billingSettings.billingCycle || 'monthly',
        rate: billingSettings.rate || 0,
        currency: billingSettings.currency || 'USD',
        billingDay: billingSettings.billingDay || 1,
        autoGenerateInvoice: billingSettings.autoGenerateInvoice ?? true,
        sendInvoiceEmail: billingSettings.sendInvoiceEmail ?? false,
      });
    }
    setEditBillingOpen(true);
  };

  const handleSaveBillingSettings = async () => {
    try {
      const clientId = params.clientId as string;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/clients/${clientId}/billing/settings`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(editingBillingSettings),
      });

      if (response.ok) {
        setEditBillingOpen(false);
        fetchBillingData();
        toast.success('Billing settings updated successfully!');
      } else {
        throw new Error('Failed to update billing settings');
      }
    } catch (error) {
      console.error('Failed to update billing settings:', error);
      toast.error('Failed to update billing settings. Please try again.');
    }
  };


  const handleSelectOAuth = () => {
    setAddMethodDialogOpen(false);
    setOauthPlatformSelect(true);
  };

  const handleConnectViaOAuth = async (
    platform: string,
    linkedinMode?: 'personal' | 'community',
  ) => {
    if (platform === 'linkedin' && !linkedinMode) {
      setOauthPlatformSelect(false);
      setLinkedinRouteOpen(true);
      return;
    }

    setOauthPlatformSelect(false);
    setLinkedinRouteOpen(false);

    try {
      // First, get the OAuth URL from the authenticated endpoint
      // Pass clientId as the third parameter so social account is linked to this client
      const response = await api.getOAuthUrl(
        platform,
        undefined,
        params.clientId as string,
        linkedinMode,
      );
      const oauthUrl = response.data.url;

      // Open OAuth popup window
      const width = 600;
      const height = 700;
      // Use screenLeft/screenTop for better multi-monitor support
      const screenLeft = window.screenLeft ?? window.screenX;
      const screenTop = window.screenTop ?? window.screenY;
      const left = screenLeft + (window.innerWidth - width) / 2;
      const top = screenTop + (window.innerHeight - height) / 2;

      console.log('Opening OAuth URL:', oauthUrl);

      const popup = window.open(
        oauthUrl,
        'oauth',
        `width=${width},height=${height},left=${left},top=${top}`
      );

      // Listen for OAuth callback
      const handleMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin && !isAllowedOAuthOrigin(event.origin)) {
          return;
        }

        if (event.data.type === 'oauth-success') {
          fetchSocialAccounts();
          window.removeEventListener('message', handleMessage);
          toast.success(`Successfully connected ${platform} account!`);
        } else if (event.data.type === 'oauth-error') {
          toast.error(`Failed to connect: ${event.data.error}`);
          window.removeEventListener('message', handleMessage);
        }
      };

      window.addEventListener('message', handleMessage);
    } catch (error) {
      console.error('Failed to get OAuth URL:', error);
      toast.error('Failed to initiate OAuth connection. Please try again.');
    }
  };

  const handleAddManually = () => {
    setAddMethodDialogOpen(false);
    setAddSocialOpen(true);
  };

  const handleAddSocialAccount = async () => {
    const clientId = params.clientId as string;
    setAddingSocialAccount(true);

    try {
      if (newSocialAccount.platform === PlatformType.BLUESKY) {
        // Bluesky trades a handle and app password for a session; there is no token.
        await api.connectBlueskyAccount({
          identifier: newSocialAccount.accountId.trim(),
          appPassword: newSocialAccount.accessToken.trim(),
          clientId,
        });
      } else {
        await api.manualConnectSocialAccount(newSocialAccount.platform, {
          accessToken: newSocialAccount.accessToken,
          accountName: newSocialAccount.accountName,
          accountId: newSocialAccount.accountId,
          clientId,
        });
      }

      await fetchSocialAccounts();

      setAddSocialOpen(false);
      setNewSocialAccount({
        platform: '',
        accountName: '',
        accountId: '',
        accessToken: '',
      });
      toast.success('Social account connected');
    } catch (error: any) {
      console.error('Failed to add social account:', error);
      toast.error(
        error?.response?.data?.message ||
          'Failed to add social account. Check the credentials and try again.',
      );
    } finally {
      setAddingSocialAccount(false);
    }
  };

  const handleDeleteSocialAccount = async (accountId: string) => {
    if (!(await confirm({
      title: 'Disconnect this social account?',
      message: 'Scheduled posts for it will stop going out until it is reconnected.',
      confirmLabel: 'Disconnect',
      destructive: true,
    }))) {
      return;
    }

    try {
      await api.disconnectSocialAccount(accountId);
      await fetchSocialAccounts();
    } catch (error) {
      console.error('Failed to delete social account:', error);
      toast.error('Failed to disconnect social account. Please try again.');
    }
  };

  const handleRefreshAccount = async (accountId: string) => {
    if (!accountId) {
      console.error('Cannot sync account: accountId is undefined');
      toast.error('Cannot sync account: missing account ID');
      return;
    }
    setSyncingAccountId(accountId);
    try {
      console.log('Syncing account:', accountId);

      // Use the shared api service so the request gets the auth header and,
      // on a 401, is transparently refreshed and retried by the interceptor.
      const response = await api.syncSocialAccount(accountId);
      const updatedAccount = response.data;
      console.log('✅ Account synced successfully:', updatedAccount);

      // Update the specific account in the list
      setSocialAccounts(prev =>
        prev.map(acc => acc.id === accountId ? updatedAccount : acc)
      );
    } catch (error) {
      console.error('Failed to sync account:', error);
      toast.error('Failed to sync account. Please try again.');
    } finally {
      setSyncingAccountId(null);
    }
  };

  const handleRefreshAllAccounts = async () => {
    setSyncingAll(true);
    try {
      console.log('Syncing all accounts for client...');

      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'https://dev.soocify.com/api/v1';
      const token = localStorage.getItem('socify_access_token');

      const response = await fetch(`${apiUrl}/social-accounts/sync/organization/${params.clientId}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const result = await response.json();
        console.log('✅ All accounts synced:', result);

        // Refresh the accounts list to show updated data
        await fetchSocialAccounts();

        toast.success(`Successfully synced ${result.success}/${result.total} accounts!`);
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

  const handleTabChange = (newValue: number) => {
    setTabValue(newValue);
  };

  if (loading) {
    return (
      <>
        <div className="flex justify-center py-16">
          <Loading />
        </div>
      </>
    );
  }

  const PANEL = 'rounded-xl border border-border bg-surface p-6';

  /** Invoice grid: description, qty, unit price, amount, remove. */
  const INVOICE_ROW = 'grid grid-cols-[1fr_100px_120px_120px_40px] items-center gap-2';

  return (
    <>
      <div className="mx-auto w-full max-w-[1400px]">
        <div className="mb-6">
          <Button
            className="mb-4"
            icon={<ArrowBackIcon fontSize="small" />}
            onClick={() => router.push('/clients')}
          >
            Back to Clients
          </Button>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <span className="grid size-[60px] shrink-0 place-items-center rounded-full bg-brand text-white">
                <BusinessIcon />
              </span>
              <div>
                <h1 className="text-2xl font-bold text-text">
                  {client?.companyName || client?.name}
                </h1>
                <p className="text-text-muted">
                  {client?.name && `Contact: ${client.name}`}
                  {client?.industry && ` • ${client.industry}`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={client?.status === 'active' ? 'success' : 'neutral'}>
                {client?.status}
              </Badge>
              <Button
                icon={<SettingsIcon fontSize="small" />}
                onClick={() => router.push(`/clients/${params.clientId}/settings`)}
              >
                Settings
              </Button>
            </div>
          </div>
        </div>

        <section className={`${PANEL} mb-6`}>
          <h2 className="mb-4 text-lg font-semibold text-text">Contact Information</h2>
          <div className="grid gap-6 md:grid-cols-4">
            <div>
              <p className="text-sm text-text-muted">Contact Email</p>
              <p className="mt-1 flex items-center gap-2 text-text">
                <MailIcon fontSize="small" className="text-muted" />
                {client?.email || 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-sm text-text-muted">Phone</p>
              <p className="mt-1 flex items-center gap-2 text-text">
                <PhoneIcon fontSize="small" className="text-muted" />
                {client?.phone || 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-sm text-text-muted">Website</p>
              <p className="mt-1 flex items-center gap-2 text-text">
                <LinkIcon fontSize="small" className="text-muted" />
                {client?.website || 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-sm text-text-muted">Client Since</p>
              <p className="mt-1 text-text">
                {client?.createdAt ? new Date(client.createdAt).toLocaleDateString() : 'N/A'}
              </p>
            </div>
          </div>

          {(client?.panOrVatNumber || client?.address) && (
            <>
              <hr className="my-6 border-border" />
              <h2 className="mb-4 text-lg font-semibold text-text">Billing Information</h2>
              <div className="grid gap-6 md:grid-cols-3">
                {client?.panOrVatNumber && (
                  <div>
                    <p className="text-sm text-text-muted">PAN/VAT Number</p>
                    <p className="mt-1 text-text">{client.panOrVatNumber}</p>
                  </div>
                )}
                {client?.address && (
                  <div>
                    <p className="text-sm text-text-muted">Address</p>
                    <p className="mt-1 text-text">
                      {client.address}
                      {client.city && `, ${client.city}`}
                      {client.state && `, ${client.state}`}
                      {client.zipCode && ` ${client.zipCode}`}
                      {client.country && `, ${client.country}`}
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        <Tabs
          value={String(tabValue)}
          onChange={(id) => handleTabChange(Number(id))}
          items={[
            { id: '0', label: 'Social Accounts' },
            { id: '1', label: 'Calendar' },
            { id: '2', label: 'Team Members' },
            { id: '3', label: 'Analytics' },
            { id: '4', label: 'Billing', icon: <ReceiptIcon fontSize="small" /> },
          ]}
        />

        <div className="py-6">
          {tabValue === 0 && (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-lg font-semibold text-text">
                  Connected Social Media Accounts
                </h2>
                <div className="flex gap-2">
                  <Button
                    icon={<RefreshIcon fontSize="small" />}
                    loading={syncingAll}
                    onClick={handleRefreshAllAccounts}
                    disabled={socialAccounts.length === 0}
                  >
                    {syncingAll ? 'Syncing...' : 'Refresh All'}
                  </Button>
                  <Button
                    variant="primary"
                    icon={<SendIcon fontSize="small" />}
                    onClick={() => router.push(`/clients/${params.clientId}/create-post`)}
                    disabled={socialAccounts.length === 0}
                  >
                    Create Post
                  </Button>
                  <Button
                    icon={<AddIcon fontSize="small" />}
                    onClick={() => setAddMethodDialogOpen(true)}
                  >
                    Add Account
                  </Button>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {socialAccounts.map((account) => {
                  const Icon = platformIcons[account.platform as keyof typeof platformIcons];

                  return (
                    <Card key={account.id}>
                      <CardBody>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex gap-4">
                            <Avatar
                              src={account.profileImageUrl || undefined}
                              name={account.accountName}
                            />
                            <div className="min-w-0">
                              <p className="font-medium text-text">{account.accountName}</p>
                              <p className="text-sm text-text-muted">@{account.accountId}</p>
                              <p className="text-sm text-text-muted">
                                {account.followerCount?.toLocaleString() || 0} followers
                              </p>
                              <p className="text-xs text-text-muted">
                                Last synced:{' '}
                                {account.lastSyncedAt
                                  ? new Date(account.lastSyncedAt).toLocaleString()
                                  : 'Never'}
                              </p>
                            </div>
                          </div>
                          <div className="flex gap-1">
                            <IconButton
                              label={`Refresh ${account.accountName}`}
                              onClick={() => handleRefreshAccount(account.id)}
                              disabled={syncingAccountId === account.id || syncingAll}
                            >
                              <RefreshIcon fontSize="small" />
                            </IconButton>
                            <IconButton
                              label={`Remove ${account.accountName}`}
                              onClick={() => handleDeleteSocialAccount(account.id)}
                              disabled={syncingAll}
                            >
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </div>
                        </div>
                        <div className="mt-4 flex items-center gap-2">
                          <Switch
                            label="Active"
                            checked={account.isActive}
                            onChange={() => undefined}
                          />
                          <span className="text-sm text-text">Active</span>
                        </div>
                      </CardBody>
                    </Card>
                  );
                })}
              </div>
            </>
          )}

          {tabValue === 1 && <ClientCalendar clientId={params.clientId as string} />}

          {tabValue === 2 && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-text">Assigned Team Members</h2>
                  <p className="text-sm text-text-muted">
                    Control which agency team members can access and manage this client.
                  </p>
                </div>
              </div>

              {/* Assign team member bar */}
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface-muted/50 p-4">
                <div className="min-w-[220px] flex-1">
                  <label
                    htmlFor="assign-team-member"
                    className="mb-1.5 block text-xs font-semibold text-text"
                  >
                    Team Member
                  </label>
                  <select
                    id="assign-team-member"
                    value={selectedMemberId}
                    onChange={(e) => setSelectedMemberId(e.target.value)}
                    disabled={teamLoading || availableMembers.length === 0}
                    className="h-10 w-full rounded-[10px] border border-border bg-surface px-3 text-sm text-text focus:border-brand focus:outline-none"
                  >
                    <option value="">
                      {availableMembers.length === 0
                        ? 'All organization members are assigned'
                        : 'Select a team member…'}
                    </option>
                    {availableMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {[m.firstName, m.lastName].filter(Boolean).join(' ') || m.email} ({m.role})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="w-40">
                  <label
                    htmlFor="assign-access-role"
                    className="mb-1.5 block text-xs font-semibold text-text"
                  >
                    Client Access
                  </label>
                  <select
                    id="assign-access-role"
                    value={selectedAccessRole}
                    onChange={(e) =>
                      setSelectedAccessRole(e.target.value as 'manager' | 'editor' | 'viewer')
                    }
                    className="h-10 w-full rounded-[10px] border border-border bg-surface px-3 text-sm text-text focus:border-brand focus:outline-none"
                  >
                    <option value="manager">Manager</option>
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                  </select>
                </div>

                <Button
                  variant="primary"
                  onClick={handleAssignTeamMember}
                  disabled={!selectedMemberId || assigningMember}
                  loading={assigningMember}
                >
                  Assign member
                </Button>
              </div>

              {teamLoading ? (
                <div className="flex justify-center py-8">
                  <Loading />
                </div>
              ) : assignedMembers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-8 text-center">
                  <p className="text-sm font-medium text-text">No team members assigned yet</p>
                  <p className="mt-1 text-xs text-text-muted">
                    Select an agency team member above to grant them access to this client.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {assignedMembers.map((member) => {
                    const fullName =
                      [member.firstName, member.lastName].filter(Boolean).join(' ') || member.email;
                    return (
                      <div
                        key={member.userId}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar src={member.avatarUrl} name={fullName} size={36} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="truncate text-sm font-semibold text-text">{fullName}</p>
                              <Badge tone="neutral">{member.orgRole}</Badge>
                            </div>
                            <p className="truncate text-xs text-text-muted">{member.email}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <select
                            aria-label={`Access role for ${fullName}`}
                            value={member.accessRole || 'editor'}
                            onChange={(e) =>
                              handleUpdateTeamMemberRole(
                                member.userId,
                                e.target.value as 'manager' | 'editor' | 'viewer',
                              )
                            }
                            className="h-8 rounded-[8px] border border-border bg-surface px-2.5 text-xs font-medium text-text focus:border-brand focus:outline-none"
                          >
                            <option value="manager">Manager</option>
                            <option value="editor">Editor</option>
                            <option value="viewer">Viewer</option>
                          </select>

                          <IconButton
                            label={`Remove ${fullName}`}
                            onClick={() => handleRemoveTeamMember(member.userId)}
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tabValue === 3 &&
            (analyticsLoading ? (
              <div className="flex justify-center py-8">
                <Loading />
              </div>
            ) : (() => {
              const stats = clientAnalytics?.stats;
              const windowDays = clientAnalytics?.period?.windowDays ?? 30;
              const recentPosts = clientAnalytics?.recentPosts || [];
              const upcomingPosts = clientAnalytics?.upcomingPosts || [];
              const formatCompact = (value: number | null | undefined): string => {
                const n = value ?? 0;
                if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
                if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
                return `${n}`;
              };
              const formatChange = (pct: number): string => `${pct >= 0 ? '+' : ''}${pct}%`;
              const statsCards = stats
                ? [
                    { title: 'Posts', value: `${stats.totalPosts}`, change: stats.totalPostsChange, color: 'text-brand' },
                    { title: 'Scheduled', value: `${stats.scheduled}`, change: null, color: 'text-info' },
                    { title: 'Reach', value: formatCompact(stats.totalReach), change: stats.totalReachChange, color: 'text-success' },
                    { title: 'Engagement rate', value: `${stats.engagementRate}%`, change: null, color: 'text-warning' },
                  ]
                : [];

              return (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-lg font-semibold text-text">Analytics</h2>
                    <p className="text-xs text-text-muted">
                      Here&apos;s how {client?.name}&apos;s channels did in the last {windowDays} days.
                    </p>
                  </div>

                  {/* 4 KPI cards — same layout as Dashboard */}
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {statsCards.map((stat) => (
                      <div key={stat.title} className="min-w-0 rounded-xl border border-border bg-surface p-4">
                        <p className={`mb-1 truncate text-xs font-semibold uppercase tracking-wide ${stat.color}`}>
                          {stat.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <p className="text-xl font-bold tabular-nums text-text">{stat.value}</p>
                          {stat.change !== null && (
                            <span className="flex items-center gap-1.5 text-xs text-text-subtle">
                              <Badge tone={stat.change < 0 ? 'danger' : 'success'}>
                                {formatChange(stat.change)}
                              </Badge>
                              vs previous {windowDays} days
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Recent posts performance + Coming up — same 2/1 grid as Dashboard */}
                  <div className="grid gap-6 lg:grid-cols-3">
                    <section className="overflow-hidden rounded-2xl border border-border bg-surface lg:col-span-2">
                      <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
                        <h3 className="text-[15px] font-semibold text-text">Recent posts performance</h3>
                      </div>
                      {recentPosts.length > 0 ? (
                        <div className="divide-y divide-border">
                          {recentPosts.map((post: any) => (
                            <div key={post.id} className="flex items-center transition-colors hover:bg-surface-muted">
                              <button
                                type="button"
                                onClick={() => setOpenAnalyticsPost(post)}
                                className="flex min-w-0 flex-1 items-center gap-4 py-3.5 pl-5 text-left"
                              >
                                <div className="flex shrink-0 -space-x-1.5">
                                  {(post.platforms || []).slice(0, 3).map((p: string) => (
                                    <span
                                      key={p}
                                      title={getPlatformName(p)}
                                      className="flex size-7 items-center justify-center rounded-full border-2 border-surface bg-surface-muted"
                                    >
                                      <PlatformIcon platform={p} sx={{ fontSize: 15, color: getPlatformColor(p) }} />
                                    </span>
                                  ))}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium text-text">{post.title}</p>
                                  <p className="mt-0.5 truncate text-xs text-text-subtle">
                                    {new Date(post.createdAt).toLocaleString(undefined, {
                                      month: 'short',
                                      day: 'numeric',
                                      hour: 'numeric',
                                      minute: '2-digit',
                                    })}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-5 text-right tabular-nums">
                                  <div className="min-w-[56px]">
                                    <p className="text-sm font-semibold text-text">{formatCompact(post.reach)}</p>
                                    <p className="text-[11px] text-text-subtle">Reach</p>
                                  </div>
                                  <div className="hidden min-w-[56px] sm:block lg:hidden xl:block">
                                    <p className="text-sm font-semibold text-text">{formatCompact(post.views)}</p>
                                    <p className="text-[11px] text-text-subtle">Views</p>
                                  </div>
                                  <div className="hidden min-w-[56px] sm:block">
                                    <p className="text-sm font-semibold text-text">{formatCompact(post.engagement)}</p>
                                    <p className="text-[11px] text-text-subtle">Engagement</p>
                                  </div>
                                </div>
                              </button>
                              <Button
                                size="sm"
                                className="mx-4 shrink-0"
                                onClick={() => router.push(`/posts/${post.id}`)}
                              >
                                Open
                              </Button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="px-5 py-10 text-center">
                          <p className="text-sm font-medium text-text">No published posts yet</p>
                          <p className="mt-1 text-xs text-text-muted">
                            Once a post goes out for {client?.name}, its reach and engagement show up here.
                          </p>
                        </div>
                      )}
                    </section>

                    <section className="overflow-hidden rounded-2xl border border-border bg-surface">
                      <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
                        <h3 className="text-[15px] font-semibold text-text">Coming up</h3>
                      </div>
                      {upcomingPosts.length > 0 ? (
                        <div className="divide-y divide-border">
                          {upcomingPosts.map((post: any) => {
                            const when = new Date(post.scheduledFor);
                            const valid = !isNaN(when.getTime());
                            return (
                              <div key={post.id} className="flex items-center gap-3.5 px-5 py-3.5">
                                <div className="flex w-11 shrink-0 flex-col items-center rounded-lg border border-border py-1 leading-none">
                                  <span className="text-[10px] font-semibold uppercase text-brand">
                                    {valid ? when.toLocaleDateString(undefined, { month: 'short' }) : '—'}
                                  </span>
                                  <span className="mt-0.5 text-base font-semibold text-text">
                                    {valid ? when.getDate() : ''}
                                  </span>
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium text-text">{post.title}</p>
                                  <p className="mt-0.5 text-xs text-text-subtle">
                                    {valid
                                      ? when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
                                      : '—'}
                                  </p>
                                </div>
                                <div className="flex shrink-0 -space-x-1.5">
                                  {(post.platforms || []).slice(0, 3).map((p: string) => (
                                    <span
                                      key={p}
                                      title={getPlatformName(p)}
                                      className="flex size-7 items-center justify-center rounded-full border-2 border-surface bg-surface-muted"
                                    >
                                      <PlatformIcon platform={p} sx={{ fontSize: 15, color: getPlatformColor(p) }} />
                                    </span>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="px-5 py-10 text-center">
                          <p className="text-sm font-medium text-text">Nothing scheduled</p>
                          <p className="mt-1 text-xs text-text-muted">
                            Plan a few posts ahead and they&apos;ll line up here.
                          </p>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Post breakdown modal */}
                  <Modal
                    open={!!openAnalyticsPost}
                    onClose={() => setOpenAnalyticsPost(null)}
                    size="md"
                    title={openAnalyticsPost?.title}
                    footer={
                      openAnalyticsPost ? (
                        <>
                          <Button onClick={() => setOpenAnalyticsPost(null)}>Close</Button>
                          <Button
                            variant="primary"
                            onClick={() => router.push(`/posts/${openAnalyticsPost.id}`)}
                          >
                            Open post
                          </Button>
                        </>
                      ) : undefined
                    }
                  >
                    {openAnalyticsPost && (
                      <div className="space-y-4">
                        <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                          {[
                            ['Reach', openAnalyticsPost.reach ?? 0],
                            ['Views', openAnalyticsPost.views ?? 0],
                            ['Engagement', openAnalyticsPost.engagement ?? 0],
                            ['Likes', openAnalyticsPost.likes ?? 0],
                            ['Comments', openAnalyticsPost.comments ?? 0],
                            ['Shares', openAnalyticsPost.shares ?? 0],
                          ].map(([label, val]) => (
                            <div key={String(label)} className="rounded-lg border border-border p-2.5 text-center">
                              <p className="text-sm font-bold tabular-nums text-text">
                                {formatCompact(Number(val))}
                              </p>
                              <p className="text-[11px] text-text-subtle">{label}</p>
                            </div>
                          ))}
                        </div>
                        {(openAnalyticsPost.platformBreakdown || []).length > 0 && (
                          <div className="divide-y divide-border rounded-xl border border-border">
                            {openAnalyticsPost.platformBreakdown.map((pl: any, idx: number) => (
                              <div key={idx} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                                <div className="flex items-center gap-2">
                                  <PlatformIcon
                                    platform={pl.platform}
                                    sx={{ fontSize: 16, color: getPlatformColor(pl.platform) }}
                                  />
                                  <span className="text-xs font-medium text-text">
                                    {pl.accountName || getPlatformName(pl.platform)}
                                  </span>
                                </div>
                                <div className="flex gap-4 text-xs tabular-nums text-text-muted">
                                  <span>{formatCompact(pl.reach)} reach</span>
                                  <span>{formatCompact(pl.engagement)} eng.</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </Modal>
                </div>
              );
            })())}

          {tabValue === 4 &&
            (billingLoading ? (
              <div className="flex justify-center py-8">
                <Loading />
              </div>
            ) : (
              <>
                <div className="mb-8 grid gap-6 md:grid-cols-4">
                  {(
                    [
                      [
                        'Total Invoiced',
                        formatCurrency(billingSummary?.totalInvoiced || 0),
                        <AttachMoneyIcon key="i" className="text-brand" />,
                        'text-text',
                      ],
                      [
                        'Total Paid',
                        formatCurrency(billingSummary?.totalPaid || 0),
                        <PaymentIcon key="p" className="text-success" />,
                        'text-success',
                      ],
                      [
                        'Outstanding',
                        formatCurrency(billingSummary?.totalOutstanding || 0),
                        <ReceiptIcon key="o" className="text-warning" />,
                        'text-warning',
                      ],
                      [
                        'Total Invoices',
                        String(billingSummary?.invoiceCount || 0),
                        <ReceiptIcon key="c" className="text-info" />,
                        'text-text',
                      ],
                    ] as [string, string, React.ReactNode, string][]
                  ).map(([label, value, icon, tone]) => (
                    <Card key={label}>
                      <CardBody>
                        <p className="mb-1 flex items-center gap-2 text-sm text-text-muted">
                          {icon}
                          {label}
                        </p>
                        <p className={`text-xl font-bold ${tone}`}>{value}</p>
                      </CardBody>
                    </Card>
                  ))}
                </div>

                <Card className="mb-8">
                  <CardBody>
                    <div className="mb-4 flex items-center justify-between gap-4">
                      <h2 className="text-lg font-semibold text-text">Billing Settings</h2>
                      <Button
                        size="sm"
                        icon={<EditIcon fontSize="small" />}
                        onClick={handleOpenEditBilling}
                      >
                        Edit Settings
                      </Button>
                    </div>
                    {billingSettings ? (
                      <div className="grid gap-4 md:grid-cols-4">
                        <div>
                          <p className="text-sm text-text-muted">Billing Cycle</p>
                          <p className="capitalize text-text">
                            {billingSettings.billingCycle || 'Monthly'}
                          </p>
                        </div>
                        <div>
                          <p className="text-sm text-text-muted">Rate</p>
                          <p className="text-text">
                            {formatCurrency(
                              billingSettings.rate || 0,
                              billingSettings.currency || 'USD',
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="mb-1 text-sm text-text-muted">Status</p>
                          <Badge
                            tone={billingSettings.status === 'active' ? 'success' : 'neutral'}
                            className="capitalize"
                          >
                            {billingSettings.status || 'Active'}
                          </Badge>
                        </div>
                        <div>
                          <p className="text-sm text-text-muted">Next Billing Date</p>
                          <p className="text-text">
                            {billingSettings.nextBillingDate
                              ? new Date(billingSettings.nextBillingDate).toLocaleDateString()
                              : 'Not set'}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <Alert tone="info">
                        No billing settings configured yet. Click &quot;Edit Settings&quot; to set
                        up billing for this client.
                      </Alert>
                    )}
                  </CardBody>
                </Card>

                <div className="mb-4 flex items-center justify-between gap-4">
                  <h2 className="text-lg font-semibold text-text">Invoices</h2>
                  <Button
                    variant="primary"
                    icon={<AddIcon fontSize="small" />}
                    onClick={() => setCreateInvoiceOpen(true)}
                  >
                    Create Invoice
                  </Button>
                </div>

                {invoices.length === 0 ? (
                  <Alert tone="info">
                    No invoices yet. Create your first invoice by clicking the button above.
                  </Alert>
                ) : (
                  <div className="rounded-xl border border-border bg-surface">
                    <ul className="divide-y divide-border">
                      {invoices.map((invoice) => (
                        <li key={invoice.id} className="flex flex-wrap items-center gap-4 p-4">
                          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand/15 text-brand">
                            <ReceiptIcon fontSize="small" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-text">
                                {invoice.invoiceNumber}
                              </span>
                              <Badge tone={getStatusTone(invoice.status)} className="capitalize">
                                {invoice.status}
                              </Badge>
                            </div>
                            <p className="text-sm text-text-muted">
                              Issued: {new Date(invoice.issueDate).toLocaleDateString()} • Due:{' '}
                              {new Date(invoice.dueDate).toLocaleDateString()}
                            </p>
                            <p className="text-sm font-medium text-brand">
                              Total: {formatCurrency(invoice.total, invoice.currency)} • Paid:{' '}
                              {formatCurrency(invoice.amountPaid, invoice.currency)} • Due:{' '}
                              {formatCurrency(invoice.amountDue, invoice.currency)}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <Select
                              fieldClassName="min-w-[120px]"
                              value={invoice.status}
                              onChange={(e) =>
                                handleUpdateInvoiceStatus(invoice.id, e.target.value)
                              }
                            >
                              <option value="draft">Draft</option>
                              <option value="pending">Pending</option>
                              <option value="sent">Sent</option>
                              <option value="paid">Paid</option>
                              <option value="partially_paid">Partially Paid</option>
                              <option value="overdue">Overdue</option>
                              <option value="cancelled">Cancelled</option>
                            </Select>
                            <IconButton label={`View ${invoice.invoiceNumber}`}>
                              <VisibilityIcon fontSize="small" />
                            </IconButton>
                            <IconButton label={`Download ${invoice.invoiceNumber}`}>
                              <DownloadIcon fontSize="small" />
                            </IconButton>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ))}
        </div>

        {/* Add Method Selection Dialog */}
        <Modal
          open={addMethodDialogOpen}
          onClose={() => setAddMethodDialogOpen(false)}
          size="md"
          title="How would you like to add a social media account?"
          footer={<Button onClick={() => setAddMethodDialogOpen(false)}>Cancel</Button>}
        >
          <div className="flex flex-col gap-4">
            <button
              type="button"
              onClick={handleAddManually}
              className="rounded-xl border-2 border-brand p-4 text-left transition-colors hover:bg-surface-muted"
            >
              <span className="block text-lg font-semibold text-text">Manual Entry</span>
              <span className="block text-sm text-text-muted">
                Add account details manually (account name, username/ID, and optional API tokens)
              </span>
            </button>

            <button
              type="button"
              onClick={handleSelectOAuth}
              className="rounded-xl border-2 border-success p-4 text-left transition-colors hover:bg-surface-muted"
            >
              <span className="block text-lg font-semibold text-text">Connect via OAuth</span>
              <span className="block text-sm text-text-muted">
                Login directly with your social media credentials for automatic setup and token
                management
              </span>
              <span className="mt-4 flex flex-wrap gap-2">
                {['Facebook', 'Instagram', 'Twitter', 'LinkedIn', 'YouTube', 'TikTok', 'Bluesky'].map(
                  (platform) => (
                    <Badge key={platform} tone="success">
                      {platform}
                    </Badge>
                  ),
                )}
              </span>
            </button>
          </div>
        </Modal>

        {/* OAuth Platform Selection Dialog */}
        <Modal
          open={oauthPlatformSelect}
          onClose={() => setOauthPlatformSelect(false)}
          size="md"
          title="Select Platform to Connect"
          footer={<Button onClick={() => setOauthPlatformSelect(false)}>Cancel</Button>}
        >
          <p className="mb-6 text-sm text-text-muted">
            Choose which social media platform you want to connect via OAuth. You&apos;ll be
            redirected to login with your account.
          </p>
          <div className="grid grid-cols-2 gap-4">
            {PLATFORMS.filter((platform) => platform.connectMethod === 'oauth').map((platform) => {
              const Icon = getPlatformIcon(platform.id)!;

              return (
                <button
                  key={platform.id}
                  type="button"
                  onClick={() => handleConnectViaOAuth(platform.id)}
                  className="rounded-xl border border-border p-4 text-center transition-transform hover:scale-105 hover:bg-surface-muted"
                >
                  <Icon style={{ fontSize: 40, color: platform.color }} />
                  <span className="mt-1 block text-sm font-medium text-text">{platform.name}</span>
                </button>
              );
            })}
          </div>
        </Modal>

        {/* LinkedIn: Personal Profile vs. Company Page */}
        <Modal
          open={linkedinRouteOpen}
          onClose={() => setLinkedinRouteOpen(false)}
          size="md"
          title="How would you like to connect LinkedIn?"
        >
          <div className="space-y-3">
            <p className="text-sm text-text-muted">
              LinkedIn separates personal posting and Company Page management into two apps. Choose
              which account type you want to connect.
            </p>
            <div className="rounded-xl border border-border p-4">
              <p className="font-semibold text-text">Personal Profile</p>
              <p className="mt-0.5 text-sm text-text-muted">
                Publish posts directly to your personal LinkedIn profile.
              </p>
              <Button
                className="mt-3"
                onClick={() => handleConnectViaOAuth('linkedin', 'personal')}
              >
                Connect Personal Profile
              </Button>
            </div>
            <div className="rounded-xl border border-border p-4">
              <p className="font-semibold text-text">Company Page</p>
              <p className="mt-0.5 text-sm text-text-muted">
                Publish posts and read analytics for LinkedIn Company Pages you admin (requires
                LinkedIn Community Management API credentials).
              </p>
              <Button
                className="mt-3"
                variant="secondary"
                onClick={() => handleConnectViaOAuth('linkedin', 'community')}
              >
                Connect Company Page
              </Button>
            </div>
          </div>
        </Modal>

        {/* Add Social Account Dialog */}
        <Modal
          open={addSocialOpen}
          onClose={() => setAddSocialOpen(false)}
          size="md"
          title="Add Social Media Account Manually"
          footer={
            <>
              <Button onClick={() => setAddSocialOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={handleAddSocialAccount}
                loading={addingSocialAccount}
                disabled={
                  !newSocialAccount.platform ||
                  !newSocialAccount.accountId ||
                  !newSocialAccount.accessToken
                }
              >
                {addingSocialAccount ? 'Connecting…' : 'Add Account'}
              </Button>
            </>
          }
        >
          <Alert tone="info" className="mb-4">
            {newSocialAccount.platform === PlatformType.BLUESKY
              ? 'Bluesky connects with your handle and an app password from Settings → App passwords — it has no OAuth flow.'
              : "Paste the credentials you generated in the platform's developer portal. The account is verified against the platform before it is saved."}
          </Alert>

          <Select
            label="Platform"
            fieldClassName="mb-4"
            value={newSocialAccount.platform}
            onChange={(e) =>
              setNewSocialAccount({ ...newSocialAccount, platform: e.target.value })
            }
          >
            {PLATFORMS.map((platform) => (
              <option key={platform.id} value={platform.id}>
                {platform.name}
              </option>
            ))}
          </Select>

          <Input
            label="Account Name"
            fieldClassName="mb-4"
            placeholder="e.g., My Business Page"
            value={newSocialAccount.accountName}
            onChange={(e) =>
              setNewSocialAccount({ ...newSocialAccount, accountName: e.target.value })
            }
            hint="Display name for this account"
          />

          <Input
            label={
              newSocialAccount.platform === PlatformType.BLUESKY ? 'Handle' : 'Account ID/Username'
            }
            fieldClassName="mb-4"
            placeholder={
              newSocialAccount.platform === PlatformType.BLUESKY
                ? 'e.g., yourname.bsky.social'
                : 'e.g., @mybusiness or page_id'
            }
            value={newSocialAccount.accountId}
            onChange={(e) =>
              setNewSocialAccount({ ...newSocialAccount, accountId: e.target.value })
            }
            hint="The unique identifier or username for the account"
          />

          <Input
            label={
              newSocialAccount.platform === PlatformType.BLUESKY ? 'App Password' : 'Access Token'
            }
            type="password"
            placeholder={
              newSocialAccount.platform === PlatformType.BLUESKY
                ? 'xxxx-xxxx-xxxx-xxxx'
                : 'Enter API access token for automated posting'
            }
            value={newSocialAccount.accessToken}
            onChange={(e) =>
              setNewSocialAccount({ ...newSocialAccount, accessToken: e.target.value })
            }
            hint="The account is verified with the platform before it is saved"
          />
        </Modal>

        {/* Create Invoice Dialog */}
        <Modal
          open={createInvoiceOpen}
          onClose={() => setCreateInvoiceOpen(false)}
          size="lg"
          title="Invoice"
          description="Draft — not yet issued"
          footer={
            <>
              <Button onClick={() => setCreateInvoiceOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                icon={<ReceiptIcon fontSize="small" />}
                onClick={handleCreateInvoice}
                disabled={!newInvoice.items.some((item) => item.description && item.unitPrice > 0)}
              >
                Create Invoice
              </Button>
            </>
          }
        >
          <div className="mb-6 flex flex-wrap items-end justify-end gap-4">
            <Select
              label="Currency"
              fieldClassName="min-w-[150px]"
              value={newInvoice.currency}
              onChange={(e) => setNewInvoice({ ...newInvoice, currency: e.target.value })}
            >
              {currencies.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  {currency.symbol} {currency.code}
                </option>
              ))}
            </Select>
            <Input
              type="date"
              label="Due Date"
              fieldClassName="w-[170px]"
              value={newInvoice.dueDate}
              onChange={(e) => setNewInvoice({ ...newInvoice, dueDate: e.target.value })}
            />
          </div>

          <div className="mb-6 rounded-lg bg-surface-muted p-4">
            <p className="text-xs uppercase tracking-wide text-text-muted">Bill to</p>
            <p className="font-medium text-text">{client?.companyName || client?.name}</p>
            {client?.email && <p className="text-sm text-text-muted">{client.email}</p>}
            {client?.address && (
              <p className="text-sm text-text-muted">
                {client.address}
                {client.city && `, ${client.city}`}
              </p>
            )}
          </div>

          <div className="mb-6 overflow-x-auto">
            <div className={`${INVOICE_ROW} rounded-t bg-brand p-3 text-sm font-bold text-white`}>
              <span>Description</span>
              <span className="text-center">Qty</span>
              <span className="text-right">Unit Price</span>
              <span className="text-right">Amount</span>
              <span />
            </div>

            {newInvoice.items.map((item, index) => (
              <div key={index} className={`${INVOICE_ROW} border-b border-border p-2`}>
                <Input
                  placeholder="Item description"
                  value={item.description}
                  onChange={(e) => updateInvoiceItem(index, 'description', e.target.value)}
                />
                <Input
                  type="number"
                  className="text-center"
                  min={0}
                  step={1}
                  value={item.quantity}
                  onChange={(e) =>
                    updateInvoiceItem(index, 'quantity', parseFloat(e.target.value) || 0)
                  }
                />
                <Input
                  type="number"
                  className="text-right"
                  min={0}
                  step={0.01}
                  value={item.unitPrice}
                  onChange={(e) =>
                    updateInvoiceItem(index, 'unitPrice', parseFloat(e.target.value) || 0)
                  }
                />
                <span className="text-right text-sm font-medium text-text">
                  {formatCurrency(item.quantity * item.unitPrice, newInvoice.currency)}
                </span>
                <IconButton
                  label="Remove line"
                  onClick={() => removeInvoiceItem(index)}
                  disabled={newInvoice.items.length === 1}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>
              </div>
            ))}

            <Button size="sm" className="mt-2" icon={<AddIcon fontSize="small" />} onClick={addInvoiceItem}>
              Add Line Item
            </Button>
          </div>

          <div className="flex justify-end">
            <div className="w-[300px]">
              <div className="flex justify-between border-b border-border py-2">
                <span className="text-text-muted">Subtotal</span>
                <span className="text-text">
                  {formatCurrency(
                    newInvoice.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0),
                    newInvoice.currency,
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between border-b border-border py-2">
                <span className="flex items-center gap-2 text-text-muted">
                  Tax
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.1}
                    value={newInvoice.taxRate}
                    onChange={(e) =>
                      setNewInvoice({ ...newInvoice, taxRate: parseFloat(e.target.value) || 0 })
                    }
                    className="w-14 rounded border border-border bg-surface px-1 text-center text-sm text-text"
                    aria-label="Tax rate percent"
                  />
                  %
                </span>
                <span className="text-text">
                  {formatCurrency(
                    newInvoice.items.reduce(
                      (sum, item) => sum + item.quantity * item.unitPrice,
                      0,
                    ) *
                      (newInvoice.taxRate / 100),
                    newInvoice.currency,
                  )}
                </span>
              </div>
              <div className="mt-2 flex justify-between rounded-lg bg-brand px-4 py-3 text-white">
                <span className="text-lg font-bold">Total Due</span>
                <span className="text-lg font-bold">
                  {formatCurrency(
                    newInvoice.items.reduce(
                      (sum, item) => sum + item.quantity * item.unitPrice,
                      0,
                    ) *
                      (1 + newInvoice.taxRate / 100),
                    newInvoice.currency,
                  )}
                </span>
              </div>
            </div>
          </div>

          <Textarea
            fieldClassName="mt-8"
            label="Notes"
            rows={2}
            placeholder="Add any notes or payment instructions..."
            value={newInvoice.notes}
            onChange={(e) => setNewInvoice({ ...newInvoice, notes: e.target.value })}
          />
        </Modal>

        {/* Edit Billing Settings Dialog */}
        <Modal
          open={editBillingOpen}
          onClose={() => setEditBillingOpen(false)}
          size="md"
          title="Edit Billing Settings"
          footer={
            <>
              <Button onClick={() => setEditBillingOpen(false)}>Cancel</Button>
              <Button variant="primary" onClick={handleSaveBillingSettings}>
                Save Settings
              </Button>
            </>
          }
        >
          <div className="grid gap-4 md:grid-cols-2">
            <Select
              label="Billing Cycle"
              value={editingBillingSettings.billingCycle}
              onChange={(e) =>
                setEditingBillingSettings({
                  ...editingBillingSettings,
                  billingCycle: e.target.value,
                })
              }
            >
              <option value="weekly">Weekly</option>
              <option value="biweekly">Bi-weekly</option>
              <option value="monthly">Monthly</option>
              <option value="quarterly">Quarterly</option>
              <option value="yearly">Yearly</option>
              <option value="custom">Custom</option>
            </Select>

            <Select
              label="Default Currency"
              value={editingBillingSettings.currency}
              onChange={(e) =>
                setEditingBillingSettings({ ...editingBillingSettings, currency: e.target.value })
              }
            >
              {currencies.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  {currency.symbol} {currency.code} - {currency.name}
                </option>
              ))}
            </Select>

            <Input
              label="Rate"
              type="number"
              min={0}
              step={0.01}
              value={editingBillingSettings.rate}
              onChange={(e) =>
                setEditingBillingSettings({
                  ...editingBillingSettings,
                  rate: parseFloat(e.target.value) || 0,
                })
              }
              hint="Standard billing rate for this client"
            />

            <Input
              label="Billing Day"
              type="number"
              min={1}
              max={28}
              value={editingBillingSettings.billingDay}
              onChange={(e) =>
                setEditingBillingSettings({
                  ...editingBillingSettings,
                  billingDay: parseInt(e.target.value) || 1,
                })
              }
              hint="Day of month for billing (1-28)"
            />

            <SettingRow
              className="md:col-span-2"
              title="Auto-generate invoices on billing day"
              control={
                <Switch
                  label="Auto-generate invoices on billing day"
                  checked={editingBillingSettings.autoGenerateInvoice}
                  onChange={(checked) =>
                    setEditingBillingSettings({
                      ...editingBillingSettings,
                      autoGenerateInvoice: checked,
                    })
                  }
                />
              }
            />

            <SettingRow
              className="md:col-span-2"
              title="Send invoice via email automatically"
              control={
                <Switch
                  label="Send invoice via email automatically"
                  checked={editingBillingSettings.sendInvoiceEmail}
                  onChange={(checked) =>
                    setEditingBillingSettings({
                      ...editingBillingSettings,
                      sendInvoiceEmail: checked,
                    })
                  }
                />
              }
            />
          </div>
        </Modal>
      </div>
    </>
  );
}
