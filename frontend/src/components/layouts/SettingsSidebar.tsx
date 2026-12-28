'use client';

import React from 'react';
import { cn } from '@/components/ui/cn';

export interface SettingsNavItem {
  /** Panel key when the entry switches panels, or a marker when it navigates. */
  key: string;
  label: string;
  icon?: React.ReactNode;
  /** Present when the entry leaves Settings for a page of its own. */
  path?: string;
  badge?: string;
}

export interface SettingsNavGroup {
  heading: string;
  items: SettingsNavItem[];
}

/**
 * The sidebar while Settings is open.
 *
 * It replaces the app navigation rather than sitting beside it: settings is a place
 * you go into and come back out of, and showing both rails at once leaves two
 * competing lists on screen. The back arrow is the way out, which is why it is the
 * first thing in the panel.
 *
 * Styling is deliberately the same surface, radius and states as DashboardSidebar —
 * this reads as the same sidebar showing different contents, not a second one.
 */
export default function SettingsSidebar({
  groups,
  activeKey,
  onSelect,
  onNavigate,
  onBack,
}: {
  groups: SettingsNavGroup[];
  activeKey: string;
  onSelect: (key: string) => void;
  onNavigate: (path: string) => void;
  onBack: () => void;
}) {
  return (
    <div className="flex h-full flex-col bg-surface-muted">
      <div className="flex items-center gap-2 px-3 pb-2 pt-4">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the app"
          className="flex h-8 w-8 items-center justify-center rounded-[8px] text-muted transition-colors hover:bg-surface-sunken hover:text-text"
        >
          <BackIcon />
        </button>
        <span className="flex-1 truncate text-[17px] font-extrabold tracking-[-0.02em] text-text">
          Settings
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {groups.map(group => (
          <div key={group.heading} className="mt-4 first:mt-2">
            <p className="mb-1 px-3 text-[12px] font-semibold text-subtle">{group.heading}</p>

            <ul className="flex flex-col gap-0.5">
              {group.items.map(item => {
                const active = !item.path && item.key === activeKey;

                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => (item.path ? onNavigate(item.path) : onSelect(item.key))}
                      className={cn(
                        'flex h-[38px] w-full items-center gap-2.5 rounded-[8px] px-3 text-[14px] transition-colors',
                        active
                          ? 'bg-surface-sunken font-semibold text-text'
                          : 'font-medium text-muted hover:bg-surface-sunken/60 hover:text-text',
                      )}
                    >
                      {item.icon && (
                        <span
                          className={cn(
                            'flex h-5 w-5 shrink-0 items-center justify-center [&_svg]:h-5 [&_svg]:w-5',
                            active ? 'text-brand' : 'text-subtle',
                          )}
                        >
                          {item.icon}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                      {item.badge && (
                        <span className="rounded-full bg-surface-sunken px-1.5 py-0.5 text-[11px] font-semibold text-muted">
                          {item.badge}
                        </span>
                      )}
                      {item.path && <ExternalIcon />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden>
      <path
        d="M12 5l-5 5 5 5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ExternalIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4 shrink-0 text-subtle" aria-hidden>
      <path
        d="M8 5l5 5-5 5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
