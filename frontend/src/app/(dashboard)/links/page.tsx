'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  IconButton,
  Input,
  Loading,
  Modal,
  PageHeader,
  SettingRow,
  Spinner,
  Switch,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tooltip,
} from '@/components/ui';
import {
  Add as AddIcon,
  ContentCopy as CopyIcon,
  Delete as DeleteIcon,
  OpenInNew as OpenIcon,
} from '@/components/icons';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { usePermissions } from '@/hooks/usePermissions';

interface ShortLink {
  id: string;
  code: string;
  shortUrl: string;
  targetUrl: string;
  originalUrl: string | null;
  label: string | null;
  clickCount: number;
  lastClickedAt: string | null;
  createdAt: string;
}

interface LinkSettings {
  autoShorten: boolean;
  autoUtm: boolean;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
}

export default function LinksPage() {
  const confirm = useConfirm();
  // What this role may do here: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  // Settings stay visible to anyone who can see links, read-only without update.
  const canEditSettings = may('links', 'update');
  const [links, setLinks] = useState<ShortLink[]>([]);
  const [settings, setSettings] = useState<LinkSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [applyUtm, setApplyUtm] = useState(true);
  const [creating, setCreating] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const load = useCallback(async () => {
    try {
      const [linksResponse, settingsResponse] = await Promise.all([
        api.getShortLinks(),
        api.getLinkSettings(),
      ]);
      setLinks(linksResponse.data || []);
      setSettings(settingsResponse.data || null);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load links');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    if (!url.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const response = await api.createShortLink({ url: url.trim(), label: label.trim() || undefined, applyUtm });
      setNotice(`Created ${response.data?.shortUrl}`);
      setDialogOpen(false);
      setUrl('');
      setLabel('');
      await load();
      setTimeout(() => setNotice(null), 5000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not create the link');
    } finally {
      setCreating(false);
    }
  };

  const remove = async (link: ShortLink) => {
    if (!(await confirm({
      title: `Delete ${link.shortUrl}?`,
      message: 'Anyone following it will get a not-found page.',
      confirmLabel: 'Delete',
      destructive: true,
    }))) return;
    try {
      await api.deleteShortLink(link.id);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not delete the link');
    }
  };

  const copy = async (link: ShortLink) => {
    try {
      await navigator.clipboard.writeText(link.shortUrl);
      setNotice('Copied');
      setTimeout(() => setNotice(null), 2000);
    } catch {
      setError('Your browser would not let the page copy that');
    }
  };

  const saveSettings = async (patch: Partial<LinkSettings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    setSavingSettings(true);
    try {
      await api.updateLinkSettings({
        autoShorten: next.autoShorten,
        autoUtm: next.autoUtm,
        utmSource: next.utmSource || undefined,
        utmMedium: next.utmMedium || undefined,
        utmCampaign: next.utmCampaign || undefined,
        utmContent: next.utmContent || undefined,
        utmTerm: next.utmTerm || undefined,
      });
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save the settings');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <>
      <div className="w-full">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-1">
            <PageHeader
              title="Links"
              description="Short links that count their clicks, and campaign tags applied for you"
            />
            <HelpButton topic="links" />
          </div>
          {may('links', 'write') && (
            <Button onClick={() => setDialogOpen(true)}>
              <AddIcon fontSize="small" />
              Shorten a link
            </Button>
          )}
        </div>

        {error && (
          <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" onClose={() => setNotice(null)} className="mb-4">
            {notice}
          </Alert>
        )}

        {loading ? (
          <Loading label="Loading links…" />
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Card>
                <CardBody>
                  <h2 className="mb-3 text-base font-semibold text-text">Your links</h2>

                  {links.length === 0 ? (
                    <EmptyState
                      title="No links yet"
                      description="Shorten a link here, or turn on automatic shortening and every link in a published post becomes one."
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <THead>
                          <TR>
                            <TH>Short link</TH>
                            <TH>Points to</TH>
                            <TH align="right">Clicks</TH>
                            <TH align="right">Actions</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {links.map((link) => (
                            <TR key={link.id}>
                              <TD>
                                <code className="font-mono text-sm">/s/{link.code}</code>
                                {link.label && (
                                  <span className="block text-xs text-text-muted">
                                    {link.label}
                                  </span>
                                )}
                              </TD>
                              <TD>
                                <span
                                  className="block max-w-[260px] truncate"
                                  title={link.targetUrl}
                                >
                                  {link.originalUrl || link.targetUrl}
                                </span>
                              </TD>
                              <TD align="right">
                                <Badge tone={link.clickCount ? 'info' : 'neutral'}>
                                  {link.clickCount}
                                </Badge>
                              </TD>
                              <TD align="right">
                                <div className="flex justify-end gap-1">
                                  <Tooltip title="Copy">
                                    <IconButton label="Copy link" onClick={() => copy(link)}>
                                      <CopyIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                  <Tooltip title="Open">
                                    <IconButton
                                      label="Open link"
                                      onClick={() =>
                                        window.open(link.shortUrl, '_blank', 'noopener,noreferrer')
                                      }
                                    >
                                      <OpenIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                  {may('links', 'delete') && (
                                    <Tooltip title="Delete">
                                      <IconButton label="Delete link" onClick={() => remove(link)}>
                                        <DeleteIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                </div>
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>
                  )}
                </CardBody>
              </Card>
            </div>

            <div className="lg:col-span-5">
              <Card>
                <CardBody>
                  <h2 className="text-base font-semibold text-text">When a post publishes</h2>
                  <p className="mb-4 text-sm text-text-muted">
                    Applied to every link in the post, per platform.
                  </p>

                  {settings && (
                    <>
                      <SettingRow
                        title="Add campaign tags (UTM)"
                        control={
                          <Switch
                            checked={settings.autoUtm}
                            onChange={(next) => saveSettings({ autoUtm: next })}
                            disabled={!canEditSettings}
                            label="Add campaign tags"
                          />
                        }
                      />
                      <SettingRow
                        title="Shorten links and count clicks"
                        control={
                          <Switch
                            checked={settings.autoShorten}
                            onChange={(next) => saveSettings({ autoShorten: next })}
                            disabled={!canEditSettings}
                            label="Shorten links"
                          />
                        }
                      />

                      <p className="mb-3 mt-4 border-t border-border pt-4 text-xs text-text-muted">
                        Templates take <code>{'{platform}'}</code>, <code>{'{category}'}</code> and{' '}
                        <code>{'{post}'}</code>. A link that already carries its own tags is left
                        alone.
                      </p>

                      <div className="grid gap-3">
                        {(
                          [
                            ['utmSource', 'utm_source'],
                            ['utmMedium', 'utm_medium'],
                            ['utmCampaign', 'utm_campaign'],
                            ['utmContent', 'utm_content'],
                            ['utmTerm', 'utm_term'],
                          ] as [keyof LinkSettings, string][]
                        ).map(([field, label]) => (
                          <Input
                            key={field}
                            label={label}
                            value={(settings[field] as string) || ''}
                            disabled={!canEditSettings}
                            onChange={(e) => setSettings({ ...settings, [field]: e.target.value })}
                            onBlur={(e) =>
                              saveSettings({ [field]: e.target.value } as Partial<LinkSettings>)
                            }
                          />
                        ))}
                      </div>

                      {savingSettings && (
                        <p className="mt-2 text-xs text-text-muted">Saving…</p>
                      )}
                    </>
                  )}
                </CardBody>
              </Card>
            </div>
          </div>
        )}
      </div>

      <Modal
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Shorten a link"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={create} disabled={creating || !url.trim()}>
              {creating ? <Spinner className="size-4" /> : 'Create'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            autoFocus
            label="URL"
            placeholder="https://example.com/your-page"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Input
            label="Label (optional)"
            placeholder="Spring campaign"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <SettingRow
            title="Apply my campaign tags"
            control={
              <Switch
                checked={applyUtm}
                onChange={setApplyUtm}
                label="Apply my campaign tags"
              />
            }
          />
        </div>
      </Modal>
    </>
  );
}
