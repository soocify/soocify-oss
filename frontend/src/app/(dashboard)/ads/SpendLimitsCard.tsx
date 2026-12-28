'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import { Alert, Button, Card, CardBody, CardHeader, Input, Switch } from '@/components/ui';
import { toast } from '@/utils/toast';

interface AdSettings {
  currency: string | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  maxCampaignDailyBudget: number | null;
  aiMayLaunch: boolean;
}

const toField = (value: number | null) => (value === null || value === undefined ? '' : String(value));
const fromField = (value: string) => (value.trim() === '' ? null : Number(value));

/**
 * The workspace's ad spend limits. Every launch, resume and budget increase made
 * through Soocify — by a person, the API or an AI assistant — is checked against
 * these first.
 */
export function SpendLimitsCard({ defaultCurrency }: { defaultCurrency?: string }) {
  const [settings, setSettings] = useState<AdSettings | null>(null);
  const [form, setForm] = useState({ currency: '', daily: '', monthly: '', perCampaign: '', aiMayLaunch: true });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAdSettings()
      .then((response) => {
        const data = response.data as AdSettings;
        setSettings(data);
        setForm({
          currency: data.currency || defaultCurrency || '',
          daily: toField(data.dailyLimit),
          monthly: toField(data.monthlyLimit),
          perCampaign: toField(data.maxCampaignDailyBudget),
          aiMayLaunch: data.aiMayLaunch,
        });
      })
      .catch(() => setError('Could not load the spend limits.'));
  }, [defaultCurrency]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await api.updateAdSettings({
        currency: form.currency || null,
        dailyLimit: fromField(form.daily),
        monthlyLimit: fromField(form.monthly),
        maxCampaignDailyBudget: fromField(form.perCampaign),
        aiMayLaunch: form.aiMayLaunch,
      });
      setSettings(response.data as AdSettings);
      toast.success('Spend limits saved');
    } catch (failure: any) {
      setError(failure?.response?.data?.message || 'Could not save the limits.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mb-6">
      <CardHeader
        title="Spend limits"
        description="Checked before anything starts or raises spending — by you, your team, the API or an AI assistant. Leave a box empty for no limit."
      />
      <CardBody className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {settings && form.aiMayLaunch && settings.dailyLimit === null && (
          <Alert tone="info">
            AI assistants can build campaigns, but can&apos;t launch them until a daily limit is set.
          </Alert>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Input
            label="Currency"
            value={form.currency}
            maxLength={3}
            placeholder="USD"
            onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })}
            hint="Must match your ad account's currency."
          />
          <Input
            label="Daily limit"
            type="number"
            min={0}
            value={form.daily}
            onChange={(event) => setForm({ ...form, daily: event.target.value })}
            hint="All running campaigns together, per day."
          />
          <Input
            label="Monthly limit"
            type="number"
            min={0}
            value={form.monthly}
            onChange={(event) => setForm({ ...form, monthly: event.target.value })}
            hint="Including what's already spent this month."
          />
          <Input
            label="Max per campaign"
            type="number"
            min={0}
            value={form.perCampaign}
            onChange={(event) => setForm({ ...form, perCampaign: event.target.value })}
            hint="Largest daily budget for one campaign."
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-3 text-[13px] text-text">
            <Switch
              checked={form.aiMayLaunch}
              onChange={(value) => setForm({ ...form, aiMayLaunch: value })}
              label="AI assistants may launch ads"
            />
            AI assistants (Claude, ChatGPT…) may launch ads and raise budgets within these limits
          </label>
          <Button variant="primary" onClick={save} loading={saving}>
            Save limits
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
