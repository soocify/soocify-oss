'use client';

import React, { useState } from 'react';
import { AutoAwesome as SparkleIcon } from '@/components/icons';
import { useQueryClient } from '@tanstack/react-query';
import { AI_CREDITS_KEY, useAiCredits } from '@/hooks/useAiCredits';
import { BuyAiCreditsModal, type AiCreditBalance } from './BuyAiCreditsModal';

/**
 * Compact header pill showing the workspace's live AI credit balance.
 * Clicking opens the Buy AI Credits modal to convert platform credits into AI credits.
 */
export function AiCreditsPill() {
  // Shared with the sidebar: one cached request, refreshed on `ai-credits-updated`.
  const queryClient = useQueryClient();
  const balance: AiCreditBalance | null = useAiCredits().data ?? null;
  const [open, setOpen] = useState(false);

  if (!balance) return null;

  const isLow = !balance.unlimited && balance.totalAvailable <= 5;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="AI credits — click to view breakdown or buy more with platform credits"
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
          isLow
            ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
            : 'border-brand/30 bg-brand/10 text-brand hover:bg-brand/15'
        }`}
      >
        <SparkleIcon sx={{ fontSize: 14 }} />
        <span>
          {balance.unlimited ? 'Unlimited AI' : `${balance.totalAvailable.toLocaleString()} AI`}
        </span>
      </button>

      <BuyAiCreditsModal
        open={open}
        onClose={() => setOpen(false)}
        balance={balance}
        onPurchased={(updated) => {
          queryClient.setQueryData(AI_CREDITS_KEY, updated);
          window.dispatchEvent(new Event('ai-credits-updated'));
        }}
      />
    </>
  );
}
