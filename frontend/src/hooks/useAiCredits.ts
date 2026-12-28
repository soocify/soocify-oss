'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import type { AiCreditBalance } from '@/components/ai/BuyAiCreditsModal';
import { LIVE_KEYS, LIVE_QUERY_OPTIONS, readLive, writeLive } from '@/lib/liveQueries';

export const AI_CREDITS_KEY = LIVE_KEYS.aiCredits;
export const CREDIT_BALANCE_KEY = LIVE_KEYS.creditBalance;

/**
 * Shared, cached credit queries. One request however many components ask; kept
 * until the server pushes `org:changed` for credits, or this tab dispatches
 * `ai-credits-updated` after spending or buying.
 */
export function useAiCredits(enabled = true) {
  return useQuery(AI_CREDITS_KEY, async () => (await api.fetchAiCredits()).data, {
    ...LIVE_QUERY_OPTIONS,
    enabled,
    retry: false,
    initialData: () => readLive<any>(AI_CREDITS_KEY),
    onSuccess: (body: any) => writeLive(AI_CREDITS_KEY, body),
    // The body is sometimes wrapped in { data }.
    select: (body: any): AiCreditBalance | null => body?.data ?? body ?? null,
  });
}

/** Platform credits do not exist in the self-hosted edition: always none. */
export function useCreditBalance(_enabled = true) {
  return useQuery(CREDIT_BALANCE_KEY, async () => null, { enabled: false, initialData: null });
}

/** Media storage used and allowance (`/media/storage`). */
export function useStorageUsage(enabled = true) {
  return useQuery(LIVE_KEYS.storage, async () => (await api.fetchMediaStorageUsage()).data ?? null, {
    ...LIVE_QUERY_OPTIONS,
    enabled,
    retry: false,
    initialData: () => readLive<any>(LIVE_KEYS.storage),
    onSuccess: (data: any) => writeLive(LIVE_KEYS.storage, data),
  });
}

/**
 * Turns the `ai-credits-updated` window event into one invalidation of both
 * credit queries. Mounted once (in RealtimeProvider), so one event is one refetch.
 */
export function useCreditsRefreshListener() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const onUpdated = () => {
      queryClient.invalidateQueries(AI_CREDITS_KEY);
      queryClient.invalidateQueries(CREDIT_BALANCE_KEY);
    };
    window.addEventListener('ai-credits-updated', onUpdated);
    return () => window.removeEventListener('ai-credits-updated', onUpdated);
  }, [queryClient]);
}
