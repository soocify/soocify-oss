'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Checkbox,
  IconButton,
  Input,
  Loading,
  Modal,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
  Tooltip,
} from '@/components/ui';
import { useConfirm } from '@/hooks/useConfirm';
import {
  Add as AddIcon,
  ContentCopy as CopyIcon,
  Delete as DeleteIcon,
  Send as TestIcon,
  Key as KeyIcon,
  Webhook as WebhookIcon,
} from '@/components/icons';
import api from '@/services/api';

interface ApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  secret: string;
  isActive: boolean;
  deliveryCount: number;
  failureCount: number;
  lastDeliveryAt: string | null;
  lastError: string | null;
}

/**
 * What a key can be granted. Keep in step with the scopes the public API and the
 * MCP server check — a scope that cannot be ticked here is a tool nobody can
 * call, which is how `list_social_accounts` was unreachable from any key made in
 * this dialog.
 */
const SCOPES = [
  'posts:read',
  'posts:write',
  'posts:schedule',
  'categories:read',
  'categories:update',
  'social_accounts:read',
  'social_accounts:write',
  'analytics:read',
  'competitors:read',
  'ads:read',
  'ads:write',
  'links:write',
  'ai:read',
  'ai:write',
  'media:write',
];

/** The set an AI assistant needs, offered in one click rather than five. */
const ASSISTANT_SCOPES = [
  'posts:read',
  'posts:write',
  'categories:read',
  'categories:update',
  'social_accounts:read',
  'analytics:read',
  'competitors:read',
  'ads:read',
  'ai:read',
  'ai:write',
  'media:write',
];

export default function DeveloperPage() {
  const confirm = useConfirm();
  const [tab, setTab] = useState<'keys' | 'webhooks'>('keys');
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [keyDialog, setKeyDialog] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyScopes, setKeyScopes] = useState<string[]>(['posts:read']);
  const [newKey, setNewKey] = useState<string | null>(null);

  const [hookDialog, setHookDialog] = useState(false);
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>(['*']);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [keysRes, hooksRes, eventsRes] = await Promise.all([
        api.getApiKeys(),
        api.getWebhookEndpoints(),
        api.getWebhookEvents(),
      ]);
      setKeys(keysRes.data || []);
      setEndpoints(hooksRes.data || []);
      setEvents(eventsRes.data?.events || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load your API access');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const createKey = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await api.createApiKey({ name: keyName.trim(), scopes: keyScopes });
      // Shown once, deliberately: the server keeps only a hash.
      setNewKey(response.data?.key || null);
      setKeyDialog(false);
      setKeyName('');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not create the key');
    } finally {
      setSaving(false);
    }
  };

  const revokeKey = async (key: ApiKey) => {
    const confirmed = await confirm({
      title: `Revoke "${key.name}"?`,
      message: 'Anything using it stops working immediately.',
      confirmLabel: 'Revoke',
      destructive: true,
    });
    if (!confirmed) return;
    await api.revokeApiKey(key.id);
    await load();
  };

  const createHook = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.createWebhookEndpoint({ url: hookUrl.trim(), events: hookEvents });
      setHookDialog(false);
      setHookUrl('');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not add the endpoint');
    } finally {
      setSaving(false);
    }
  };

  const testHook = async (endpoint: Endpoint) => {
    setError(null);
    try {
      const response = await api.testWebhookEndpoint(endpoint.id);
      if (response.data?.success) {
        setNotice('Test delivered');
      } else {
        setError(response.data?.message || 'The endpoint did not accept the delivery');
      }
      await load();
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not send the test');
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('Copied');
      setTimeout(() => setNotice(null), 2000);
    } catch {
      setError('Your browser would not let the page copy that');
    }
  };

  /** The two code blocks. Dark in both themes — a terminal transcript is. */
  const CODE =
    'overflow-x-auto whitespace-pre rounded-lg bg-[#111318] p-4 font-mono text-[0.8rem] text-[#e6e6e6]';

  return (
    <>
      <div>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Developer</h1>
            <p className="text-sm text-text-muted">
              Keys for calling Soocify, and webhooks for hearing about what happens
            </p>
          </div>
          <Button
            variant="primary"
            icon={<AddIcon fontSize="small" />}
            onClick={() => (tab === 'keys' ? setKeyDialog(true) : setHookDialog(true))}
          >
            {tab === 'keys' ? 'New API key' : 'Add endpoint'}
          </Button>
        </div>

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-4" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        <Tabs
          className="mb-6"
          value={tab}
          onChange={(id) => setTab(id as typeof tab)}
          items={[
            { id: 'keys', label: 'API keys', icon: <KeyIcon fontSize="small" /> },
            { id: 'webhooks', label: 'Webhooks', icon: <WebhookIcon fontSize="small" /> },
          ]}
        />

        {loading ? (
          <div className="py-12 text-center">
            <Loading />
          </div>
        ) : tab === 'keys' ? (
          <Card>
            <CardBody>
              {keys.length === 0 ? (
                <p className="py-8 text-center text-sm text-text-muted">
                  No keys yet. A key lets a script, a Zap or your own backend post on your behalf.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Name</TH>
                        <TH>Key</TH>
                        <TH>Scopes</TH>
                        <TH>Last used</TH>
                        <TH className="text-right">Actions</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {keys.map((key) => (
                        <TR key={key.id}>
                          <TD>{key.name}</TD>
                          <TD className="font-mono">{key.keyPrefix}…</TD>
                          <TD>
                            <div className="flex flex-wrap gap-1">
                              {key.scopes.map((scope) => (
                                <Badge key={scope}>{scope}</Badge>
                              ))}
                            </div>
                          </TD>
                          <TD>
                            {key.lastUsedAt
                              ? new Date(key.lastUsedAt).toLocaleDateString()
                              : 'never'}
                          </TD>
                          <TD className="text-right">
                            <IconButton label={`Revoke ${key.name}`} onClick={() => revokeKey(key)}>
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              )}

              <hr className="my-6 border-border" />

              <p className="mb-2 text-sm font-semibold text-text">Using a key</p>
              <pre className={CODE}>
{`curl -H "Authorization: Bearer sk_…" \\
  ${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/v1/ping`}
              </pre>
            </CardBody>
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            {endpoints.length === 0 ? (
              <Card>
                <CardBody className="py-8 text-center">
                  <p className="text-sm text-text-muted">
                    No endpoints. Add one and Soocify will POST to it when posts publish, fail, or
                    a message arrives.
                  </p>
                </CardBody>
              </Card>
            ) : (
              endpoints.map((endpoint) => (
                <Card key={endpoint.id}>
                  <CardBody>
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-text">{endpoint.url}</p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {endpoint.events.map((event) => (
                            <Badge key={event}>{event === '*' ? 'all events' : event}</Badge>
                          ))}
                          <Badge>{endpoint.deliveryCount} delivered</Badge>
                          {!endpoint.isActive && <Badge tone="danger">disabled</Badge>}
                        </div>
                      </div>
                      <Tooltip title="Send a test delivery">
                        <IconButton
                          label={`Test ${endpoint.url}`}
                          onClick={() => testHook(endpoint)}
                        >
                          <TestIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Remove">
                        <IconButton
                          label={`Remove ${endpoint.url}`}
                          onClick={async () => {
                            const confirmed = await confirm({
                              title: `Remove ${endpoint.url}?`,
                              confirmLabel: 'Remove',
                              destructive: true,
                            });
                            if (!confirmed) return;
                            await api.deleteWebhookEndpoint(endpoint.id);
                            await load();
                          }}
                        >
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </div>

                    <div className="mt-4 flex items-center gap-2">
                      <span className="text-xs text-text-muted">Signing secret</span>
                      <span className="font-mono text-xs text-text">
                        {endpoint.secret.slice(0, 12)}…
                      </span>
                      <IconButton
                        label="Copy signing secret"
                        onClick={() => copy(endpoint.secret)}
                      >
                        <CopyIcon style={{ fontSize: '0.9rem' }} />
                      </IconButton>
                    </div>

                    {endpoint.lastError && (
                      <Alert tone="warning" className="mt-3">
                        Last delivery failed: {endpoint.lastError}
                        {endpoint.failureCount > 1 && ` (${endpoint.failureCount} in a row)`}
                      </Alert>
                    )}
                  </CardBody>
                </Card>
              ))
            )}

            <Card>
              <CardBody>
                <p className="mb-2 text-sm font-semibold text-text">Verifying a delivery</p>
                <p className="mb-3 text-sm text-text-muted">
                  Every request carries <code>X-Soocify-Signature: sha256=…</code>, an HMAC of the
                  exact body with your endpoint&rsquo;s secret. Compare it before trusting the
                  payload — the URL alone is not a secret.
                </p>
                <pre className={CODE}>
{`const expected = crypto
  .createHmac('sha256', secret)
  .update(rawBody)
  .digest('hex');

crypto.timingSafeEqual(
  Buffer.from(expected),
  Buffer.from(signature.replace('sha256=', '')),
);`}
                </pre>
              </CardBody>
            </Card>
          </div>
        )}

        {/* New key */}
        <Modal
          open={keyDialog}
          onClose={() => setKeyDialog(false)}
          size="md"
          title="New API key"
          footer={
            <>
              <Button onClick={() => setKeyDialog(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={createKey}
                loading={saving}
                disabled={!keyName.trim()}
              >
                Create
              </Button>
            </>
          }
        >
          <Input
            label="Name"
            fieldClassName="mb-4"
            placeholder="Zapier"
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            autoFocus
            hint="So you know what you are revoking later."
          />
          <p className="mb-2 text-sm font-semibold text-text">What may it do?</p>
          <Button size="sm" className="mb-2" onClick={() => setKeyScopes(ASSISTANT_SCOPES)}>
            Select what an AI assistant needs
          </Button>
          <div className="flex flex-col gap-1">
            {SCOPES.map((scope) => (
              <Checkbox
                key={scope}
                checked={keyScopes.includes(scope)}
                onChange={(checked) =>
                  setKeyScopes(
                    checked ? [...keyScopes, scope] : keyScopes.filter((s) => s !== scope),
                  )
                }
                label={scope}
              />
            ))}
          </div>
        </Modal>

        {/* The key, once */}
        <Modal
          open={Boolean(newKey)}
          onClose={() => setNewKey(null)}
          size="md"
          title="Copy your key now"
          footer={
            <Button variant="primary" onClick={() => setNewKey(null)}>
              Done
            </Button>
          }
        >
          <Alert tone="warning" className="mb-4">
            This is the only time it will be shown. Soocify stores a hash of it, so it cannot be
            recovered — if you lose it, revoke it and make another.
          </Alert>
          <div className="break-all rounded-lg bg-surface-muted p-4 font-mono text-text">
            {newKey}
          </div>
          <Button
            className="mt-2"
            icon={<CopyIcon fontSize="small" />}
            onClick={() => newKey && copy(newKey)}
          >
            Copy
          </Button>
        </Modal>

        {/* New endpoint */}
        <Modal
          open={hookDialog}
          onClose={() => setHookDialog(false)}
          size="md"
          title="Add a webhook endpoint"
          footer={
            <>
              <Button onClick={() => setHookDialog(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={createHook}
                loading={saving}
                disabled={!hookUrl.trim()}
              >
                Add
              </Button>
            </>
          }
        >
          <Input
            label="URL"
            fieldClassName="mb-4"
            placeholder="https://hooks.zapier.com/…"
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            autoFocus
            hint="Must be https — events carry your data."
          />
          <p className="mb-2 text-sm font-semibold text-text">Which events?</p>
          <div className="flex flex-col gap-1">
            <Checkbox
              checked={hookEvents.includes('*')}
              onChange={(checked) => setHookEvents(checked ? ['*'] : [])}
              label="Everything"
            />
            {!hookEvents.includes('*') &&
              events.map((event) => (
                <Checkbox
                  key={event}
                  checked={hookEvents.includes(event)}
                  onChange={(checked) =>
                    setHookEvents(
                      checked ? [...hookEvents, event] : hookEvents.filter((x) => x !== event),
                    )
                  }
                  label={event}
                />
              ))}
          </div>
        </Modal>
      </div>
    </>
  );
}
