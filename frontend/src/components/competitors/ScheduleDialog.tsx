'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select, SettingRow, Switch } from '@/components/ui';
import api from '@/services/api';

interface Props {
  competitor: {
    id: string;
    handle: string;
    displayName: string | null;
    autoSyncEnabled?: boolean;
    autoSyncAt?: string | null;
    autoSyncDays?: number;
    autoSyncIntervalDays?: number;
  };
  /** The organization's timezone, so the time on screen is the time that runs. */
  timezone?: string;
  onClose: (changed: boolean) => void;
}

/** Windows offered for an automatic run. Wider windows read more posts and cost more. */
const WINDOWS = [7, 14, 30, 60, 90, 180, 365];

/**
 * How often it runs. Matching the interval to how often the competitor actually posts is
 * the main lever on what tracking costs — a Page posting twice a month returns the same
 * rows whether it is read daily or weekly.
 */
const FREQUENCIES = [
  { value: 1, label: 'Every day' },
  { value: 2, label: 'Every 2 days' },
  { value: 3, label: 'Every 3 days' },
  { value: 7, label: 'Every week' },
  { value: 14, label: 'Every 2 weeks' },
  { value: 30, label: 'Every month' },
];

export default function ScheduleDialog({ competitor, timezone, onClose }: Props) {
  const [enabled, setEnabled] = useState(competitor.autoSyncEnabled ?? false);
  const [at, setAt] = useState(competitor.autoSyncAt || '05:00');
  const [days, setDays] = useState(competitor.autoSyncDays ?? 30);
  const [intervalDays, setIntervalDays] = useState(competitor.autoSyncIntervalDays ?? 1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(competitor.autoSyncEnabled ?? false);
    setAt(competitor.autoSyncAt || '05:00');
    setDays(competitor.autoSyncDays ?? 30);
    setIntervalDays(competitor.autoSyncIntervalDays ?? 1);
  }, [competitor]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);

    try {
      await api.setCompetitorSchedule(competitor.id, { enabled, at, days, intervalDays });
      onClose(true);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save the schedule');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => onClose(false)}
      size="sm"
      title="Automatic refresh"
      description={competitor.displayName || competitor.handle}
      footer={
        <>
          <Button variant="secondary" onClick={() => onClose(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <SettingRow
        title="Refresh this competitor automatically"
        control={
          <Switch
            checked={enabled}
            onChange={setEnabled}
            label="Refresh this competitor automatically"
          />
        }
      />

      <div className="mt-4 space-y-4">
        <Select
          label="How often"
          value={String(intervalDays)}
          disabled={!enabled}
          onChange={(e) => setIntervalDays(Number(e.target.value))}
        >
          {FREQUENCIES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>

        <div className="flex gap-3">
          <Input
            label="At"
            type="time"
            step={1800}
            value={at}
            disabled={!enabled}
            onChange={(e) => setAt(e.target.value)}
            className="flex-1"
          />

          <Select
            label="Window"
            value={WINDOWS.includes(days) ? String(days) : 'custom'}
            disabled={!enabled}
            onChange={(e) => {
              const value = e.target.value;
              // 'custom' keeps whatever is in the field and reveals the number input
              // rather than overwriting the value the user already typed.
              if (value !== 'custom') setDays(Number(value));
              else if (WINDOWS.includes(days)) setDays(days + 1);
            }}
            className="flex-1"
          >
            {WINDOWS.map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
            <option value="custom">Custom…</option>
          </Select>
        </div>

        {!WINDOWS.includes(days) && (
          <Input
            label="Days to read"
            type="number"
            min={1}
            max={365}
            disabled={!enabled}
            value={days}
            onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
            hint="Between 1 and 365. Each run reads this far back, and longer windows cost more."
          />
        )}

        <p className="text-xs text-text-muted">
          {timezone ? `Times are in ${timezone}. ` : ''}
          Runs are scheduled to the nearest half hour, counted from the previous run.
        </p>

        {/* The cost is the reason this is opt-in, so it is said here rather than buried
            in billing after the fact. */}
        <Alert tone="info">
          Each refresh costs credits based on how many posts it reads — a wider window reads
          more. You can always refresh by hand instead.
        </Alert>

        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
