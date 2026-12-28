'use client';

import React, { useCallback, useEffect, useState } from 'react';
import api from '@/services/api';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Input,
  Loading,
  Modal,
  Select,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Textarea,
} from '@/components/ui';
import { PlusIcon } from '@/components/icons/UiIcons';

export interface AdPlatformInfo {
  platform: string;
  name: string;
  available: boolean;
  missingSetup: string[];
  connected: boolean;
  label: string | null;
  redirectUri: string;
}

interface Account {
  id: string;
  name: string;
  currency: string;
  active: boolean;
}

interface Campaign {
  id: string;
  name: string;
  status: string;
  objective?: string;
  dailyBudget?: number | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  cpc: number | null;
}

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_7d', label: 'Last 7 days' },
  { value: 'last_30d', label: 'Last 30 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
];

const errorOf = (error: any, fallback: string) => error?.response?.data?.message || error?.message || fallback;
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** One non-Meta ad platform: connect it, then pick an account and run its campaigns. */
export function PlatformAdsPanel({
  info,
  onChanged,
}: {
  info: AdPlatformInfo;
  onChanged: () => void;
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [range, setRange] = useState('last_30d');
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const account = accounts?.find((row) => row.id === accountId);

  useEffect(() => {
    setAccounts(null);
    setCampaigns(null);
    setError(null);
    if (!info.connected) return;
    api
      .getPlatformAdAccounts(info.platform)
      .then((response) => {
        const rows = response.data as Account[];
        setAccounts(rows);
        setAccountId(rows.find((row) => row.active)?.id || rows[0]?.id || '');
      })
      .catch((err) => {
        setAccounts([]);
        setError(errorOf(err, 'Could not read ad accounts.'));
      });
  }, [info.platform, info.connected]);

  const loadCampaigns = useCallback(() => {
    if (!accountId) return;
    setCampaigns(null);
    api
      .getPlatformCampaigns(info.platform, accountId, range)
      .then((response) => setCampaigns(response.data as Campaign[]))
      .catch((err) => {
        setCampaigns([]);
        setError(errorOf(err, 'Could not read campaigns.'));
      });
  }, [info.platform, accountId, range]);

  useEffect(loadCampaigns, [loadCampaigns]);

  const connect = async () => {
    setBusy('connect');
    try {
      const response = await api.connectAdPlatform(info.platform);
      window.location.href = (response.data as { url: string }).url;
    } catch (err) {
      setError(errorOf(err, 'Could not start connecting.'));
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      await api.disconnectAdPlatform(info.platform);
      onChanged();
    } catch (err) {
      setError(errorOf(err, 'Could not disconnect.'));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (campaign: Campaign) => {
    setBusy(campaign.id);
    try {
      await api.setPlatformCampaignStatus(info.platform, accountId, campaign.id, campaign.status !== 'ACTIVE');
      loadCampaigns();
      onChanged();
    } catch (err) {
      setError(errorOf(err, 'Could not change the campaign.'));
    } finally {
      setBusy(null);
    }
  };

  const money = (value: number | null | undefined) =>
    value === null || value === undefined ? '—' : `${account?.currency ?? ''} ${value.toFixed(2)}`;

  if (!info.connected) {
    return (
      <Card className="mb-6">
        <EmptyState
          title={`Connect ${info.name}`}
          description={
            info.available
              ? `Sign in with the ${info.name} login that has access to your ad accounts. Soocify then builds campaigns paused and only launches them within your spend limits.`
              : `${info.name} isn't set up on this Soocify server yet. It needs ${info.missingSetup.join(', ')}, and the sign-in return address ${info.redirectUri} registered in the developer app.`
          }
          action={
            info.available ? (
              <Button variant="primary" onClick={connect} loading={busy === 'connect'}>
                Connect {info.name}
              </Button>
            ) : undefined
          }
        />
        {error && (
          <Alert tone="danger" className="m-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
      </Card>
    );
  }

  return (
    <>
      {error && (
        <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <div className="mb-6 flex flex-wrap items-end gap-3">
        {accounts && accounts.length > 0 && (
          <Select
            label="Ad account"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            fieldClassName="min-w-[240px]"
          >
            {accounts.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name} · {row.currency}
                {row.active ? '' : ' (inactive)'}
              </option>
            ))}
          </Select>
        )}
        <Select label="Period" value={range} onChange={(event) => setRange(event.target.value)} fieldClassName="w-[170px]">
          {RANGES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <div className="ml-auto flex gap-2">
          {account && (
            <Button variant="primary" icon={<PlusIcon />} onClick={() => setCreating(true)}>
              New campaign
            </Button>
          )}
          <Button onClick={disconnect} loading={busy === 'disconnect'}>
            Disconnect{info.label ? ` ${info.label}` : ''}
          </Button>
        </div>
      </div>

      <Card className="mb-6">
        <CardHeader title={`${info.name} campaigns`} />
        {accounts === null || (accountId && campaigns === null) ? (
          <Loading label="Loading…" />
        ) : !accounts.length ? (
          <EmptyState title="No ad accounts" description={`This ${info.name} login has no ad accounts Soocify can use.`} />
        ) : !campaigns?.length ? (
          <EmptyState title="No campaigns yet" description="Build one with New campaign. It is created paused." />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Campaign</TH>
                <TH>Status</TH>
                <TH>Daily budget</TH>
                <TH>Spend</TH>
                <TH>Impressions</TH>
                <TH>Clicks</TH>
                <TH>CPC</TH>
                <TH />
              </TR>
            </THead>
            <TBody>
              {campaigns.map((campaign) => (
                <TR key={campaign.id}>
                  <TD>
                    <div className="font-medium">{campaign.name}</div>
                    {campaign.objective && <div className="text-xs text-text-muted">{campaign.objective}</div>}
                  </TD>
                  <TD>
                    <Badge tone={campaign.status === 'ACTIVE' ? 'success' : 'neutral'}>{campaign.status.toLowerCase()}</Badge>
                  </TD>
                  <TD>{money(campaign.dailyBudget)}</TD>
                  <TD>{money(campaign.spend)}</TD>
                  <TD>{campaign.impressions.toLocaleString()}</TD>
                  <TD>{campaign.clicks.toLocaleString()}</TD>
                  <TD>{money(campaign.cpc)}</TD>
                  <TD className="text-right">
                    <Button size="sm" onClick={() => toggle(campaign)} loading={busy === campaign.id}>
                      {campaign.status === 'ACTIVE' ? 'Pause' : 'Launch'}
                    </Button>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      {account && (
        <PlatformCampaignModal
          open={creating}
          onClose={() => setCreating(false)}
          platform={info.platform}
          platformName={info.name}
          account={account}
          onCreated={() => {
            setCreating(false);
            loadCampaigns();
            onChanged();
          }}
        />
      )}
    </>
  );
}

/** What each platform's ad is made of, as a short note in the form. */
const CREATIVE_NOTES: Record<string, string> = {
  google: 'A Search ad: 3–15 headlines (30 characters each), 2–4 descriptions (90 characters each), a landing page and keywords.',
  tiktok: 'A video ad: a public video URL, ad text and a landing page.',
  linkedin: 'Sponsors a post your company page already published. Paste the post URN (urn:li:share:… or urn:li:ugcPost:…).',
  pinterest: 'Promotes a pin this account already published. Paste the pin id.',
  snapchat: 'A vertical (9:16) image or video under 32 MB, a headline and the web page a swipe opens.',
};

function PlatformCampaignModal({
  open,
  onClose,
  platform,
  platformName,
  account,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  platform: string;
  platformName: string;
  account: Account;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [objective, setObjective] = useState<'traffic' | 'awareness'>('traffic');
  const [dailyBudget, setDailyBudget] = useState('');
  const [countries, setCountries] = useState('');
  const [link, setLink] = useState('');
  const [headlines, setHeadlines] = useState('');
  const [descriptions, setDescriptions] = useState('');
  const [keywords, setKeywords] = useState('');
  const [message, setMessage] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [existingPostId, setExistingPostId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsPost = platform === 'linkedin' || platform === 'pinterest';
  const needsMedia = platform === 'tiktok' || platform === 'snapchat';
  const isVideo = /\.(mp4|mov|webm)(\?|$)/i.test(mediaUrl) || platform === 'tiktok';

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.createPlatformCampaign(platform, {
        accountId: account.id,
        name: name.trim(),
        objective: platform === 'google' ? 'traffic' : objective,
        dailyBudget: Number(dailyBudget),
        targeting: {
          countries: countries.split(/[\s,]+/).map((c) => c.trim().toUpperCase()).filter(Boolean),
          ...(platform === 'google' ? { keywords: lines(keywords) } : {}),
        },
        creative: {
          ...(link ? { link } : {}),
          ...(platform === 'google' ? { headlines: lines(headlines), descriptions: lines(descriptions) } : {}),
          ...(platform === 'snapchat' && headlines ? { headlines: [headlines.trim()] } : {}),
          ...(message ? { message } : {}),
          ...(needsMedia && mediaUrl ? (isVideo ? { videoUrl: mediaUrl } : { imageUrl: mediaUrl }) : {}),
          ...(needsPost ? { existingPostId: existingPostId.trim() } : {}),
        },
      });
      onCreated();
    } catch (err) {
      setError(errorOf(err, 'Could not build the campaign.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`New ${platformName} campaign`}
      description={`Built paused in ${account.name}. Launch it from the list when you're ready; launches are checked against your spend limits.`}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} loading={saving} disabled={!name.trim() || !(Number(dailyBudget) > 0)}>
            Build paused
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <p className="text-sm text-text-muted">{CREATIVE_NOTES[platform]}</p>
        <Input label="Campaign name" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-3">
          {platform !== 'google' && (
            <Select label="Goal" value={objective} onChange={(e) => setObjective(e.target.value as any)}>
              <option value="traffic">Traffic (clicks)</option>
              <option value="awareness">Awareness (reach)</option>
            </Select>
          )}
          <Input
            label={`Daily budget (${account.currency})`}
            type="number"
            min="1"
            value={dailyBudget}
            onChange={(e) => setDailyBudget(e.target.value)}
          />
          <Input label="Countries" placeholder="NP, IN, US" value={countries} onChange={(e) => setCountries(e.target.value)} />
        </div>

        {platform !== 'linkedin' && (
          <Input label="Landing page" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} />
        )}

        {platform === 'google' && (
          <>
            <Textarea label="Headlines (one per line)" rows={4} value={headlines} onChange={(e) => setHeadlines(e.target.value)} />
            <Textarea label="Descriptions (one per line)" rows={3} value={descriptions} onChange={(e) => setDescriptions(e.target.value)} />
            <Textarea label="Keywords (one per line)" rows={3} value={keywords} onChange={(e) => setKeywords(e.target.value)} />
          </>
        )}

        {needsMedia && (
          <Input
            label={platform === 'tiktok' ? 'Video URL' : 'Image or video URL'}
            placeholder="https://"
            value={mediaUrl}
            onChange={(e) => setMediaUrl(e.target.value)}
          />
        )}
        {platform === 'tiktok' && <Textarea label="Ad text" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} />}
        {platform === 'snapchat' && <Input label="Headline (34 characters)" value={headlines} onChange={(e) => setHeadlines(e.target.value)} />}

        {needsPost && (
          <Input
            label={platform === 'linkedin' ? 'Post URN' : 'Pin id'}
            value={existingPostId}
            onChange={(e) => setExistingPostId(e.target.value)}
          />
        )}
      </div>
    </Modal>
  );
}
