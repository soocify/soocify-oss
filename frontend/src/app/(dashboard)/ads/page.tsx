'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  Loading,
  PageHeader,
  SegmentedControl,
  Select,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
} from '@/components/ui';
import { ExternalLinkIcon, PauseIcon, PlusIcon, ResumeIcon } from '@/components/icons/UiIcons';
import { SpendLimitsCard } from './SpendLimitsCard';
import { AdActivityLog } from './AdActivityLog';
import { CreateCampaignModal } from './CreateCampaignModal';
import { AdPlatformInfo, PlatformAdsPanel } from './PlatformAdsPanel';
import { AdsOverview } from './AdsOverview';

interface AdAccount {
  id: string;
  accountId: string;
  name: string;
  currency: string;
  active: boolean;
  amountSpent: number;
}

interface Campaign {
  id: string;
  name: string;
  status: string;
  objective?: string;
  dailyBudget?: number;
  lifetimeBudget?: number;
  spend: number;
  impressions: number;
  clicks: number;
  reach: number;
  cpc: number | null;
  ctr: number | null;
  results?: number;
}

const DATE_PRESETS = [
  { value: 'last_7d', label: 'Last 7 days' },
  { value: 'last_30d', label: 'Last 30 days' },
  { value: 'last_90d', label: 'Last 90 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'maximum', label: 'All time' },
];

function compact(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

/**
 * What the organization is spending on Meta, and what it is buying.
 *
 * Reporting and pause/resume only. Building campaigns — audiences, creatives,
 * placements — belongs in Ads Manager, which does it far better; what belongs here
 * is the question a social manager actually asks between posts: what did we spend,
 * and did it do anything.
 */
export default function AdsPage() {
  const [accounts, setAccounts] = useState<AdAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState('');
  const [preset, setPreset] = useState('last_30d');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);
  const [busyCampaign, setBusyCampaign] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Bumped after anything that changes ads, so the activity log reloads.
  const [activityKey, setActivityKey] = useState(0);
  // Which ad platform the page shows. Meta is the built-in one; the rest are
  // separate sign-ins listed by the API.
  const [platform, setPlatform] = useState('overview');
  const [platforms, setPlatforms] = useState<AdPlatformInfo[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const loadPlatforms = useCallback(() => {
    api
      .getAdPlatforms()
      .then((response) => setPlatforms(response.data as AdPlatformInfo[]))
      .catch(() => setPlatforms([]));
  }, []);

  // Coming back from a platform's sign-in: say how it went and open that platform.
  useEffect(() => {
    loadPlatforms();
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('connected');
    const failed = params.get('adsError');
    if (connected || failed) {
      const which = connected || params.get('platform');
      if (which) setPlatform(which);
      if (connected) setNotice('Connected. Pick an ad account below.');
      if (failed) setError(`Could not connect: ${failed}`);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [loadPlatforms]);

  const platformInfo = platforms.find((row) => row.platform === platform);
  // Why there are no ad accounts to show. Kept apart from `error` so a failure to
  // list them reads as the empty state's reason rather than a red alert stacked
  // above an empty state that says something different.
  const [accountsError, setAccountsError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAdAccounts()
      .then(response => {
        const rows: AdAccount[] = response.data || [];
        setAccounts(rows);
        if (rows.length) setSelectedAccount(rows[0].id);
      })
      .catch((err: any) =>
        setAccountsError(err?.response?.data?.message || 'Could not read your ad accounts'),
      )
      .finally(() => setLoading(false));
  }, []);

  const loadCampaigns = useCallback(async () => {
    if (!selectedAccount) return;

    setLoadingCampaigns(true);
    setError(null);
    try {
      const response = await api.getAdCampaigns(selectedAccount, preset);
      setCampaigns(response.data || []);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not read campaigns');
      setCampaigns([]);
    } finally {
      setLoadingCampaigns(false);
    }
  }, [selectedAccount, preset]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  const account = accounts.find(row => row.id === selectedAccount);
  const currency = account?.currency || '';

  /** Totals across the campaigns on screen, which is what the tiles report. */
  const totals = useMemo(
    () =>
      campaigns.reduce(
        (sum, campaign) => ({
          spend: sum.spend + campaign.spend,
          impressions: sum.impressions + campaign.impressions,
          clicks: sum.clicks + campaign.clicks,
          reach: sum.reach + campaign.reach,
        }),
        { spend: 0, impressions: 0, clicks: 0, reach: 0 },
      ),
    [campaigns],
  );

  const money = (value: number) => `${currency ? `${currency} ` : ''}${value.toFixed(2)}`;

  const toggleCampaign = async (campaign: Campaign) => {
    setBusyCampaign(campaign.id);
    try {
      await api.setCampaignStatus(campaign.id, campaign.status === 'ACTIVE');
      await loadCampaigns();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not change that campaign');
    } finally {
      setBusyCampaign(null);
      setActivityKey((key) => key + 1);
    }
  };

  return (
    <>
      <div>
        <PageHeader
          title={
            <span className="inline-flex items-center gap-2">
              Ads
              <HelpButton topic="analytics" />
            </span>
          }
          description="Build, launch and watch campaigns on Meta, Google, TikTok, LinkedIn, Pinterest and Snapchat — yourself or through an AI assistant — within the spend limits you set."
          action={
            platform === 'meta' && accounts.length > 0 && selectedAccount ? (
              <Button variant="primary" icon={<PlusIcon />} onClick={() => setCreating(true)}>
                New campaign
              </Button>
            ) : undefined
          }
        />

        <SegmentedControl
          className="mb-6"
          value={platform}
          onChange={setPlatform}
          options={[
            { value: 'overview', label: 'Overview' },
            { value: 'meta', label: 'Meta' },
            ...platforms.map((row) => ({
              value: row.platform,
              label: (
                <span className="inline-flex items-center gap-1.5">
                  {row.name.replace(/ Ads$/, '')}
                  {row.connected && <span className="h-1.5 w-1.5 rounded-full bg-success" aria-label="connected" />}
                </span>
              ),
            })),
          ]}
        />

        {notice && (
          <Alert tone="success" className="mb-6" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {error && (
          <Alert tone="danger" className="mb-6" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {platform === 'overview' ? (
          <>
            <AdsOverview onOpenPlatform={setPlatform} />
            <AdActivityLog refreshKey={activityKey} />
          </>
        ) : platform !== 'meta' ? (
          platformInfo ? (
            <>
              <PlatformAdsPanel
                info={platformInfo}
                onChanged={() => {
                  loadPlatforms();
                  setActivityKey((key) => key + 1);
                }}
              />
              <SpendLimitsCard defaultCurrency={currency} />
              <AdActivityLog refreshKey={activityKey} />
            </>
          ) : (
            <Loading label="Loading…" />
          )
        ) : loading ? (
          <Loading label="Loading ad accounts…" />
        ) : accounts.length === 0 ? (
          <Card>
            <EmptyState
              title={accountsError ? 'No ad accounts to show' : 'No ad accounts yet'}
              description={
                accountsError ||
                "Connect a Facebook page whose login has access to an ad account, and link that ad account to the app in Meta's Business Settings. Until then there is nothing to report on."
              }
              action={
                <Button
                  icon={<ExternalLinkIcon />}
                  onClick={() =>
                    window.open('https://business.facebook.com/settings/ad-accounts', '_blank')
                  }
                >
                  Open Business Settings
                </Button>
              }
            />
          </Card>
        ) : (
          <>
            <div className="mb-6 flex flex-wrap gap-3">
              <Select
                label="Ad account"
                value={selectedAccount}
                onChange={event => setSelectedAccount(event.target.value)}
                fieldClassName="min-w-[240px]"
              >
                {accounts.map(row => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                    {row.active ? '' : ' (inactive)'}
                  </option>
                ))}
              </Select>

              <Select
                label="Period"
                value={preset}
                onChange={event => setPreset(event.target.value)}
                fieldClassName="w-[170px]"
              >
                {DATE_PRESETS.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>

            <SpendLimitsCard defaultCurrency={currency} />

            <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: 'Spend', value: money(totals.spend) },
                { label: 'Impressions', value: compact(totals.impressions) },
                { label: 'Clicks', value: compact(totals.clicks) },
                {
                  // A cost per click with no clicks is a division by zero, not a zero.
                  label: 'Cost per click',
                  value: totals.clicks > 0 ? money(totals.spend / totals.clicks) : '—',
                },
              ].map(tile => (
                <Card key={tile.label}>
                  <CardBody>
                    <p className="text-[22px] font-semibold text-text">{tile.value}</p>
                    <p className="mt-0.5 text-[12px] text-muted">{tile.label}</p>
                  </CardBody>
                </Card>
              ))}
            </div>

            <Card>
              {loadingCampaigns ? (
                <Loading label="Loading campaigns…" />
              ) : campaigns.length === 0 ? (
                <EmptyState
                  title="No campaigns ran in that period"
                  description="Try a wider period, or build one with New campaign."
                />
              ) : (
                <Table>
                  <THead>
                    <TR>
                      <TH>Campaign · {campaigns.length}</TH>
                      <TH align="right">Spend</TH>
                      <TH align="right">Impressions</TH>
                      <TH align="right">Reach</TH>
                      <TH align="right">Clicks</TH>
                      <TH align="right">CPC</TH>
                      <TH align="right">CTR</TH>
                      <TH align="right">Results</TH>
                      <TH align="right" />
                    </TR>
                  </THead>
                  <TBody>
                    {campaigns.map(campaign => (
                      <TR key={campaign.id}>
                        <TD>
                          <p className="truncate text-[14px] font-medium text-text">
                            {campaign.name}
                          </p>
                          <div className="mt-1 flex items-center gap-2">
                            <Badge tone={campaign.status === 'ACTIVE' ? 'success' : 'neutral'}>
                              {campaign.status.toLowerCase()}
                            </Badge>
                            {campaign.dailyBudget != null && (
                              <span className="text-[12px] text-muted">
                                {money(campaign.dailyBudget)}/day
                              </span>
                            )}
                          </div>
                        </TD>
                        <TD align="right">{money(campaign.spend)}</TD>
                        <TD align="right">{compact(campaign.impressions)}</TD>
                        <TD align="right">{compact(campaign.reach)}</TD>
                        <TD align="right">{compact(campaign.clicks)}</TD>
                        <TD align="right">{campaign.cpc == null ? '—' : money(campaign.cpc)}</TD>
                        <TD align="right">
                          {campaign.ctr == null ? '—' : `${campaign.ctr.toFixed(2)}%`}
                        </TD>
                        <TD align="right">
                          {campaign.results == null ? '—' : compact(campaign.results)}
                        </TD>
                        <TD align="right">
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busyCampaign === campaign.id}
                            onClick={() => toggleCampaign(campaign)}
                            icon={campaign.status === 'ACTIVE' ? <PauseIcon /> : <ResumeIcon />}
                          >
                            {campaign.status === 'ACTIVE' ? 'Pause' : 'Launch'}
                          </Button>
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>

            <AdActivityLog refreshKey={activityKey} />

            <CreateCampaignModal
              open={creating}
              onClose={() => setCreating(false)}
              adAccountId={selectedAccount}
              currency={currency}
              onCreated={() => {
                loadCampaigns();
                setActivityKey((key) => key + 1);
              }}
            />
          </>
        )}
      </div>
    </>
  );
}
