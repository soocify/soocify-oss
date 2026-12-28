'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import { connectSocket, getSocket } from '@/services/socket';
import { Tooltip } from '@/components/ui';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

interface Delivery {
  platform: string;
  delivery: 'webhook' | 'polling';
  intervalMinutes: number | null;
  lastCheckedAt: string | null;
}

function ago(iso: string | null, now: number): string {
  if (!iso) return 'not checked yet';
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'checked just now';
  if (minutes < 60) return `checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `checked ${hours} h ago`;
}

/**
 * How fast each connected platform reaches the inbox.
 *
 * Without it, a message on TikTok that takes two minutes to appear while one on
 * Instagram is instant reads as Soocify being broken. Saying which platforms are
 * live and which are checked on a timer (and when last) answers that up front.
 */
export function InboxDeliveryStatus() {
  const [rows, setRows] = useState<Delivery[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getInboxDelivery()
        .then((response) => !cancelled && setRows(response.data || []))
        .catch(() => undefined);
    };
    load();

    // Updates arrive over the realtime socket rather than by polling: the server
    // pushes `inbox:checked` after every check, and a reconnect reloads in case a
    // push was missed while offline.
    const onChecked = (payload: { platform?: string; checkedAt?: string }) => {
      if (!payload?.platform || !payload.checkedAt) return;
      setRows((current) =>
        current.map((row) =>
          row.platform === payload.platform ? { ...row, lastCheckedAt: payload.checkedAt! } : row,
        ),
      );
      setNow(Date.now());
    };
    const onOrgChanged = (payload: { resources?: string[] }) => {
      if (payload?.resources?.some((r) => /social|account|inbox|settings/i.test(r))) load();
    };
    const socket = getSocket() ?? connectSocket();
    socket?.on('inbox:checked', onChecked);
    socket?.on('org:changed', onOrgChanged);
    socket?.io.on('reconnect', load);

    // Only moves the "N min ago" wording along; no network.
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      cancelled = true;
      socket?.off('inbox:checked', onChecked);
      socket?.off('org:changed', onOrgChanged);
      socket?.io.off('reconnect', load);
      clearInterval(tick);
    };
  }, []);

  if (!rows.length) return null;

  const live = rows.filter((r) => r.delivery === 'webhook');
  const timed = rows.filter((r) => r.delivery === 'polling');

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-muted">
      {live.length > 0 && (
        <span className="inline-flex items-center gap-2">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          <span className="font-medium text-text">Live</span>
          {live.map((row) => (
            <Tooltip key={row.platform} title={`${getPlatformName(row.platform)}: new comments and messages arrive within seconds`}>
              <span className="inline-flex items-center">
                <PlatformIcon platform={row.platform} sx={{ fontSize: 16, color: getPlatformColor(row.platform) }} />
              </span>
            </Tooltip>
          ))}
        </span>
      )}
      {timed.map((row) => (
        <Tooltip
          key={row.platform}
          title={`${getPlatformName(row.platform)} has no instant notifications for comments and messages here, so Soocify checks it every ${row.intervalMinutes} minutes. Sync now checks straight away.`}
        >
          <span className="inline-flex items-center gap-1.5">
            <PlatformIcon platform={row.platform} sx={{ fontSize: 16, color: getPlatformColor(row.platform) }} />
            Every {row.intervalMinutes} min · {ago(row.lastCheckedAt, now)}
          </span>
        </Tooltip>
      ))}
    </div>
  );
}
