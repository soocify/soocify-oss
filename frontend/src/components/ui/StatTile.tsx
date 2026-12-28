import React from 'react';
import { cn } from './cn';

/**
 * A headline figure with its label.
 *
 * Every admin screen opens with a row of these, and each one used to be twenty
 * lines of nested Card/Box/Typography repeated four times over. Stating them as
 * data and rendering them here means a page says what its numbers are, not how a
 * tile is built.
 */
export type StatTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

const TONES: Record<StatTone, string> = {
  neutral: 'bg-surface-sunken text-text',
  brand: 'bg-surface-sunken text-brand',
  success: 'bg-success-surface text-success',
  warning: 'bg-warning-surface text-warning',
  danger: 'bg-danger-surface text-danger',
};

export interface StatTileProps {
  label: React.ReactNode;
  value: React.ReactNode;
  /** Under the value: the period it covers, a comparison, a unit. */
  caption?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: StatTone;
  onClick?: () => void;
  className?: string;
}

export function StatTile({
  label,
  value,
  caption,
  icon,
  tone = 'neutral',
  onClick,
  className,
}: StatTileProps) {
  // A tile that does something has to be a button, or it is unreachable by
  // keyboard — the old cards were clickable divs.
  const Tag = onClick ? 'button' : 'div';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-xl border border-border bg-surface p-4 text-left',
        onClick && 'transition-colors hover:border-border-strong hover:bg-surface-muted',
        className,
      )}
    >
      {icon && (
        <span
          className={cn(
            'flex size-10 shrink-0 items-center justify-center rounded-full',
            TONES[tone],
          )}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate text-sm text-text-muted">{label}</span>
        <span className="block text-xl font-bold text-text">{value}</span>
        {caption && <span className="block text-xs text-text-subtle">{caption}</span>}
      </span>
    </Tag>
  );
}

/** The row they sit in. Four across on a wide screen, two on a tablet, one on a phone. */
export function StatGrid({
  children,
  columns = 4,
  className,
}: {
  children: React.ReactNode;
  columns?: 2 | 3 | 4;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid gap-4 sm:grid-cols-2',
        columns === 3 ? 'lg:grid-cols-3' : columns === 4 ? 'lg:grid-cols-4' : '',
        className,
      )}
    >
      {children}
    </div>
  );
}
