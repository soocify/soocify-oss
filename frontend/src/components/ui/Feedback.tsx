'use client';

import React from 'react';
import { cn } from './cn';
import { Skeleton } from './Skeleton';
import { safeImageUrl } from '@/utils/safeUrl';

/**
 * Telling somebody what happened: alerts, spinners, avatars and icon buttons.
 *
 * Grouped because they are the small pieces every page needs and none of them is big
 * enough to deserve a file. What they share is that each replaces something used
 * hundreds of times across the app, so their defaults matter more than their options.
 */

type Tone = 'info' | 'success' | 'warning' | 'danger';

const ALERT_TONES: Record<Tone, string> = {
  info: 'bg-info-surface text-info',
  success: 'bg-success-surface text-success',
  warning: 'bg-warning-surface text-warning',
  danger: 'bg-danger-surface text-danger',
};

export function Alert({
  tone = 'info',
  title,
  onClose,
  action,
  className,
  children,
}: {
  tone?: Tone;
  title?: React.ReactNode;
  /** Shows a dismiss control. Omit for messages that should stay put. */
  onClose?: () => void;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      // Announced when it appears, which is the point of an alert — a message nobody's
      // screen reader mentions may as well not be there.
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex gap-3 rounded-[10px] px-4 py-3 text-[13px]', ALERT_TONES[tone], className)}
    >
      <div className="min-w-0 flex-1 leading-relaxed">
        {title && <p className="font-semibold">{title}</p>}
        {children}
      </div>

      {action}

      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Dismiss"
          className="-mr-1 -mt-0.5 h-6 w-6 shrink-0 rounded-md opacity-60 transition-opacity hover:opacity-100"
        >
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="m6 6 8 8M14 6l-8 8"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
}

/** Sized in `em` so it inherits from whatever it sits in. */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn('h-[1em] w-[1em] animate-spin', className)}
      viewBox="0 0 24 24"
      fill="none"
      role="status"
      aria-label="Loading"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Shimmering placeholder for any panel, modal, or page that has nothing to show yet.
 * Replaces the old circular spinner everywhere `<Loading />` is used so every screen
 * has the same sweeping skeleton stream as the Leads board.
 */
export function Loading({
  label = 'Loading…',
  variant = 'default',
  className,
}: {
  label?: string;
  variant?: 'default' | 'compact' | 'cards' | 'table';
  className?: string;
}) {
  if (variant === 'compact') {
    return (
      <div
        role="status"
        aria-label={label}
        className={cn('w-full space-y-2.5 py-3', className)}
      >
        {[
          { primary: 'w-2/3', secondary: 'w-2/5' },
          { primary: 'w-3/4', secondary: 'w-1/2' },
          { primary: 'w-1/2', secondary: 'w-1/3' },
        ].map((row, idx) => (
          <div key={idx} className="flex items-center gap-3">
            <Skeleton className="h-8 w-8 shrink-0" rounded="full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={`h-3.5 ${row.primary}`} />
              <Skeleton className={`h-3 ${row.secondary}`} />
            </div>
            <Skeleton className="h-5 w-14 shrink-0" rounded="full" />
          </div>
        ))}
        <span className="sr-only">{label}</span>
      </div>
    );
  }

  if (variant === 'cards') {
    return (
      <div
        role="status"
        aria-label={label}
        className={cn('grid w-full gap-4 py-4 sm:grid-cols-2 lg:grid-cols-3', className)}
      >
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-9 w-9 shrink-0" rounded="full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
            <div className="flex justify-between border-t border-border pt-2.5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-12" />
            </div>
          </div>
        ))}
        <span className="sr-only">{label}</span>
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div role="status" aria-label={label} className={cn('w-full space-y-3 py-4', className)}>
        <div className="flex gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-3 flex-1" />
          ))}
        </div>
        {Array.from({ length: 5 }).map((_, row) => (
          <div key={row} className="flex items-center gap-4 border-t border-border pt-3">
            <Skeleton className="h-4 flex-[2]" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-5 w-16 shrink-0" rounded="full" />
          </div>
        ))}
        <span className="sr-only">{label}</span>
      </div>
    );
  }

  const showLabel = label && label !== 'Loading…' && label !== 'Loading...';
  const rows = [
    { name: 'w-2/5', sub: 'w-3/5', pill: 'w-20' },
    { name: 'w-1/3', sub: 'w-4/5', pill: 'w-16' },
    { name: 'w-1/2', sub: 'w-2/3', pill: 'w-24' },
    { name: 'w-2/5', sub: 'w-1/2', pill: 'w-16' },
  ];

  return (
    <div
      role="status"
      aria-label={label}
      className={cn('mx-auto w-full max-w-4xl space-y-4 py-6', className)}
    >
      {showLabel && <p className="text-[13px] text-muted">{label}</p>}
      <div className="divide-y divide-border rounded-xl border border-border bg-surface">
        {rows.map((row, idx) => (
          <div key={idx} className="flex items-center gap-3.5 px-4 py-3.5">
            <Skeleton className="h-9 w-9 shrink-0" rounded="full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className={`h-3.5 ${row.name}`} />
              <Skeleton className={`h-3 ${row.sub}`} />
            </div>
            <Skeleton className={`hidden h-6 shrink-0 sm:block ${row.pill}`} rounded="full" />
          </div>
        ))}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

/**
 * A person or account.
 *
 * Falls back to initials rather than a broken image icon, and the colour is derived from
 * the name so the same person is the same colour everywhere without storing anything.
 */
export function Avatar({
  src,
  name,
  size = 32,
  className,
}: {
  src?: string | null;
  name?: string | null;
  size?: number;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = React.useState(false);

  React.useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const safeSrc = safeImageUrl(src);
  const showImage = Boolean(safeSrc) && !imgFailed;

  const initials = (name || '?')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]?.toUpperCase())
    .join('');

  const hue = [...(name || '')].reduce((total, char) => total + char.charCodeAt(0), 0) % 360;

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-medium text-white',
        className,
      )}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, size * 0.4),
        background: showImage ? undefined : `hsl(${hue} 45% 45%)`,
      }}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={safeSrc}
          alt={name || ''}
          // Google profile photos refuse some referrers; none is needed to show them.
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        initials
      )}
    </span>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      // Required rather than optional: an icon-only control with no name is a mystery to
      // anyone not looking at it.
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-muted transition-colors',
        'hover:bg-surface-muted hover:text-text disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
