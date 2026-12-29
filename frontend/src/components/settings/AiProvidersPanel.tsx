'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Input,
  Loading,
  Select,
} from '@/components/ui';
import api from '@/services/api';

type ProviderKey = 'openai' | 'gemini' | 'anthropic';
type ProviderSource = 'workspace' | 'env' | 'none';
type DefaultProvider = 'auto' | ProviderKey;

interface ProviderStatus {
  source: ProviderSource;
  maskedKey: string | null;
  model: string;
  baseUrl?: string;
}

interface ProvidersResponse {
  defaultProvider?: string;
  openai?: Partial<ProviderStatus>;
  gemini?: Partial<ProviderStatus>;
  anthropic?: Partial<ProviderStatus>;
  providers?: {
    openai?: Partial<ProviderStatus>;
    gemini?: Partial<ProviderStatus>;
    anthropic?: Partial<ProviderStatus>;
  };
}

interface ProviderFormState {
  apiKey: string;
  model: string;
  baseUrl: string;
}

interface ProviderMeta {
  key: ProviderKey;
  name: string;
  scope: string;
  modelPlaceholder: string;
  supportsBaseUrl: boolean;
  baseUrlPlaceholder?: string;
  baseUrlHint?: string;
}

const PROVIDERS: ProviderMeta[] = [
  {
    key: 'openai',
    name: 'OpenAI',
    scope: 'AI Studio & AI Chat',
    modelPlaceholder: 'gpt-4o-mini',
    supportsBaseUrl: true,
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    baseUrlHint: 'Optional — use for OpenAI-compatible endpoints like Ollama, OpenRouter, or Groq.',
  },
  {
    key: 'gemini',
    name: 'Google Gemini',
    scope: 'AI Studio & AI Chat',
    modelPlaceholder: 'gemini-2.0-flash',
    supportsBaseUrl: false,
  },
  {
    key: 'anthropic',
    name: 'Anthropic Claude',
    scope: 'AI Chat',
    modelPlaceholder: 'claude-3-5-sonnet-latest',
    supportsBaseUrl: true,
    baseUrlPlaceholder: 'https://api.anthropic.com',
    baseUrlHint: 'Optional — use for an Anthropic-compatible proxy or custom endpoint.',
  },
];

const DEFAULT_STATUS: Record<ProviderKey, ProviderStatus> = {
  openai: { source: 'none', maskedKey: null, model: '', baseUrl: '' },
  gemini: { source: 'none', maskedKey: null, model: '' },
  anthropic: { source: 'none', maskedKey: null, model: '', baseUrl: '' },
};

const EMPTY_FORM: Record<ProviderKey, ProviderFormState> = {
  openai: { apiKey: '', model: '', baseUrl: '' },
  gemini: { apiKey: '', model: '', baseUrl: '' },
  anthropic: { apiKey: '', model: '', baseUrl: '' },
};

function normalizeSource(value: unknown): ProviderSource {
  if (value === 'workspace' || value === 'env' || value === 'none') {
    return value;
  }
  return 'none';
}

function normalizeDefaultProvider(value: unknown): DefaultProvider {
  if (value === 'openai' || value === 'gemini' || value === 'anthropic' || value === 'auto') {
    return value;
  }
  return 'auto';
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const record = err as { response?: { data?: { message?: unknown } }; message?: unknown };
    if (typeof record.response?.data?.message === 'string' && record.response.data.message) {
      return record.response.data.message;
    }
    if (typeof record.message === 'string' && record.message) {
      return record.message;
    }
  }
  return fallback;
}

export default function AiProvidersPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removingProvider, setRemovingProvider] = useState<ProviderKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [defaultProvider, setDefaultProvider] = useState<DefaultProvider>('auto');
  const [status, setStatus] = useState<Record<ProviderKey, ProviderStatus>>(DEFAULT_STATUS);
  const [form, setForm] = useState<Record<ProviderKey, ProviderFormState>>(EMPTY_FORM);
  const [showKey, setShowKey] = useState<Record<ProviderKey, boolean>>({
    openai: false,
    gemini: false,
    anthropic: false,
  });

  const applyResponse = useCallback((raw: ProvidersResponse | undefined) => {
    if (!raw || typeof raw !== 'object') return;

    const openaiRaw = raw.openai ?? raw.providers?.openai;
    const geminiRaw = raw.gemini ?? raw.providers?.gemini;
    const anthropicRaw = raw.anthropic ?? raw.providers?.anthropic;

    const nextStatus: Record<ProviderKey, ProviderStatus> = {
      openai: {
        source: normalizeSource(openaiRaw?.source),
        maskedKey: typeof openaiRaw?.maskedKey === 'string' ? openaiRaw.maskedKey : null,
        model: typeof openaiRaw?.model === 'string' ? openaiRaw.model : '',
        baseUrl: typeof openaiRaw?.baseUrl === 'string' ? openaiRaw.baseUrl : '',
      },
      gemini: {
        source: normalizeSource(geminiRaw?.source),
        maskedKey: typeof geminiRaw?.maskedKey === 'string' ? geminiRaw.maskedKey : null,
        model: typeof geminiRaw?.model === 'string' ? geminiRaw.model : '',
      },
      anthropic: {
        source: normalizeSource(anthropicRaw?.source),
        maskedKey: typeof anthropicRaw?.maskedKey === 'string' ? anthropicRaw.maskedKey : null,
        model: typeof anthropicRaw?.model === 'string' ? anthropicRaw.model : '',
        baseUrl: typeof anthropicRaw?.baseUrl === 'string' ? anthropicRaw.baseUrl : '',
      },
    };

    setDefaultProvider(normalizeDefaultProvider(raw.defaultProvider));
    setStatus(nextStatus);
    setForm({
      openai: {
        apiKey: '',
        model: nextStatus.openai.model,
        baseUrl: nextStatus.openai.baseUrl ?? '',
      },
      gemini: {
        apiKey: '',
        model: nextStatus.gemini.model,
        baseUrl: '',
      },
      anthropic: {
        apiKey: '',
        model: nextStatus.anthropic.model,
        baseUrl: nextStatus.anthropic.baseUrl ?? '',
      },
    });
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      setError(null);
      const response = await api.getAiProviders();
      applyResponse(response.data as ProvidersResponse);
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Failed to load AI provider settings.'));
    } finally {
      setLoading(false);
    }
  }, [applyResponse]);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const updateField = (
    provider: ProviderKey,
    field: keyof ProviderFormState,
    value: string,
  ) => {
    setForm((prev) => ({
      ...prev,
      [provider]: {
        ...prev[provider],
        [field]: value,
      },
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const openaiKey = form.openai.apiKey.trim();
      const geminiKey = form.gemini.apiKey.trim();
      const anthropicKey = form.anthropic.apiKey.trim();

      const payload: Parameters<typeof api.updateAiProviders>[0] = {
        defaultProvider,
        openai: {
          ...(openaiKey ? { apiKey: openaiKey } : {}),
          model: form.openai.model.trim(),
          baseUrl: form.openai.baseUrl.trim(),
        },
        gemini: {
          ...(geminiKey ? { apiKey: geminiKey } : {}),
          model: form.gemini.model.trim(),
        },
        anthropic: {
          ...(anthropicKey ? { apiKey: anthropicKey } : {}),
          model: form.anthropic.model.trim(),
          baseUrl: form.anthropic.baseUrl.trim(),
        },
      };

      const response = await api.updateAiProviders(payload);
      const responseData = response.data as ProvidersResponse | undefined;
      if (
        responseData &&
        (responseData.openai ||
          responseData.gemini ||
          responseData.anthropic ||
          responseData.providers)
      ) {
        applyResponse(responseData);
      } else {
        await loadProviders();
      }
      setSuccess('AI provider settings saved.');
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Failed to save AI provider settings.'));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveSavedKey = async (provider: ProviderKey, label: string) => {
    setRemovingProvider(provider);
    setError(null);
    setSuccess(null);

    try {
      const payload: Parameters<typeof api.updateAiProviders>[0] =
        provider === 'openai'
          ? { openai: { clearApiKey: true } }
          : provider === 'gemini'
            ? { gemini: { clearApiKey: true } }
            : { anthropic: { clearApiKey: true } };

      const response = await api.updateAiProviders(payload);
      const responseData = response.data as ProvidersResponse | undefined;
      if (
        responseData &&
        (responseData.openai ||
          responseData.gemini ||
          responseData.anthropic ||
          responseData.providers)
      ) {
        applyResponse(responseData);
      } else {
        await loadProviders();
      }
      setSuccess(`Removed saved ${label} API key.`);
    } catch (err: unknown) {
      setError(extractErrorMessage(err, `Failed to remove ${label} API key.`));
    } finally {
      setRemovingProvider(null);
    }
  };

  if (loading) {
    return <Loading label="Loading AI provider settings…" />;
  }

  return (
    <form onSubmit={handleSave} className="space-y-6">
      <div>
        <h2 className="mb-1 text-lg font-semibold text-text">AI Providers</h2>
        <p className="text-sm text-text-muted">
          Add your own OpenAI, Google Gemini, or Anthropic API keys for AI Studio, AI Chat, and
          Inbox replies. Keys are encrypted at rest and never shown again after saving. Workspace
          keys override .env values.
        </p>
      </div>

      {error && (
        <Alert tone="danger" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {success && (
        <Alert tone="success" onClose={() => setSuccess(null)}>
          {success}
        </Alert>
      )}

      <div className="max-w-md">
        <Select
          label="Default AI provider"
          value={defaultProvider}
          onChange={(e) => setDefaultProvider(normalizeDefaultProvider(e.target.value))}
          hint="Used when multiple providers are configured."
        >
          <option value="auto">Automatic (use first configured provider)</option>
          <option value="openai">OpenAI</option>
          <option value="gemini">Google Gemini</option>
          <option value="anthropic">Anthropic Claude (AI Chat)</option>
        </Select>
      </div>

      <div className="space-y-4">
        {PROVIDERS.map((provider) => {
          const current = status[provider.key];
          const values = form[provider.key];
          const isConfigured = current.source === 'workspace' || current.source === 'env';
          const isRemoving = removingProvider === provider.key;
          const visible = showKey[provider.key];

          return (
            <Card key={provider.key}>
              <CardBody className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15px] font-semibold text-text">{provider.name}</h3>
                      <span className="text-xs text-muted">{provider.scope}</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {current.source === 'workspace' && (
                        <Badge tone="success">Saved in workspace</Badge>
                      )}
                      {current.source === 'env' && (
                        <Badge tone="info">Configured via .env</Badge>
                      )}
                      {current.source === 'none' && (
                        <Badge tone="neutral">Not configured</Badge>
                      )}
                      {isConfigured && current.maskedKey && (
                        <code className="rounded-md bg-surface-muted px-2 py-0.5 font-mono text-xs text-text-muted">
                          {current.maskedKey}
                        </code>
                      )}
                    </div>
                  </div>

                  {current.source === 'workspace' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={isRemoving}
                      disabled={saving || (removingProvider !== null && !isRemoving)}
                      onClick={() => handleRemoveSavedKey(provider.key, provider.name)}
                      className="text-danger hover:text-danger"
                    >
                      Remove saved key
                    </Button>
                  )}
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <Input
                    label="API key"
                    type={visible ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    value={values.apiKey}
                    onChange={(e) => updateField(provider.key, 'apiKey', e.target.value)}
                    placeholder={
                      isConfigured
                        ? 'Paste new API key (leave blank to keep current)'
                        : 'Paste API key'
                    }
                    className="pr-14"
                    trailing={
                      <button
                        type="button"
                        onClick={() =>
                          setShowKey((prev) => ({
                            ...prev,
                            [provider.key]: !prev[provider.key],
                          }))
                        }
                        className="rounded px-1.5 py-0.5 text-xs font-medium text-muted transition-colors hover:text-text"
                      >
                        {visible ? 'Hide' : 'Show'}
                      </button>
                    }
                  />

                  <Input
                    label="Model (optional)"
                    value={values.model}
                    onChange={(e) => updateField(provider.key, 'model', e.target.value)}
                    placeholder={provider.modelPlaceholder}
                  />

                  {provider.supportsBaseUrl && (
                    <Input
                      fieldClassName="md:col-span-2"
                      label="Base URL (optional)"
                      type="url"
                      value={values.baseUrl}
                      onChange={(e) => updateField(provider.key, 'baseUrl', e.target.value)}
                      placeholder={provider.baseUrlPlaceholder}
                      hint={provider.baseUrlHint}
                    />
                  )}
                </div>
              </CardBody>
            </Card>
          );
        })}
      </div>

      <div className="flex items-center justify-end pt-2">
        <Button
          type="submit"
          variant="primary"
          loading={saving}
          disabled={removingProvider !== null}
        >
          Save AI provider settings
        </Button>
      </div>
    </form>
  );
}
