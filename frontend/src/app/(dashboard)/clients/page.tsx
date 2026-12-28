'use client';

import React, { useState, useEffect, useRef } from 'react';
import { managesClients } from '@/utils/accountType';
import toast from '@/utils/toast';
import {
  Badge,
  Button,
  Card,
  CardBody,
  Dropdown,
  IconButton,
  Input,
  Loading,
  MenuItem,
  Modal,
  Textarea,
} from '@/components/ui';
import {
  Add as AddIcon,
  Business as BusinessIcon,
  MoreVert as MoreVertIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  AccountCircle as AccountIcon,
  Facebook as FacebookIcon,
  Instagram as InstagramIcon,
  Twitter as TwitterIcon,
  LinkedIn as LinkedInIcon,
  YouTube as YouTubeIcon,
  VideoLibrary as TikTokIcon,
  Dashboard as DashboardIcon,
  Settings as SettingsIcon,
  Share as ShareIcon,
  Person as PersonIcon,
  Link as LinkIcon,
} from '@/components/icons';
import { getPlatformIcon as getPlatformIconComponent } from '@/config/platforms';
import { useRouter } from 'next/navigation';
import { useUser } from '@/hooks/useUser';
import { useClients, useCreateClient, useDeleteClient } from '@/hooks/useQueries';
import { SkeletonClient } from '@/components/skeletons/SkeletonCard';
import { FadeIn } from '@/components/animations/FadeIn';

interface Client {
  id: string;
  name: string;
  companyName?: string;
  slug: string;
  email?: string;
  phone?: string;
  industry?: string;
  website?: string;
  panOrVatNumber?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  isActive: boolean;
  notes?: string;
  socialAccounts?: any[];
  createdAt: string;
  updatedAt: string;
}

export default function ClientsPage() {
  const router = useRouter();
  const { user, loading: userLoading } = useUser();

  // React Query hooks
  const { data: clients = [], isLoading, error, refetch } = useClients();
  const createClientMutation = useCreateClient();
  const deleteClientMutation = useDeleteClient();

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [newClient, setNewClient] = useState({
    name: '',
    companyName: '',
    email: '',
    phone: '',
    industry: '',
    website: '',
    panOrVatNumber: '',
    address: '',
    country: '',
    notes: '',
  });
  const [forceShow, setForceShow] = useState(false);

  // Whether this account manages clients is a property of its account type, not
  // a hardcoded 'agency' string — see @/utils/accountType.
  const isAgency = managesClients(user)

  // Use React Query loading state
  const loading = isLoading

  // Timeout fallback - if loading takes too long, show the page anyway
  useEffect(() => {
    const timeout = setTimeout(() => {
      if (userLoading) {
        console.log('ClientsPage: User loading timeout, forcing page display');
        setForceShow(true);
      }
    }, 3000); // 3 second timeout

    return () => clearTimeout(timeout);
  }, [userLoading]);

  useEffect(() => {
    console.log('ClientsPage: userLoading =', userLoading, 'user =', user, 'isAgency =', isAgency);

    // Only redirect if user data has loaded and they're not an agency
    if (!isAgency && user) {
      console.log('User is not an agency, redirecting to dashboard');
      // router.push('/dashboard');
      return;
    }
  }, [userLoading, isAgency, user]);

  const handleAddClient = async () => {
    try {
      await createClientMutation.mutateAsync(newClient);
      // Cache is automatically updated by React Query
      setAddDialogOpen(false);
      setNewClient({
        name: '',
        companyName: '',
        email: '',
        phone: '',
        industry: '',
        website: '',
        panOrVatNumber: '',
        address: '',
        country: '',
        notes: '',
      });
    } catch (error: any) {
      console.error('Failed to add client:', error);
      toast.error(error.response?.data?.message || 'Failed to add client');
    }
  };

  const handleMenuClose = () => setSelectedClient(null);

  const handleManageClient = (client: Client) => {
    // Navigate to client detail page
    router.push(`/clients/${client.id}`);
  };

  const handleDeleteClient = async () => {
    if (!selectedClient || deleteClientMutation.isLoading) return;

    try {
      await deleteClientMutation.mutateAsync(selectedClient.id);
      // Cache is automatically updated by React Query
      handleMenuClose();
    } catch (error: any) {
      console.error('Failed to delete client:', error);
      toast.error(error.response?.data?.message || 'Failed to delete client');
    }
  };

  const getPlatformIcon = (platform: string) => {
    const Icon = getPlatformIconComponent(platform);
    return Icon ? <Icon fontSize="small" /> : <AccountIcon fontSize="small" />;
  };

  if (userLoading && !forceShow) {
    return (
      <>
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
          <Loading label="Loading user data…" />
        </div>
      </>
    );
  }

  if (!isAgency && user && !forceShow) {
    return null;
  }

  /** One section heading inside the add-client form. */
  const sectionHeading = (icon: React.ReactNode, label: string, tint: string) => (
    <div className="mb-3 flex items-center gap-2">
      <span className={tint}>{icon}</span>
      <p className={`font-bold ${tint}`}>{label}</p>
    </div>
  );

  return (
    <>
      <div className="w-full">
        <div className="mb-8">
          <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Client Management</h1>
          <p className="text-text-muted">
            Manage your agency clients and their social media accounts
          </p>
        </div>

        <div className="mb-8 grid gap-5 sm:grid-cols-2 md:grid-cols-3">
          <div className="rounded-xl border border-border bg-surface p-6 text-center">
            <p className="text-3xl font-bold text-text">
              {Array.isArray(clients) ? clients.length : 0}
            </p>
            <p className="text-sm text-text-muted">Total Clients</p>
          </div>
          <div className="rounded-xl border border-border bg-surface p-6 text-center">
            <p className="text-3xl font-bold text-text">
              {Array.isArray(clients) ? clients.filter((c) => c.isActive === true).length : 0}
            </p>
            <p className="text-sm text-text-muted">Active Clients</p>
          </div>
          <div className="rounded-xl border border-border bg-surface p-6 text-center">
            <p className="text-3xl font-bold text-text">
              {Array.isArray(clients)
                ? clients.reduce((acc, c) => acc + (c.socialAccounts?.length || 0), 0)
                : 0}
            </p>
            <p className="text-sm text-text-muted">Connected Accounts</p>
          </div>
        </div>

        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {loading
            ? Array.from({ length: 6 }).map((_, index) => <SkeletonClient key={index} />)
            : Array.isArray(clients) &&
              clients.map((client, index) => (
                <FadeIn key={client.id} delay={index * 0.05} direction="up">
                  <Card className="flex h-full flex-col">
                    <CardBody className="flex-1">
                      <div className="mb-4 flex justify-between">
                        <span className="grid size-12 place-items-center rounded-full bg-brand text-white">
                          <BusinessIcon />
                        </span>
                        <div className="flex items-start gap-2">
                          <Badge tone={client.isActive ? 'success' : 'neutral'}>
                            {client.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                          <Dropdown
                            trigger={({ toggle }) => (
                              <IconButton
                                label={`Actions for ${client.companyName || client.name}`}
                                onClick={() => {
                                  setSelectedClient(client);
                                  toggle();
                                }}
                              >
                                <MoreVertIcon fontSize="small" />
                              </IconButton>
                            )}
                          >
                            {(close) => (
                              <>
                                <MenuItem
                                  icon={<DashboardIcon fontSize="small" />}
                                  onClick={() => {
                                    close();
                                    handleManageClient(client);
                                  }}
                                >
                                  Manage Client
                                </MenuItem>
                                <MenuItem
                                  icon={<SettingsIcon fontSize="small" />}
                                  onClick={() => {
                                    close();
                                    router.push(`/clients/${client.id}/settings`);
                                  }}
                                >
                                  Settings
                                </MenuItem>
                                <MenuItem
                                  icon={<AccountIcon fontSize="small" />}
                                  onClick={() => {
                                    close();
                                    router.push(`/clients/${client.id}/social-accounts`);
                                  }}
                                >
                                  Social Accounts
                                </MenuItem>
                                <MenuItem
                                  icon={<DeleteIcon fontSize="small" />}
                                  className="text-danger"
                                  onClick={() => {
                                    close();
                                    setSelectedClient(client);
                                    handleDeleteClient();
                                  }}
                                >
                                  Delete Client
                                </MenuItem>
                              </>
                            )}
                          </Dropdown>
                        </div>
                      </div>

                      <h2 className="text-lg font-semibold text-text">{client.companyName}</h2>
                      <p className="text-sm text-text-muted">Contact: {client.name}</p>
                      <p className="text-xs text-text-muted">{client.industry}</p>
                      <p className="text-xs text-text-muted">{client.email}</p>

                      <div className="mt-4">
                        {client.socialAccounts && client.socialAccounts.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {client.socialAccounts.map((account: any, idx: number) => (
                              <Badge key={idx}>
                                {getPlatformIcon(account.platform)}
                                {account.platform}
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-text-muted">No social accounts connected</p>
                        )}
                      </div>

                      {client.panOrVatNumber && (
                        <div className="mt-4 border-t border-border pt-4">
                          <p className="text-xs text-text-muted">
                            VAT: {client.panOrVatNumber}
                          </p>
                        </div>
                      )}

                      <div className="mt-6 flex gap-2">
                        <Button
                          fullWidth
                          size="sm"
                          variant="primary"
                          icon={<DashboardIcon fontSize="small" />}
                          onClick={() => handleManageClient(client)}
                        >
                          Manage
                        </Button>
                        <Button
                          fullWidth
                          size="sm"
                          icon={<SettingsIcon fontSize="small" />}
                          onClick={() => router.push(`/clients/${client.id}/settings`)}
                        >
                          Settings
                        </Button>
                      </div>
                    </CardBody>
                  </Card>
                </FadeIn>
              ))}

          {!loading && (
            <button
              type="button"
              onClick={() => setAddDialogOpen(true)}
              className="flex min-h-[300px] flex-col items-center justify-center rounded-xl border-2 border-dashed border-border p-6 text-center transition-colors hover:border-brand hover:bg-surface-muted"
            >
              <AddIcon className="text-text-muted" style={{ fontSize: 48 }} />
              <span className="mt-4 text-lg font-semibold text-text">Add New Client</span>
              <span className="text-sm text-text-muted">Add a new client to your agency</span>
            </button>
          )}
        </div>

        <Modal
          open={addDialogOpen}
          onClose={() => setAddDialogOpen(false)}
          size="lg"
          title="Add New Client"
          description="Expand your portfolio with a new client"
          footer={
            <>
              <Button onClick={() => setAddDialogOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                icon={<AddIcon fontSize="small" />}
                onClick={handleAddClient}
                disabled={!newClient.name || !newClient.companyName || !newClient.email}
              >
                Add Client
              </Button>
            </>
          }
        >
          <div className="grid gap-6 md:grid-cols-2">
            <div className="flex flex-col gap-6">
              <section>
                {sectionHeading(<BusinessIcon fontSize="small" />, 'Company Information', 'text-brand')}
                <div className="flex flex-col gap-3">
                  <Input
                    label="Company Name"
                    value={newClient.companyName}
                    onChange={(e) => setNewClient({ ...newClient, companyName: e.target.value })}
                    placeholder="e.g., Acme Corporation"
                    required
                  />
                  <Input
                    label="Industry"
                    value={newClient.industry}
                    onChange={(e) => setNewClient({ ...newClient, industry: e.target.value })}
                    placeholder="e.g., Technology, Fashion"
                  />
                  <Input
                    label="Website"
                    value={newClient.website}
                    onChange={(e) => setNewClient({ ...newClient, website: e.target.value })}
                    placeholder="https://www.example.com"
                  />
                </div>
              </section>

              <section>
                {sectionHeading(<PersonIcon fontSize="small" />, 'Contact Information', 'text-success')}
                <div className="flex flex-col gap-3">
                  <Input
                    label="Contact Person Name"
                    value={newClient.name}
                    onChange={(e) => setNewClient({ ...newClient, name: e.target.value })}
                    placeholder="e.g., John Doe"
                    required
                  />
                  <Input
                    label="Contact Email"
                    type="email"
                    value={newClient.email}
                    onChange={(e) => setNewClient({ ...newClient, email: e.target.value })}
                    placeholder="john@example.com"
                    required
                  />
                  <Input
                    label="Contact Phone"
                    value={newClient.phone}
                    onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })}
                    placeholder="+1 (555) 123-4567"
                  />
                </div>
              </section>
            </div>

            <div className="flex flex-col gap-6">
              <section className="rounded-xl border border-border bg-surface-muted p-4">
                {sectionHeading(<SettingsIcon fontSize="small" />, 'Billing Information', 'text-warning')}
                <Input
                  label="PAN or VAT Number"
                  value={newClient.panOrVatNumber}
                  onChange={(e) => setNewClient({ ...newClient, panOrVatNumber: e.target.value })}
                  placeholder="e.g., GB123456789"
                />
              </section>

              <section className="rounded-xl border border-border bg-surface-muted p-4">
                {sectionHeading(<LinkIcon fontSize="small" />, 'Address Information', 'text-accent')}
                <div className="flex flex-col gap-3">
                  <Textarea
                    label="Address"
                    rows={2}
                    value={newClient.address}
                    onChange={(e) => setNewClient({ ...newClient, address: e.target.value })}
                    placeholder="123 Main St, City, State, ZIP"
                  />
                  <Input
                    label="Country"
                    value={newClient.country}
                    onChange={(e) => setNewClient({ ...newClient, country: e.target.value })}
                    placeholder="United States"
                  />
                </div>
              </section>

              <section className="rounded-xl border border-border bg-surface-muted p-4">
                {sectionHeading(<EditIcon fontSize="small" />, 'Notes', 'text-info')}
                <Textarea
                  label="Additional Notes"
                  rows={4}
                  value={newClient.notes}
                  onChange={(e) => setNewClient({ ...newClient, notes: e.target.value })}
                  placeholder="Any additional notes about this client..."
                />
              </section>
            </div>
          </div>
        </Modal>
      </div>
    </>
  );
}
