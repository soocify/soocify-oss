'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Save as SaveIcon } from '@/components/icons';
import { Alert, Button, Input, Select } from '@/components/ui';
import api from '@/services/api';

type ProviderId = 'gemini' | 'openai' | 'custom';

interface ProviderConfig {
  label: string;
  description: string;
  keySetting: string;
  /** The flag the settings API returns instead of the secret itself. */
  keySetFlag: string;
  keyPlaceholder: string;
  keyHelp: React.ReactNode;
  textSetting: string;
  imageSetting: string;
  textDefault: string;
  imageDefault: string;
  /** Only a custom provider needs an address. */
  urlSetting?: string;
}

const PROVIDERS: Record<ProviderId, ProviderConfig> = {
  gemini: {
    label: 'Google Gemini',
    description: 'Text and images from Google’s Gemini models.',
    keySetting: 'GEMINI_API_KEY',
    keySetFlag: 'GEMINI_API_KEY_SET',
    keyPlaceholder: 'Paste your Gemini API key',
    keyHelp: (
      <>
        Create one at{' '}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="text-brand underline">
          aistudio.google.com/apikey
        </a>
        .
      </>
    ),
    textSetting: 'GEMINI_TEXT_MODEL',
    imageSetting: 'GEMINI_IMAGE_MODEL',
    textDefault: 'gemini-3.8-flash',
    imageDefault: 'gemini-3.1-flash-image',
  },
  openai: {
    label: 'OpenAI',
    description: 'Text and images from OpenAI’s models.',
    keySetting: 'AI_API_KEY',
    keySetFlag: 'AI_API_KEY_SET',
    keyPlaceholder: 'sk-…',
    keyHelp: (
      <>
        Create one at{' '}
        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="text-brand underline">
          platform.openai.com/api-keys
        </a>
        .
      </>
    ),
    textSetting: 'AI_TEXT_MODEL',
    imageSetting: 'AI_IMAGE_MODEL',
    textDefault: 'gpt-4o-mini',
    imageDefault: 'gpt-image-1',
  },
  custom: {
    label: 'Other (OpenAI-compatible)',
    description: 'Any service speaking the OpenAI chat and images API: Azure OpenAI, OpenRouter or your own gateway.',
    keySetting: 'AI_API_KEY',
    keySetFlag: 'AI_API_KEY_SET',
    keyPlaceholder: 'The key for that service',
    keyHelp: 'Shares its key and models with the OpenAI option.',
    textSetting: 'AI_TEXT_MODEL',
    imageSetting: 'AI_IMAGE_MODEL',
    textDefault: 'gpt-4o-mini',
    imageDefault: 'gpt-image-1',
    urlSetting: 'AI_API_URL',
  },
};

/** The backend's rule for an install that has never chosen: a Google URL means Gemini. */
function inferProvider(d: Record<string, any>): ProviderId {
  if (d.AI_PROVIDER === 'gemini' || d.AI_PROVIDER === 'openai' || d.AI_PROVIDER === 'custom') return d.AI_PROVIDER;
  const rawUrl = String(d.AI_API_URL ?? '').trim();
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname === 'generativelanguage.googleapis.com') return 'gemini';
      if (parsed.origin !== 'https://api.openai.com') return 'custom';
    } catch {
      return 'custom';
    }
  }
  return d.AI_API_KEY_SET ? 'openai' : 'gemini';
}

/**
 * Choose the AI provider, then enter that provider's key and models.
 *
 * One choice drives AI Studio, the assistant, brand learning and the blog writer.
 * Each provider keeps its own key, so switching back and forth loses nothing, and
 * keys are write-only: the form shows whether one is saved, never the key.
 */
export default function AiProviderSettings({ className }: { className?: string }) {
  const [loaded, setLoaded] = useState(false);
  const [provider, setProvider] = useState<ProviderId>('gemini');
  const [savedProvider, setSavedProvider] = useState<ProviderId>('gemini');
  const [values, setValues] = useState<Record<string, string>>({});
  const [savedValues, setSavedValues] = useState<Record<string, string>>({});
  const [keysSet, setKeysSet] = useState<Record<string, boolean>>({});
  const [newKey, setNewKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    api
      .getPlatformSettingsMap()
      .then((res) => {
        const d = res.data || {};
        const v: Record<string, string> = {};
        for (const key of ['AI_API_URL', 'AI_TEXT_MODEL', 'AI_IMAGE_MODEL', 'GEMINI_TEXT_MODEL', 'GEMINI_IMAGE_MODEL']) {
          v[key] = d[key] ?? '';
        }
        const p = inferProvider(d);
        setProvider(p);
        setSavedProvider(p);
        setValues(v);
        setSavedValues(v);
        setKeysSet({ AI_API_KEY_SET: !!d.AI_API_KEY_SET, GEMINI_API_KEY_SET: !!d.GEMINI_API_KEY_SET });
      })
      .catch(() => setMessage({ tone: 'danger', text: 'Could not load the AI settings.' }))
      .finally(() => setLoaded(true));
  }, []);

  const config = PROVIDERS[provider];
  const keySaved = keysSet[config.keySetFlag];
  const set = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));

  const fieldsFor = (p: ProviderConfig) => [p.textSetting, p.imageSetting, ...(p.urlSetting ? [p.urlSetting] : [])];
  const dirty = useMemo(
    () =>
      provider !== savedProvider ||
      Boolean(newKey.trim()) ||
      fieldsFor(config).some((k) => (values[k] ?? '') !== (savedValues[k] ?? '')),
    [provider, savedProvider, newKey, values, savedValues, config],
  );

  const choose = (next: ProviderId) => {
    setProvider(next);
    setNewKey('');
    setMessage(null);
  };

  const save = async (): Promise<boolean> => {
    if (config.urlSetting && !(values[config.urlSetting] ?? '').trim()) {
      setMessage({ tone: 'danger', text: 'Enter the API base URL for this service.' });
      return false;
    }
    if (!keySaved && !newKey.trim()) {
      setMessage({ tone: 'danger', text: `Paste your ${config.label} API key first.` });
      return false;
    }
    setSaving(true);
    setMessage(null);
    try {
      const entries: [string, string][] = [
        ['AI_PROVIDER', provider],
        ...fieldsFor(config).map((k): [string, string] => [k, (values[k] ?? '').trim()]),
      ];
      // The key only when a new one was typed, so saving never wipes the stored one.
      if (newKey.trim()) entries.push([config.keySetting, newKey.trim()]);
      for (const [key, value] of entries) {
        await api.updatePlatformSetting(key, value);
      }
      if (newKey.trim()) setKeysSet((prev) => ({ ...prev, [config.keySetFlag]: true }));
      setNewKey('');
      setSavedProvider(provider);
      setSavedValues(values);
      setMessage({ tone: 'success', text: `Saved. ${config.label} is now the AI provider.` });
      return true;
    } catch (err: any) {
      setMessage({ tone: 'danger', text: apiErrorMessage(err, 'Could not save the AI settings.') });
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Saves unsaved changes first, so what is tested is what is in use. */
  const test = async () => {
    if (dirty && !(await save())) return;
    setTesting(true);
    setMessage(null);
    try {
      const res = await api.testAiConnection();
      const { model } = res.data || {};
      setMessage({ tone: 'success', text: `Connected to ${config.label}${model ? ` (${model})` : ''}. The key works.` });
    } catch (err: any) {
      setMessage({ tone: 'danger', text: apiErrorMessage(err, `Could not reach ${config.label}.`) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className={className}>
      <h2 className="text-lg font-bold text-text">AI provider</h2>
      <p className="mb-4 text-sm text-text-muted">
        Choose which AI Soocify uses, then enter that provider’s key. It powers AI Studio, the AI
        assistant, brand learning and the blog writer.
      </p>
      <hr className="mb-6 border-border" />

      {message && (
        <Alert tone={message.tone} onClose={() => setMessage(null)} className="mb-4">
          {message.text}
        </Alert>
      )}

      {!loaded ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <Select
            fieldClassName="mb-1 max-w-md"
            label="Which AI are you using?"
            value={provider}
            onChange={(e) => choose(e.target.value as ProviderId)}
          >
            {(Object.keys(PROVIDERS) as ProviderId[]).map((id) => (
              <option key={id} value={id}>
                {PROVIDERS[id].label}
                {id === savedProvider ? ' (in use)' : ''}
              </option>
            ))}
          </Select>
          <p className="mb-5 text-xs text-muted">{config.description}</p>

          <div className="grid gap-4 md:grid-cols-2">
            {config.urlSetting && (
              <Input
                fieldClassName="md:col-span-2"
                label="API base URL"
                required
                placeholder="https://your-gateway.example.com/v1"
                value={values[config.urlSetting] ?? ''}
                onChange={(e) => set(config.urlSetting!, e.target.value)}
                hint="The address ending in /v1 that accepts OpenAI-style requests."
              />
            )}

            <Input
              key={provider /* never carry a typed key across providers */}
              fieldClassName="md:col-span-2"
              label={`${config.label} API key`}
              type="password"
              autoComplete="new-password"
              placeholder={keySaved ? '•••••••• (saved)' : config.keyPlaceholder}
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              hint={
                <>
                  {keySaved ? 'A key is saved. Paste a new one only to replace it. ' : 'No key saved yet. '}
                  {config.keyHelp}
                </>
              }
            />

            <Input
              label="Text model"
              placeholder={config.textDefault}
              value={values[config.textSetting] ?? ''}
              onChange={(e) => set(config.textSetting, e.target.value)}
              hint={`Writing, captions and replies. Blank uses ${config.textDefault}.`}
            />
            <Input
              label="Image model"
              placeholder={config.imageDefault}
              value={values[config.imageSetting] ?? ''}
              onChange={(e) => set(config.imageSetting, e.target.value)}
              hint={`Images and blog covers. Blank uses ${config.imageDefault}.`}
            />
          </div>

          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant="primary" icon={<SaveIcon fontSize="small" />} onClick={save} loading={saving} disabled={saving || testing || !dirty}>
              Save AI settings
            </Button>
            <Button variant="secondary" onClick={test} loading={testing} disabled={saving || testing}>
              {dirty ? 'Save and test connection' : 'Test connection'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function apiErrorMessage(err: any, fallback: string): string {
  const message = err?.data?.message ?? err?.response?.data?.message;
  if (Array.isArray(message)) return message.join(' ');
  return typeof message === 'string' && message ? message : fallback;
}
