'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Loading,
  Modal,
  SegmentedControl,
  SettingRow,
  Switch,
  Textarea,
} from '@/components/ui';

export interface AiReplySettings {
  enabled: boolean;
  mode: 'suggest' | 'auto';
  channels: Array<'comment' | 'dm' | 'review'>;
  instructions: string;
  /** 0 = no daily limit. */
  maxPerThreadPerDay: number;
  knowledgeSources: KnowledgeSource[];
}

/** Live data the AI looks up before answering: a booking system, catalogue or website API. */
export interface KnowledgeSource {
  id?: string;
  name: string;
  url: string;
  headerName: string | null;
  /** Masked (••••) once saved; type a new value to replace it. */
  headerValue: string | null;
  enabled: boolean;
}

const EMPTY_SOURCE: KnowledgeSource = { name: '', url: '', headerName: null, headerValue: null, enabled: true };

/**
 * Starting points for common businesses. Each fills the form; the owner swaps in
 * their own address and key. Placeholders are filled from the customer's message.
 */
const SOURCE_TEMPLATES: Array<{ label: string; hint: string; source: KnowledgeSource }> = [
  {
    label: 'Hotel rooms',
    hint: 'Your booking system’s availability API. Replace the address with yours.',
    source: {
      name: 'Room availability',
      url: 'https://api.your-booking-system.com/availability?checkin={date}&checkout={date_to}&adults={guests}',
      headerName: 'Authorization',
      headerValue: 'Bearer ',
      enabled: true,
    },
  },
  {
    label: 'Nimto venues',
    hint: 'Venues on thenimto.com. Paste your Nimto API key.',
    source: {
      name: 'Nimto venues',
      url: 'https://prod.thenimto.com/properties?search={query}&limit=10',
      headerName: 'x-api-key',
      headerValue: '',
      enabled: true,
    },
  },
  {
    label: 'Shopify products',
    hint: 'Your store’s product search. Replace your-shop.com with your domain.',
    source: {
      name: 'Products',
      url: 'https://your-shop.com/search/suggest.json?q={query}&resources[type]=product',
      headerName: null,
      headerValue: null,
      enabled: true,
    },
  },
  {
    label: 'Google Sheet',
    hint: 'Share the sheet as “anyone with the link can view”, then paste its ID.',
    source: {
      name: 'Price list',
      url: 'https://opensheet.elk.sh/YOUR_SHEET_ID/Sheet1',
      headerName: null,
      headerValue: null,
      enabled: true,
    },
  },
  {
    label: 'Appointments',
    hint: 'Free slots from your scheduling tool (salon, clinic, gym, restaurant).',
    source: {
      name: 'Free slots',
      url: 'https://api.your-scheduler.com/free-slots?date={date}&service={query}&people={guests}',
      headerName: 'x-api-key',
      headerValue: '',
      enabled: true,
    },
  },
  {
    label: 'Custom',
    hint: 'Any https address that returns JSON.',
    source: EMPTY_SOURCE,
  },
];

const CHANNELS: Array<{ value: AiReplySettings['channels'][number]; label: string }> = [
  { value: 'comment', label: 'Comments on your posts' },
  { value: 'dm', label: 'Direct messages' },
  { value: 'review', label: 'Reviews' },
];

/** One line for the inbox header: what the AI is doing right now. */
export function aiRepliesSummary(settings: AiReplySettings | null): string {
  if (!settings) return 'AI replies';
  if (!settings.enabled) return 'AI replies: off';
  return settings.mode === 'auto' ? 'AI replies: automatic' : 'AI replies: suggest';
}

/**
 * Where an organization decides how the AI answers comments and messages.
 *
 * "Suggest" is the default when it is switched on: a draft waits on each new
 * message for someone to send, edit or dismiss. "Automatic" sends it straight
 * away, except for anything the AI flags as needing a person.
 */
export function AiRepliesSettings({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: AiReplySettings) => void;
}) {
  const [settings, setSettings] = useState<AiReplySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<number | null>(null);
  const [testResult, setTestResult] = useState<Record<number, { ok: boolean; text: string }>>({});

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .getInboxAutoReply()
      .then(({ data }) => setSettings({ ...data, knowledgeSources: data?.knowledgeSources ?? [] }))
      .catch((err: any) => setError(err.response?.data?.message || 'Could not load AI reply settings'));
  }, [open]);

  const patch = (next: Partial<AiReplySettings>) =>
    setSettings((current) => (current ? { ...current, ...next } : current));

  const toggleChannel = (channel: AiReplySettings['channels'][number], on: boolean) =>
    setSettings((current) =>
      current
        ? {
            ...current,
            channels: on
              ? Array.from(new Set([...current.channels, channel]))
              : current.channels.filter((c) => c !== channel),
          }
        : current,
    );

  const setSource = (index: number, next: Partial<KnowledgeSource>) =>
    setSettings((current) =>
      current
        ? {
            ...current,
            knowledgeSources: current.knowledgeSources.map((s, i) => (i === index ? { ...s, ...next } : s)),
          }
        : current,
    );

  const testSource = async (index: number) => {
    const source = settings?.knowledgeSources[index];
    if (!source) return;
    setTesting(index);
    try {
      const { data } = await api.testInboxKnowledgeSource({ ...source, query: 'Pokhara' });
      const result = (data as any)?.data ?? data;
      setTestResult((r) => ({
        ...r,
        [index]: result?.ok
          ? { ok: true, text: result.preview }
          : { ok: false, text: result?.error || 'It returned nothing.' },
      }));
    } catch (err: any) {
      setTestResult((r) => ({ ...r, [index]: { ok: false, text: err.response?.data?.message || 'Test failed' } }));
    } finally {
      setTesting(null);
    }
  };

  const save = async () => {
    if (!settings) return;
    try {
      setSaving(true);
      setError(null);
      const { data } = await api.updateInboxAutoReply(settings);
      onSaved?.(data);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save AI reply settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="AI replies"
      description="Let AI answer comments and messages in your brand's voice. Each reply uses 1 AI credit."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} loading={saving} disabled={!settings}>
            Save
          </Button>
        </>
      }
    >
      {error && (
        <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!settings ? (
        !error && <Loading />
      ) : (
        <div className="space-y-5">
          <SettingRow
            title="Reply with AI"
            description="Writes a reply to each new comment or message."
            control={
              <Switch
                checked={settings.enabled}
                onChange={(enabled) => patch({ enabled })}
                label="Reply with AI"
              />
            }
          />

          <div className={settings.enabled ? '' : 'pointer-events-none opacity-50'}>
            <p className="mb-2 text-sm font-semibold text-text">When a reply is ready</p>
            <SegmentedControl
              value={settings.mode}
              onChange={(mode) => patch({ mode })}
              options={[
                { value: 'suggest', label: 'Suggest it for approval' },
                { value: 'auto', label: 'Send it automatically' },
              ]}
            />
            <p className="mt-2 text-xs text-text-muted">
              {settings.mode === 'auto'
                ? 'Replies go out straight away. Complaints, refunds and anything sensitive are left as a draft for a person instead.'
                : 'A draft waits on the conversation. Send it, edit it or dismiss it.'}
            </p>

            <p className="mb-2 mt-5 text-sm font-semibold text-text">Answer</p>
            <div className="space-y-2">
              {CHANNELS.map((channel) => (
                <Checkbox
                  key={channel.value}
                  checked={settings.channels.includes(channel.value)}
                  onChange={(on) => toggleChannel(channel.value, on)}
                  label={channel.label}
                />
              ))}
            </div>

            <div className="mt-5">
              <Textarea
                label="What the AI should know"
                rows={5}
                maxLength={3000}
                value={settings.instructions}
                onChange={(e) => patch({ instructions: e.target.value })}
                placeholder={
                  'Opening hours, delivery times, links, prices, what to never promise…\n' +
                  'e.g. "We ship across the UAE in 2–3 days. Sizes run small. Point order questions to support@yourbrand.com."'
                }
              />
              <p className="mt-1 text-xs text-text-muted">
                The AI only states facts from here and your brand voice in AI Studio. It never makes up prices or policies.
              </p>
            </div>

            {settings.mode === 'auto' && (
              <div className="mt-5">
                <div className="flex flex-wrap items-end gap-4">
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    label="Automatic replies per conversation per day"
                    fieldClassName="w-[280px]"
                    disabled={settings.maxPerThreadPerDay === 0}
                    value={settings.maxPerThreadPerDay === 0 ? '' : String(settings.maxPerThreadPerDay)}
                    placeholder="No limit"
                    onChange={(e) => patch({ maxPerThreadPerDay: Math.max(1, Number(e.target.value) || 1) })}
                  />
                  <Checkbox
                    checked={settings.maxPerThreadPerDay === 0}
                    onChange={(on) => patch({ maxPerThreadPerDay: on ? 0 : 3 })}
                    label="No limit"
                  />
                </div>
                <p className="mt-1 text-xs text-text-muted">
                  {settings.maxPerThreadPerDay === 0
                    ? 'The AI keeps answering every message. Stop it for one conversation from that conversation, with "Stop AI".'
                    : 'After this many, new replies wait as drafts so a person can take over.'}
                </p>
              </div>
            )}

            <div className="mt-6">
              <p className="text-sm font-semibold text-text">Live data</p>
              <p className="mt-1 text-xs text-text-muted">
                Let the AI look things up before answering: room or venue availability, products, prices. Each source is
                an https address that returns JSON. The AI fills these from the message:{' '}
                <code className="rounded bg-surface-muted px-1">{'{query}'}</code> (what they ask for, e.g. &quot;Pokhara&quot;),{' '}
                <code className="rounded bg-surface-muted px-1">{'{place}'}</code>,{' '}
                <code className="rounded bg-surface-muted px-1">{'{date}'}</code> and{' '}
                <code className="rounded bg-surface-muted px-1">{'{date_to}'}</code> (YYYY-MM-DD, e.g. check-in and check-out),{' '}
                <code className="rounded bg-surface-muted px-1">{'{guests}'}</code>.
              </p>
              <div className="mt-3 space-y-3">
                {settings.knowledgeSources.map((source, index) => (
                  <div key={source.id ?? `new-${index}`} className="rounded-lg border border-border p-3">
                    <div className="flex items-center justify-between gap-3">
                      <Input
                        label="Name"
                        placeholder="Nimto venues"
                        fieldClassName="flex-1"
                        value={source.name}
                        onChange={(e) => setSource(index, { name: e.target.value })}
                      />
                      <div className="flex items-center gap-2 pt-6">
                        <Switch
                          checked={source.enabled}
                          onChange={(enabled) => setSource(index, { enabled })}
                          label="Use this source"
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            patch({ knowledgeSources: settings.knowledgeSources.filter((_, i) => i !== index) })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                    <Input
                      className="mt-3"
                      label="Address"
                      placeholder="https://api.yourhotel.com/availability?city={query}"
                      value={source.url}
                      onChange={(e) => setSource(index, { url: e.target.value })}
                    />
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <Input
                        label="Header name (optional)"
                        placeholder="x-api-key"
                        value={source.headerName ?? ''}
                        onChange={(e) => setSource(index, { headerName: e.target.value || null })}
                      />
                      <Input
                        label="Header value / API key"
                        type="password"
                        autoComplete="off"
                        placeholder={source.headerValue ? 'Saved; type to replace' : 'Your API key'}
                        value={source.headerValue === '••••••••' ? '' : source.headerValue ?? ''}
                        onChange={(e) => setSource(index, { headerValue: e.target.value || (source.id ? '••••••••' : null) })}
                      />
                    </div>
                    <div className="mt-3 flex items-center gap-3">
                      <Button size="sm" onClick={() => testSource(index)} loading={testing === index} disabled={!source.url}>
                        Test with &quot;Pokhara&quot;
                      </Button>
                      {testResult[index] && (
                        <span className={`text-xs ${testResult[index].ok ? 'text-success' : 'text-danger'}`}>
                          {testResult[index].ok ? 'Works. The AI will see:' : testResult[index].text}
                        </span>
                      )}
                    </div>
                    {testResult[index]?.ok && (
                      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-2 text-[11px] text-text-muted">
                        {testResult[index].text}
                      </pre>
                    )}
                  </div>
                ))}
                {settings.knowledgeSources.length < 5 && (
                  <div>
                    <p className="mb-2 text-xs font-medium text-text-muted">Add a data source</p>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {SOURCE_TEMPLATES.map((template) => (
                        <button
                          key={template.label}
                          type="button"
                          title={template.hint}
                          onClick={() =>
                            patch({ knowledgeSources: [...settings.knowledgeSources, { ...template.source }] })
                          }
                          className="rounded-lg border border-border px-3 py-2 text-left transition-colors hover:border-brand hover:bg-surface-muted"
                        >
                          <span className="block text-sm font-medium text-text">{template.label}</span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-text-muted">{template.hint}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
