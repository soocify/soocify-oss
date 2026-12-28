'use client';

interface TrialStatusBannerProps {
  compact?: boolean;
}

/** No trials in the self-hosted edition, so there is nothing to show. */
export default function TrialStatusBanner(_props: TrialStatusBannerProps) {
  return null;
}
