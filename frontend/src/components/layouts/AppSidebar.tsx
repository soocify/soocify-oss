'use client';

import React from 'react';
import { cn } from '@/components/ui/cn';
import { Avatar, Badge } from '@/components/ui';

export interface SidebarItem {
  /** Matched against `activePath` to decide what is current. */
  path: string;
  label: string;
  icon?: React.ReactNode;
  /** Small label on the right — "New", or a count. */
  tag?: string;
  /** Reachable by this role. A locked item is shown, not hidden. */
  locked?: boolean;
  /** Indented under the item above, the way a channel's own pages are. */
  nested?: boolean;
}

export interface SidebarSection {
  /** Quiet heading above the group. Omit for the first, unlabelled group. */
  label?: string;
  items: SidebarItem[];
  /** Drawn after the group — the channel connect row, for instance. */
  footer?: React.ReactNode;
}

export interface AppSidebarProps {
  sections: SidebarSection[];
  activePath: string;
  onNavigate: (path: string) => void;
  /** The one action the sidebar exists to offer. */
  primaryAction?: { label: string; onClick: () => void };
  brand?: React.ReactNode;
  /** Progress, trial state — anything that belongs above the account row. */
  notice?: React.ReactNode;
  account?: { name: string; caption?: string; avatarUrl?: string | null; onClick?: () => void };
  className?: string;
}

/**
 * The application's left-hand navigation.
 *
 * Sits on a slightly tinted ground with no borders between items: the tint separates it
 * from the content, so nothing inside it needs a line of its own. That is what keeps a
 * long list of pages from reading as a stack of boxes.
 *
 * Locked entries are shown rather than hidden. Someone who cannot open Analytics should
 * be able to see that Analytics exists and ask for it — a menu that silently omits it
 * leaves them unable to tell a missing feature from a missing permission.
 */
export function AppSidebar({
  sections,
  activePath,
  onNavigate,
  primaryAction,
  brand,
  notice,
  account,
  className,
}: AppSidebarProps) {
  return (
    <aside
      className={cn(
        'flex h-full w-64 shrink-0 flex-col border-r border-border bg-surface-muted',
        className,
      )}
    >
      {brand && <div className="px-4 pb-2 pt-4">{brand}</div>}

      {primaryAction && (
        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={primaryAction.onClick}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-accent text-[14px] font-medium text-accent-text transition-colors hover:bg-accent-hover"
          >
            <PlusIcon />
            {primaryAction.label}
          </button>
        </div>
      )}

      {/* The list scrolls; the account row below stays put. */}
      <nav className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {sections.map((section, index) => (
          <div key={section.label ?? `section-${index}`} className={index > 0 ? 'mt-5' : undefined}>
            {section.label && (
              <p className="mb-1 px-3 text-[12px] font-medium text-subtle">{section.label}</p>
            )}

            <ul className="flex flex-col gap-0.5">
              {section.items.map(item => (
                <li key={item.path || item.label}>
                  <SidebarLink
                    item={item}
                    active={isActive(activePath, item.path)}
                    onClick={() => !item.locked && onNavigate(item.path)}
                  />
                </li>
              ))}
            </ul>

            {section.footer && <div className="mt-2 px-3">{section.footer}</div>}
          </div>
        ))}
      </nav>

      {notice && <div className="px-3 pb-2">{notice}</div>}

      {account && (
        <button
          type="button"
          onClick={account.onClick}
          className="flex items-center gap-2.5 border-t border-border px-4 py-3 text-left transition-colors hover:bg-surface-sunken"
        >
          <Avatar name={account.name} src={account.avatarUrl} size={30} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-text">{account.name}</span>
            {account.caption && (
              <span className="block truncate text-[12px] text-muted">{account.caption}</span>
            )}
          </span>
        </button>
      )}
    </aside>
  );
}

/**
 * Whether an item is the page being looked at.
 *
 * Prefix-matched so a detail page keeps its parent highlighted — someone on
 * /posts/123/edit is still in Posts, and a menu that loses its highlight there feels
 * broken. Guarded so /post does not light up /posts.
 */
function isActive(current: string, path: string): boolean {
  if (!path) return false;
  return current === path || current.startsWith(`${path}/`);
}

function SidebarLink({
  item,
  active,
  onClick,
}: {
  item: SidebarItem;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={item.locked}
      aria-current={active ? 'page' : undefined}
      title={item.locked ? `You do not have access to ${item.label}` : undefined}
      className={cn(
        'group flex h-9 w-full items-center gap-2.5 rounded-[8px] px-3 text-[14px] transition-colors',
        item.nested && 'ml-3 w-[calc(100%-0.75rem)]',
        active
          ? 'bg-surface-sunken font-medium text-text'
          : 'text-muted hover:bg-surface-sunken/60 hover:text-text',
        item.locked && 'cursor-not-allowed opacity-45 hover:bg-transparent hover:text-muted',
      )}
    >
      {item.icon && <span className="flex h-[18px] w-[18px] items-center justify-center">{item.icon}</span>}

      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>

      {item.locked ? (
        <LockIcon />
      ) : (
        item.tag && (
          <Badge tone="info" className="px-1.5 py-0 text-[11px]">
            {item.tag}
          </Badge>
        )
      )}
    </button>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
      <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      <rect x="4.5" y="8.5" width="11" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 8.5V6.5a3 3 0 0 1 6 0v2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
