'use client';

import React from 'react';
import { cn } from './cn';

/**
 * A choice between a few mutually exclusive options, shown side by side.
 *
 * For two to four options where seeing all of them matters — a period, a view, a
 * billing cycle. Beyond that a Select is kinder than a row of shrinking buttons.
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: React.ReactNode }>;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={cn('inline-flex rounded-[10px] border border-border bg-surface p-0.5', className)}
    >
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-[8px] font-medium transition-colors',
              size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[13px]',
              active ? 'bg-surface-sunken text-text' : 'text-muted hover:text-text',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** A box that is ticked, for choices that are not mutually exclusive. */
export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label
      className={cn(
        'inline-flex cursor-pointer items-center gap-2 text-[14px] text-text',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={event => onChange(event.target.checked)}
        className="h-4 w-4 rounded-[4px] border-border accent-accent"
      />
      {label && <span>{label}</span>}
    </label>
  );
}

/**
 * How far along something is.
 *
 * `tone` rather than a colour, so a bar that means "nearly out of credits" can say
 * so without every call site restating the same red.
 */
export function ProgressBar({
  value,
  tone = 'accent',
  className,
}: {
  /** 0–100. Clamped, because a computed percentage can exceed either end. */
  value: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
  className?: string;
}) {
  const tones: Record<string, string> = {
    accent: 'bg-accent',
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
  };

  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken', className)}>
      <div
        className={cn('h-full rounded-full transition-[width]', tones[tone])}
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}

/**
 * Page numbers.
 *
 * Shows a window around the current page rather than every page: a table with
 * ninety pages is not helped by ninety buttons.
 */
export function Pagination({
  page,
  pageCount,
  onChange,
  className,
}: {
  /** Zero-based, matching how the tables that use it slice their rows. */
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  className?: string;
}) {
  if (pageCount <= 1) return null;

  const window = 2;
  const pages: number[] = [];
  for (let index = 0; index < pageCount; index += 1) {
    if (index === 0 || index === pageCount - 1 || Math.abs(index - page) <= window) {
      pages.push(index);
    }
  }

  return (
    <div className={cn('flex items-center justify-center gap-1', className)}>
      <PageButton disabled={page === 0} onClick={() => onChange(page - 1)}>
        ‹
      </PageButton>

      {pages.map((index, position) => (
        <React.Fragment key={index}>
          {position > 0 && index - pages[position - 1] > 1 && (
            <span className="px-1 text-[13px] text-subtle">…</span>
          )}
          <PageButton active={index === page} onClick={() => onChange(index)}>
            {index + 1}
          </PageButton>
        </React.Fragment>
      ))}

      <PageButton disabled={page >= pageCount - 1} onClick={() => onChange(page + 1)}>
        ›
      </PageButton>
    </div>
  );
}

function PageButton({
  children,
  onClick,
  active,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        // A border on every button (transparent until active) so the active outline
        // does not change the button's size and nudge its neighbours.
        'h-8 min-w-8 rounded-lg border px-2 text-[13px] font-medium transition-colors',
        active
          ? 'border-accent font-semibold text-brand'
          : 'border-transparent text-muted hover:bg-surface-muted hover:text-text',
        disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent',
      )}
    >
      {children}
    </button>
  );
}
