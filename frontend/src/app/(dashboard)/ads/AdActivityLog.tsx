'use client';

import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import api from '@/services/api';
import { Badge, Card, CardHeader, EmptyState, Loading, TBody, TD, TH, THead, TR, Table } from '@/components/ui';

interface AdActionRow {
  id: string;
  action: string;
  outcome: 'ok' | 'blocked' | 'failed';
  objectId: string | null;
  amount: number | null;
  currency: string | null;
  actorType: 'user' | 'api_key';
  actorLabel: string | null;
  message: string | null;
  detail: Record<string, any> | null;
  createdAt: string;
}

const ACTION_NAMES: Record<string, string> = {
  create_campaign: 'Built campaign',
  launch: 'Launched',
  pause: 'Paused',
  update_budget: 'Changed budget',
  boost: 'Boosted post',
  disconnect: 'Disconnected',
};

const OUTCOME_TONE = { ok: 'success', blocked: 'warning', failed: 'danger' } as const;

/** Who did what to the ads, through Soocify — people and AI assistants alike. */
export function AdActivityLog({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<AdActionRow[] | null>(null);

  useEffect(() => {
    api
      .getAdActions(50)
      .then((response) => setRows(response.data as AdActionRow[]))
      .catch(() => setRows([]));
  }, [refreshKey]);

  return (
    <Card className="mt-6">
      <CardHeader title="Ad activity" description="Everything done to your ads through Soocify, and by whom." />
      {rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <EmptyState title="Nothing yet" description="Campaigns built, launched, paused or changed here will be listed." />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>When</TH>
              <TH>Who</TH>
              <TH>What</TH>
              <TH align="right">Per day</TH>
              <TH>Result</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => (
              <TR key={row.id}>
                <TD>{format(new Date(row.createdAt), 'MMM d, h:mm a')}</TD>
                <TD>
                  <span className="text-[13px] text-text">{row.actorLabel || 'Unknown'}</span>
                  {row.actorType === 'api_key' && (
                    <Badge tone="info" className="ml-2">
                      AI / API
                    </Badge>
                  )}
                </TD>
                <TD>
                  <span className="text-[13px] text-text">{ACTION_NAMES[row.action] || row.action}</span>
                  {row.detail?.name && <span className="ml-1 text-[12px] text-muted">· {row.detail.name}</span>}
                </TD>
                <TD align="right">
                  {row.amount === null ? '—' : `${Number(row.amount).toFixed(2)} ${row.currency || ''}`}
                </TD>
                <TD>
                  <Badge tone={OUTCOME_TONE[row.outcome]}>{row.outcome}</Badge>
                  {row.message && row.outcome !== 'ok' && (
                    <p className="mt-1 max-w-[360px] text-[12px] text-muted">{row.message}</p>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}
