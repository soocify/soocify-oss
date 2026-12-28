'use client';

import React, { useState, useEffect } from 'react';
import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  Input,
  Loading,
  Modal,
  SettingRow,
  Switch,
  Textarea,
} from '@/components/ui';
import {
  ArrowBack as ArrowBackIcon,
  Save as SaveIcon,
  Delete as DeleteIcon,
  Warning as WarningIcon,
  Business as BusinessIcon,
} from '@/components/icons';
import { useRouter, useParams } from 'next/navigation';
import api from '@/services/api';

interface ClientData {
  id: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  website: string;
  industry: string;
  panOrVatNumber: string;
  address: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
  isActive: boolean;
  notes: string;
}

export default function ClientSettingsPage() {
  const router = useRouter();
  const params = useParams();
  const clientId = params.clientId as string;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [client, setClient] = useState<ClientData | null>(null);
  const [formData, setFormData] = useState<Partial<ClientData>>({});
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    fetchClientDetails();
  }, [clientId]);

  const fetchClientDetails = async () => {
    try {
      const response = await api.getClient(clientId);
      setClient(response.data);
      setFormData(response.data);
      console.log("Client data:", response.data)
    } catch (err) {
      console.error('Failed to fetch client:', err);
      setError('Failed to load client details');
    } finally {
      setLoading(false);
    }
  };

  const handleInputChange = (field: keyof ClientData, value: any) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      // Only send allowed fields to the API (exclude read-only fields)
      const updateData = {
        name: formData.name,
        email: formData.email,
        phone: formData.phone,
        companyName: formData.companyName,
        industry: formData.industry,
        website: formData.website,
        address: formData.address,
        city: formData.city,
        state: formData.state,
        zipCode: formData.zipCode,
        country: formData.country,
        panOrVatNumber: formData.panOrVatNumber,
        isActive: formData.isActive,
        notes: formData.notes,
      };
      await api.updateClient(clientId, updateData);
      setSuccess('Client settings updated successfully');
      fetchClientDetails();
    } catch (err: any) {
      console.error('Failed to update client:', err);
      setError(err.response?.data?.message || 'Failed to update client settings');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    if (deleteConfirmText !== client?.companyName && deleteConfirmText !== client?.name) {
      setError('Please type the client name correctly to confirm deletion');
      return;
    }

    setDeleting(true);
    try {
      await api.deleteClient(clientId);
      router.push('/clients');
    } catch (err: any) {
      console.error('Failed to delete client:', err);
      setError(err.response?.data?.message || 'Failed to delete client');
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <>
        <div className="mx-auto flex w-full max-w-5xl justify-center py-16">
          <Loading />
        </div>
      </>
    );
  }

  if (!client) {
    return (
      <>
        <div className="mx-auto w-full max-w-5xl">
          <Alert tone="danger">Client not found</Alert>
          <Button
            className="mt-4"
            icon={<ArrowBackIcon fontSize="small" />}
            onClick={() => router.push('/clients')}
          >
            Back to Clients
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="mx-auto w-full max-w-5xl">
        <div className="mb-8">
          <Button
            className="mb-4"
            icon={<ArrowBackIcon fontSize="small" />}
            onClick={() => router.push(`/clients/${clientId}`)}
          >
            Back to Client
          </Button>

          <div className="flex items-center gap-4">
            <BusinessIcon className="text-brand" style={{ fontSize: 40 }} />
            <div>
              <h1 className="text-2xl font-bold text-text">Client Settings</h1>
              <p className="text-text-muted">{client.companyName || client.name}</p>
            </div>
          </div>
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

        <div className="flex flex-col gap-5">
          <Card>
            <CardHeader title="General Information" />
            <CardBody className="grid gap-5 md:grid-cols-2">
              <Input
                label="Client Name"
                value={formData.name || ''}
                onChange={(e) => handleInputChange('name', e.target.value)}
              />
              <Input
                label="Company Name"
                value={formData.companyName || ''}
                onChange={(e) => handleInputChange('companyName', e.target.value)}
              />
              <Input
                label="Industry"
                value={formData.industry || ''}
                onChange={(e) => handleInputChange('industry', e.target.value)}
              />
              <Input
                label="Website"
                value={formData.website || ''}
                onChange={(e) => handleInputChange('website', e.target.value)}
              />
              <SettingRow
                className="md:col-span-2"
                title="Client Active"
                description="Turning this off hides the client without deleting anything."
                control={
                  <Switch
                    label="Client Active"
                    checked={formData.isActive ?? true}
                    onChange={(checked) => handleInputChange('isActive', checked)}
                  />
                }
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Contact Information" />
            <CardBody className="grid gap-5 md:grid-cols-2">
              <Input
                label="Email"
                type="email"
                value={formData.email || ''}
                onChange={(e) => handleInputChange('email', e.target.value)}
              />
              <Input
                label="Phone"
                value={formData.phone || ''}
                onChange={(e) => handleInputChange('phone', e.target.value)}
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Address & Billing Information" />
            <CardBody className="grid gap-5 md:grid-cols-4">
              <Input
                fieldClassName="md:col-span-4"
                label="Address"
                value={formData.address || ''}
                onChange={(e) => handleInputChange('address', e.target.value)}
              />
              <Input
                label="City"
                value={formData.city || ''}
                onChange={(e) => handleInputChange('city', e.target.value)}
              />
              <Input
                label="State"
                value={formData.state || ''}
                onChange={(e) => handleInputChange('state', e.target.value)}
              />
              <Input
                label="Zip Code"
                value={formData.zipCode || ''}
                onChange={(e) => handleInputChange('zipCode', e.target.value)}
              />
              <Input
                label="Country"
                value={formData.country || ''}
                onChange={(e) => handleInputChange('country', e.target.value)}
              />
              <Input
                fieldClassName="md:col-span-2"
                label="PAN/VAT Number"
                value={formData.panOrVatNumber || ''}
                onChange={(e) => handleInputChange('panOrVatNumber', e.target.value)}
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Notes" />
            <CardBody>
              <Textarea
                label="Internal Notes"
                rows={4}
                value={formData.notes || ''}
                onChange={(e) => handleInputChange('notes', e.target.value)}
                hint="These notes are only visible to your team"
              />
            </CardBody>
          </Card>

          <div className="flex justify-end">
            <Button
              variant="primary"
              size="lg"
              icon={<SaveIcon fontSize="small" />}
              loading={saving}
              onClick={handleSave}
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>

          <Card className="border-danger">
            <CardHeader
              title={
                <span className="flex items-center gap-2 text-danger">
                  <WarningIcon fontSize="small" />
                  Danger Zone
                </span>
              }
            />
            <CardBody>
              <p className="mb-4 text-sm text-text-muted">
                Deleting this client will permanently remove all associated data including social
                accounts, posts, analytics, and team member assignments. This action cannot be
                undone.
              </p>
              <Button
                variant="danger"
                icon={<DeleteIcon fontSize="small" />}
                onClick={() => setDeleteDialogOpen(true)}
              >
                Delete Client
              </Button>
            </CardBody>
          </Card>
        </div>

        <Modal
          open={deleteDialogOpen}
          onClose={() => {
            if (!deleting) setDeleteDialogOpen(false);
          }}
          size="sm"
          title="Delete Client"
          footer={
            <>
              <Button disabled={deleting} onClick={() => setDeleteDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={handleDelete}
                loading={deleting}
                disabled={
                  deleting ||
                  (deleteConfirmText !== client.companyName && deleteConfirmText !== client.name)
                }
              >
                Delete Client
              </Button>
            </>
          }
        >
          <Alert tone="warning" className="mb-4">
            This action is irreversible. All data associated with this client will be permanently
            deleted.
          </Alert>
          <p className="mb-4 text-sm text-text">
            To confirm, please type{' '}
            <strong>{client.companyName || client.name}</strong> below:
          </p>
          <Input
            value={deleteConfirmText}
            onChange={(e) => setDeleteConfirmText(e.target.value)}
            placeholder="Type client name to confirm"
          />
        </Modal>
      </div>
    </>
  );
}
