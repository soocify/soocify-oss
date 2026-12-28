'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import api from '@/services/api';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { Add as AddIcon, ArrowBack as ArrowBackIcon, Delete as DeleteIcon } from '@/components/icons';

interface Template {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  rejectedReason: string | null;
  header: string | null;
  body: string;
  footer: string | null;
}

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  APPROVED: 'success',
  PENDING: 'warning',
  IN_APPEAL: 'warning',
  REJECTED: 'danger',
  DISABLED: 'danger',
  PAUSED: 'neutral',
};

const LANGUAGES = [
  ['en_US', 'English (US)'],
  ['en_GB', 'English (UK)'],
  ['en', 'English'],
  ['ne_NP', 'Nepali'],
  ['hi', 'Hindi'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['ar', 'Arabic'],
  ['pt_BR', 'Portuguese (Brazil)'],
] as const;

const EMPTY = { name: '', language: 'en_US', category: 'UTILITY', header: '', body: '', footer: '' };

const errorText = (err: any, fallback: string) => {
  const message = err?.response?.data?.message;
  return Array.isArray(message) ? message.join(' ') : message || fallback;
};

/**
 * WhatsApp message templates for one connected number.
 *
 * Outside the 24-hour window after a customer writes, WhatsApp only delivers
 * templates Meta has approved, so this is where a business writes them: create
 * one, Meta reviews it (usually minutes), and its status shows here.
 */
export default function WhatsAppTemplatesPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [examples, setExamples] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.getWhatsAppTemplates(id);
      const raw: any = data;
      setTemplates(Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []);
    } catch (err) {
      setError(errorText(err, 'Could not load templates.'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // {{1}}, {{2}} … in the message, each needing a sample value for Meta's reviewers.
  const variables = useMemo(
    () => Array.from(new Set((form.body.match(/\{\{\s*(\d+)\s*\}\}/g) || []).map((v) => v.replace(/\D/g, '')))).sort(
      (a, b) => Number(a) - Number(b),
    ),
    [form.body],
  );

  const set = (key: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async () => {
    setFormError(null);
    if (!/^[a-z0-9_]+$/.test(form.name)) {
      setFormError('Name: lowercase letters, numbers and underscores only, e.g. order_update.');
      return;
    }
    if (!form.body.trim()) {
      setFormError('Write the message.');
      return;
    }
    if (variables.some((_, i) => !(examples[i] || '').trim())) {
      setFormError('Add a sample value for each variable.');
      return;
    }
    setSaving(true);
    try {
      await api.createWhatsAppTemplate(id, {
        name: form.name,
        language: form.language,
        category: form.category,
        body: form.body,
        header: form.header || undefined,
        footer: form.footer || undefined,
        bodyExamples: variables.length ? examples.slice(0, variables.length) : undefined,
      });
      setOpen(false);
      setForm(EMPTY);
      setExamples([]);
      await load();
    } catch (err) {
      setFormError(errorText(err, 'Could not create the template.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (name: string) => {
    setDeleting(name);
    setError(null);
    try {
      await api.deleteWhatsAppTemplate(id, name);
      await load();
    } catch (err) {
      setError(errorText(err, 'Could not delete the template.'));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => router.push(`/social-accounts/${id}`)}
        className="mb-3 inline-flex items-center gap-1 text-sm text-text-muted hover:text-text"
      >
        <ArrowBackIcon fontSize="small" /> Back to account
      </button>
      <PageHeader
        title="WhatsApp templates"
        description="Messages Meta has approved, for starting a conversation or writing after the 24-hour reply window. New templates are reviewed by Meta, usually within minutes."
        action={
          <Button variant="primary" icon={<AddIcon fontSize="small" />} onClick={() => setOpen(true)}>
            New template
          </Button>
        }
      />

      {error && (
        <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <Card>
        {loading ? (
          <div className="flex justify-center py-12">
            <Loading />
          </div>
        ) : templates.length === 0 ? (
          <EmptyState
            title="No templates yet"
            description="Create one to message customers outside the 24-hour window."
          />
        ) : (
          <ul className="divide-y divide-border">
            {templates.map((t) => (
              <li key={t.id} className="flex items-start gap-4 px-4 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium text-text">{t.name}</span>
                    <Badge tone={STATUS_TONE[t.status] ?? 'neutral'}>{t.status.toLowerCase().replace('_', ' ')}</Badge>
                    <Badge tone="neutral">{t.category.toLowerCase()}</Badge>
                    <span className="text-xs text-text-muted">{t.language}</span>
                  </div>
                  <div className="mt-2 max-w-xl rounded-lg bg-surface-muted p-3 text-sm text-text">
                    {t.header && <p className="mb-1 font-semibold">{t.header}</p>}
                    <p className="whitespace-pre-wrap">{t.body}</p>
                    {t.footer && <p className="mt-1 text-xs text-text-muted">{t.footer}</p>}
                  </div>
                  {t.rejectedReason && (
                    <p className="mt-2 text-xs text-danger">Rejected: {t.rejectedReason.toLowerCase().replace(/_/g, ' ')}</p>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<DeleteIcon fontSize="small" />}
                  loading={deleting === t.name}
                  onClick={() => remove(t.name)}
                  aria-label={`Delete ${t.name}`}
                />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={open}
        onClose={() => !saving && setOpen(false)}
        title="New WhatsApp template"
        description="Write {{1}}, {{2}} … where a value changes per customer, such as a name or order number."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submit} loading={saving}>
              Submit for review
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {formError && (
            <Alert tone="danger" onClose={() => setFormError(null)}>
              {formError}
            </Alert>
          )}
          <Input
            label="Name"
            hint="Lowercase letters, numbers and underscores"
            placeholder="order_update"
            value={form.name}
            onChange={(e) => set('name', e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Select label="Category" value={form.category} onChange={(e) => set('category', e.target.value)}>
              <option value="UTILITY">Utility: orders, bookings, account updates</option>
              <option value="MARKETING">Marketing: offers, news, promotions</option>
              <option value="AUTHENTICATION">Authentication: one-time codes</option>
            </Select>
            <Select label="Language" value={form.language} onChange={(e) => set('language', e.target.value)}>
              {LANGUAGES.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <Input label="Header (optional)" maxLength={60} value={form.header} onChange={(e) => set('header', e.target.value)} />
          <Textarea
            label="Message"
            rows={5}
            maxLength={1024}
            placeholder="Hi {{1}}, your order {{2}} has shipped and will arrive tomorrow."
            value={form.body}
            onChange={(e) => set('body', e.target.value)}
          />
          {variables.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {variables.map((v, i) => (
                <Input
                  key={v}
                  label={`Sample for {{${v}}}`}
                  placeholder={i === 0 ? 'Maya' : 'A1042'}
                  value={examples[i] || ''}
                  onChange={(e) =>
                    setExamples((list) => {
                      const next = [...list];
                      next[i] = e.target.value;
                      return next;
                    })
                  }
                />
              ))}
            </div>
          )}
          <Input label="Footer (optional)" maxLength={60} value={form.footer} onChange={(e) => set('footer', e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}
