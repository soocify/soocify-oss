'use client';

import React from 'react';
import { cn } from './cn';

export interface TabItem {
  /** Matched against `value`; also what a caller stores. */
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** A count beside the label — pending items, connected channels. */
  count?: number;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
  /** 'brand' picks out the active tab in the brand blue instead of plain text color. */
  tone?: 'default' | 'brand';
}

/**
 * Tabs across a page.
 *
 * Underlined rather than boxed: the tabs sit on the same ground as the content below,
 * which keeps the eye on the content rather than on the navigation.
 *
 * Left and right arrows move between them, which is what anyone using a keyboard expects
 * of a tab strip and what a row of plain buttons does not give.
 */
export function Tabs({ items, value, onChange, className, tone = 'default' }: TabsProps) {
  const move = (direction: 1 | -1) => {
    const index = items.findIndex(item => item.id === value);
    if (index === -1) return;

    // Wraps, so the ends are not dead.
    const next = items[(index + direction + items.length) % items.length];
    onChange(next.id);
  };

  return (
    <div
      role="tablist"
      className={cn('flex items-center gap-6 border-b border-border', className)}
      onKeyDown={event => {
        if (event.key === 'ArrowRight') move(1);
        if (event.key === 'ArrowLeft') move(-1);
      }}
    >
      {items.map(item => {
        const active = item.id === value;

        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            // Only the active tab is in the tab order; the arrows reach the rest.
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            className={cn(
              'relative -mb-px flex items-center gap-2 border-b-2 px-1 pb-3 pt-2 text-sm transition-colors',
              active
                ? tone === 'brand'
                  ? 'border-brand font-medium text-brand'
                  : 'border-text font-medium text-text'
                : 'border-transparent text-muted hover:text-text',
            )}
          >
            {item.icon}
            {item.label}
            {typeof item.count === 'number' && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[11px] font-medium',
                  active ? 'bg-surface-sunken text-text' : 'bg-surface-muted text-muted',
                )}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
