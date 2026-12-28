'use client';

import React from 'react';
import {
  Edit as DraftIcon,
  Schedule as ScheduledIcon,
  CheckCircle as PublishedIcon,
  HourglassEmpty as PendingIcon,
  ErrorOutline as FailedIcon,
  Cancel as RejectedIcon,
} from '@/components/icons';
import { Avatar, Badge, IconButton } from './index';
import { cn } from './cn';
import { capitalize } from '@/config/marketplaceStatus';

export interface PostSummary {
  id: string;
  title?: string | null;
  content?: string | null;
  status?: string | null;
  contentType?: string | null;
  mediaUrls?: string[] | null;
  hashtags?: string[] | null;
  createdAt?: string | null;
  publishedAt?: string | null;
  scheduledFor?: string | null;
  platforms?: { platform?: string; socialAccount?: { platform?: string; accountName?: string } }[];
  analytics?: { likes?: number; comments?: number; shares?: number; impressions?: number } | null;
}

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  draft: 'neutral',
  scheduled: 'info',
  published: 'success',
  pending_approval: 'warning',
  failed: 'danger',
  rejected: 'danger',
};

const STATUS_ICON: Record<string, React.ReactNode> = {
  draft: <DraftIcon fontSize="small" />,
  scheduled: <ScheduledIcon fontSize="small" />,
  published: <PublishedIcon fontSize="small" />,
  pending_approval: <PendingIcon fontSize="small" />,
  failed: <FailedIcon fontSize="small" />,
  rejected: <RejectedIcon fontSize="small" />,
};

/**
 * One post, as it appears in a list.
 *
 * The shape follows what someone scanning a feed actually needs: which accounts it went
 * to, what it says, the picture, and how it did — in that order, because the first two
 * identify it and the last is why they came.
 *
 * Engagement is only shown once there is some. A row of zeroes on a post published five
 * minutes ago reads as failure rather than as "too early to tell".
 */
export function PostCard({
  post,
  onOpen,
  actions,
  className,
}: {
  post: PostSummary;
  onOpen?: () => void;
  actions?: React.ReactNode;
  className?: string;
}) {
  const status = (post.status || 'draft').toLowerCase();
  const media = post.mediaUrls?.[0];
  const isVideo = media ? /\.(mp4|mov|webm|m4v)(\?|$)/i.test(media) : false;

  const accounts = (post.platforms || [])
    .map(entry => entry.socialAccount?.accountName || entry.socialAccount?.platform || entry.platform)
    .filter(Boolean) as string[];

  const when = post.publishedAt || post.scheduledFor || post.createdAt;

  const engagement = post.analytics;
  const hasEngagement =
    engagement &&
    (engagement.likes || engagement.comments || engagement.shares || engagement.impressions);

  return (
    <article
      className={cn(
        'rounded-[14px] border border-border bg-surface transition-colors',
        onOpen && 'cursor-pointer hover:border-border-strong',
        className,
      )}
      onClick={onOpen}
    >
      <div className="flex items-start gap-3 px-4 pt-4">
        <Avatar name={accounts[0] || 'Post'} size={28} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold text-text">
              {accounts[0] || 'Unassigned'}
            </span>
            {accounts.length > 1 && (
              <span className="text-[12px] text-muted">+{accounts.length - 1} more</span>
            )}
            <Badge tone={STATUS_TONE[status] ?? 'neutral'}>
              {STATUS_ICON[status]}
              {capitalize(status.replace(/_/g, ' '))}
            </Badge>
          </div>

          {when && (
            <p className="mt-0.5 text-[12px] text-subtle">
              {new Date(when).toLocaleString([], {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                hour: 'numeric',
                minute: '2-digit',
              })}
            </p>
          )}
        </div>

        {actions && <div onClick={event => event.stopPropagation()}>{actions}</div>}
      </div>

      <div className="flex gap-4 px-4 py-3">
        <div className="min-w-0 flex-1">
          {post.title && (
            <p className="mb-1 text-[14px] font-medium text-text">{post.title}</p>
          )}
          <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted line-clamp-4">
            {post.content}
          </p>

          {post.hashtags && post.hashtags.length > 0 && (
            <p className="mt-2 text-[12px] text-brand">
              {post.hashtags.map(tag => `#${String(tag).replace(/^#/, '')}`).join(' ')}
            </p>
          )}
        </div>

        {media && (
          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-[10px] bg-surface-sunken">
            {isVideo ? (
              <>
                <video src={media} className="h-full w-full object-cover" muted playsInline />
                <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white">
                  <svg viewBox="0 0 24 24" fill="currentColor" className="h-7 w-7">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </span>
              </>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={media} alt="" className="h-full w-full object-cover" />
            )}
          </div>
        )}
      </div>

      {hasEngagement && (
        <div className="flex flex-wrap gap-6 border-t border-border px-4 py-2.5 text-[12px] text-muted">
          <Metric label="Likes" value={engagement?.likes} />
          <Metric label="Comments" value={engagement?.comments} />
          <Metric label="Shares" value={engagement?.shares} />
          <Metric label="Impressions" value={engagement?.impressions} />
        </div>
      )}
    </article>
  );
}

function Metric({ label, value }: { label: string; value?: number }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="font-semibold text-text">{(value ?? 0).toLocaleString()}</span>
      {label}
    </span>
  );
}
