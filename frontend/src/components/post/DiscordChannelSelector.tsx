'use client';

import React, { useEffect, useState } from 'react';
import { Select, Spinner } from '@/components/ui';
import api from '@/services/api';

interface Channel {
  id: string;
  name: string;
  kind: 'text' | 'announcement';
  isDefault: boolean;
}

interface Props {
  accountId: string;
  accountName?: string;
  /** '' means the server's default channel. */
  value: string;
  onChange: (channelId: string) => void;
  className?: string;
}

/** Which channel of a connected Discord server a post goes to. */
export function DiscordChannelSelector({ accountId, accountName, value, onChange, className = 'mb-4' }: Props) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getDiscordChannels(accountId)
      .then((res) => !cancelled && setChannels(res.data || []))
      .catch((err: any) => !cancelled && setError(err?.response?.data?.message || 'Could not load channels.'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const fallback = channels.find((c) => c.isDefault);

  return (
    <div className={className}>
      <Select
        label={`Discord channel${accountName ? ` · ${accountName}` : ''}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={loading}
        error={error}
        hint={
          channels.find((c) => c.id === (value || fallback?.id))?.kind === 'announcement'
            ? 'Announcement channel: servers that follow it get the post too.'
            : undefined
        }
      >
        <option value="">{fallback ? `Default (#${fallback.name})` : 'Default channel'}</option>
        {channels.map((c) => (
          <option key={c.id} value={c.id}>
            {c.kind === 'announcement' ? '📢 ' : '# '}
            {c.name}
          </option>
        ))}
      </Select>
      {loading && (
        <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
          <Spinner className="h-3 w-3" /> Loading channels…
        </div>
      )}
    </div>
  );
}
