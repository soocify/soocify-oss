'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import { Alert, Button, Checkbox, Input, Modal, Select, Textarea } from '@/components/ui';
import { toast } from '@/utils/toast';

interface Option {
  id: string;
  name: string;
  country?: string;
  region?: string;
}

const OBJECTIVES = [
  { value: 'traffic', label: 'Traffic — clicks to your website' },
  { value: 'awareness', label: 'Awareness — reach as many people as possible' },
  { value: 'engagement', label: 'Engagement — reactions, comments, shares' },
];

const CALLS_TO_ACTION = ['LEARN_MORE', 'BOOK_TRAVEL', 'CONTACT_US', 'SHOP_NOW', 'SIGN_UP', 'GET_OFFER', 'ORDER_NOW'];

/** Search Meta's targeting options as the person types. */
function TargetPicker({
  type,
  label,
  selected,
  onChange,
}: {
  type: 'interest' | 'city';
  label: string;
  selected: Option[];
  onChange: (options: Option[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Option[]>([]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      api
        .searchAdTargeting(type, query.trim())
        .then((response) => setResults(response.data as Option[]))
        .catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, type]);

  return (
    <div>
      <Input label={label} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Type to search" />
      {results.length > 0 && (
        <div className="mt-1 max-h-40 overflow-auto rounded-[10px] border border-border bg-surface">
          {results.map((option) => (
            <button
              key={option.id}
              type="button"
              className="block w-full px-3 py-1.5 text-left text-[13px] text-text hover:bg-surface-muted"
              onClick={() => {
                if (!selected.some((item) => item.id === option.id)) onChange([...selected, option]);
                setQuery('');
                setResults([]);
              }}
            >
              {option.name}
              {option.region || option.country ? (
                <span className="ml-1 text-muted">· {[option.region, option.country].filter(Boolean).join(', ')}</span>
              ) : null}
            </button>
          ))}
        </div>
      )}
      {selected.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {selected.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => onChange(selected.filter((item) => item.id !== option.id))}
              className="rounded-full border border-border px-2.5 py-0.5 text-[12px] text-text hover:bg-surface-muted"
              title="Remove"
            >
              {option.name} ×
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Build a Meta campaign — campaign, audience and ad — in one form. It is always
 * built paused; "Launch now" starts it if the workspace's spend limits allow.
 */
export function CreateCampaignModal({
  open,
  onClose,
  adAccountId,
  currency,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  adAccountId: string;
  currency: string;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    name: '',
    objective: 'traffic',
    dailyBudget: '',
    endDate: '',
    countries: 'NP',
    ageMin: '18',
    ageMax: '65',
    gender: 'all',
    message: '',
    headline: '',
    link: '',
    imageUrl: '',
    callToAction: 'LEARN_MORE',
    launch: false,
  });
  const [interests, setInterests] = useState<Option[]>([]);
  const [cities, setCities] = useState<Option[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await api.createAdCampaign({
        adAccountId,
        name: form.name.trim(),
        objective: form.objective,
        dailyBudget: Number(form.dailyBudget),
        endTime: form.endDate ? new Date(`${form.endDate}T23:59:00`).toISOString() : undefined,
        targeting: {
          countries: cities.length ? undefined : form.countries.split(',').map((c) => c.trim()).filter(Boolean),
          cities: cities.map((city) => ({ key: city.id })),
          ageMin: Number(form.ageMin) || 18,
          ageMax: Number(form.ageMax) || 65,
          gender: form.gender,
          interests: interests.map((interest) => ({ id: interest.id, name: interest.name })),
        },
        placements: 'automatic',
        creative: {
          message: form.message,
          headline: form.headline || undefined,
          link: form.link,
          imageUrl: form.imageUrl || undefined,
          callToAction: form.callToAction,
        },
        launch: form.launch,
      });
      const result = response.data as { status: string; launchRefused?: string };
      if (result.launchRefused) {
        toast.error(`Built, but not launched: ${result.launchRefused}`);
      } else {
        toast.success(result.status === 'ACTIVE' ? 'Campaign launched' : 'Campaign built — paused until you launch it');
      }
      onCreated();
      onClose();
    } catch (failure: any) {
      setError(failure?.response?.data?.message || 'Could not build the campaign.');
    } finally {
      setSaving(false);
    }
  };

  const ready = form.name.trim() && Number(form.dailyBudget) > 0 && form.link.trim() && form.message.trim();

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="New Meta campaign"
      description="Runs on Facebook and Instagram. Built paused; nothing spends until it is launched."
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <Checkbox
            checked={form.launch}
            onChange={(checked) => set({ launch: checked })}
            label="Launch now (within your spend limits)"
          />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submit} loading={saving} disabled={!ready}>
              {form.launch ? 'Build and launch' : 'Build campaign'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}

        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Campaign name" required value={form.name} onChange={(e) => set({ name: e.target.value })} />
          <Select label="Goal" value={form.objective} onChange={(e) => set({ objective: e.target.value })}>
            {OBJECTIVES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Input
            label={`Daily budget (${currency})`}
            required
            type="number"
            min={1}
            value={form.dailyBudget}
            onChange={(e) => set({ dailyBudget: e.target.value })}
          />
          <Input
            label="End date"
            type="date"
            value={form.endDate}
            onChange={(e) => set({ endDate: e.target.value })}
            hint="Optional. Without one it runs until paused."
          />
        </div>

        <p className="pt-2 text-[13px] font-semibold text-text">Audience</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <Input
            label="Countries"
            value={form.countries}
            onChange={(e) => set({ countries: e.target.value.toUpperCase() })}
            hint="Codes, comma-separated. Ignored if cities are chosen."
            fieldClassName="sm:col-span-2"
          />
          <Input label="Age from" type="number" min={18} max={65} value={form.ageMin} onChange={(e) => set({ ageMin: e.target.value })} />
          <Input label="Age to" type="number" min={18} max={65} value={form.ageMax} onChange={(e) => set({ ageMax: e.target.value })} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <TargetPicker type="city" label="Cities" selected={cities} onChange={setCities} />
          <TargetPicker type="interest" label="Interests" selected={interests} onChange={setInterests} />
          <Select label="Gender" value={form.gender} onChange={(e) => set({ gender: e.target.value })}>
            <option value="all">Everyone</option>
            <option value="female">Women</option>
            <option value="male">Men</option>
          </Select>
        </div>

        <p className="pt-2 text-[13px] font-semibold text-text">Ad</p>
        <Textarea label="Primary text" required rows={3} value={form.message} onChange={(e) => set({ message: e.target.value })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Headline" value={form.headline} onChange={(e) => set({ headline: e.target.value })} />
          <Input label="Link" required placeholder="https://" value={form.link} onChange={(e) => set({ link: e.target.value })} />
          <Input
            label="Image URL"
            placeholder="https://"
            value={form.imageUrl}
            onChange={(e) => set({ imageUrl: e.target.value })}
            hint="An image from your media library or anywhere public."
          />
          <Select label="Button" value={form.callToAction} onChange={(e) => set({ callToAction: e.target.value })}>
            {CALLS_TO_ACTION.map((value) => (
              <option key={value} value={value}>
                {value.replace(/_/g, ' ').toLowerCase()}
              </option>
            ))}
          </Select>
        </div>
      </div>
    </Modal>
  );
}
