'use client';

import { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Loading,
  Modal,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tooltip,
} from '@/components/ui';
import api from '@/services/api';

interface SyncRun {
  id: string;
  createdAt: string;
  trigger: 'manual' | 'scheduled';
  status: 'success' | 'failed' | 'skipped_no_credits' | 'partial';
  days: number;
  postsFound: number;
  creditsCharged: string;
  durationMs: number | null;
  error: string | null;
}

interface Props {
  competitor: { id: string; handle: string; displayName: string | null } | null;
  onClose: () => void;
}

const STATUS: Record<
  SyncRun['status'],
  { label: string; tone: 'success' | 'danger' | 'warning' }
> = {
  success: { label: 'Success', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped_no_credits: { label: 'No credits', tone: 'warning' },
  // Broke partway, but kept and charged for what it did fetch.
  partial: { label: 'Partial', tone: 'warning' },
};

/**
 * What every refresh of one competitor did, cost, and whether it worked.
 *
 * Failures are listed alongside successes on purpose. The question this answers is
 * usually "why has this row stopped moving", and a success-only list cannot answer it.
 */
export default function SyncHistoryDialog({ competitor, onClose }: Props) {
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!competitor) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    api
      .getCompetitorRuns(competitor.id, 25)
      .then((response) => {
        if (!cancelled) setRuns(response.data ?? []);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.response?.data?.message || 'Could not load the history');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [competitor]);

  if (!competitor) return null;

  const totalSpent = runs.reduce((sum, run) => sum + Number(run.creditsCharged || 0), 0);
  const totalPosts = runs.reduce((sum, run) => sum + run.postsFound, 0);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Refresh history"
      description={`${competitor.displayName || competitor.handle}${
        runs.length > 0
          ? ` · ${totalPosts} posts fetched across ${runs.length} runs · $${totalSpent.toFixed(2)}`
          : ''
      }`}
    >
      {loading && <Loading label="Loading history…" />}

      {error && <Alert tone="danger">{error}</Alert>}

      {!loading && !error && runs.length === 0 && (
        <Alert tone="info">
          This competitor has not been refreshed yet. Use the refresh button on its row, or set
          up a daily schedule.
        </Alert>
      )}

      {!loading && runs.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH>When</TH>
                <TH>Trigger</TH>
                <TH>Result</TH>
                <TH align="right">Posts</TH>
                <TH align="right">Window</TH>
                <TH align="right">Took</TH>
                <TH align="right">Cost</TH>
              </TR>
            </THead>
            <TBody>
              {runs.map((run) => (
                <TR key={run.id}>
                  <TD>{new Date(run.createdAt).toLocaleString()}</TD>
                  <TD>
                    <span className="text-text-muted">
                      {run.trigger === 'scheduled' ? 'Scheduled' : 'Manual'}
                    </span>
                  </TD>
                  <TD>
                    {/* The failure reason is the useful part, so it is on the badge
                        rather than hidden in a log somewhere. */}
                    <Tooltip title={run.error || ''}>
                      <Badge tone={STATUS[run.status]?.tone ?? 'neutral'}>
                        {STATUS[run.status]?.label ?? run.status}
                      </Badge>
                    </Tooltip>
                  </TD>
                  <TD align="right">{run.postsFound}</TD>
                  <TD align="right">{run.days}d</TD>
                  <TD align="right">
                    {run.durationMs ? `${Math.round(run.durationMs / 1000)}s` : '—'}
                  </TD>
                  <TD align="right">${Number(run.creditsCharged).toFixed(2)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </Modal>
  );
}
