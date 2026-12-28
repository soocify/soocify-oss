'use client';

import React from 'react';
import { DiscordIcon } from '@/components/icons/PlatformIcons';
import { DISCORD_INVITE_URL } from '@/config/community';
import Link from 'next/link';
import { cn } from '@/components/ui/cn';

export interface NavItem {
  text: string;
  path: string;
  icon: React.ReactNode | null;
  badge?: number;
}

export interface ConnectedAccount {
  id: string;
  platform: string;
  accountName: string;
  profileImageUrl?: string;
  clientId?: string | null;
  /**
   * Connected, but beyond what the current plan covers — shown greyed rather than
   * hidden, because it is still the customer's channel and hiding it would just
   * look like it had been deleted. Decided by the server.
   */
  isOverPlanLimit?: boolean;
  /** The platform refused its login: flagged on the row so it is seen everywhere. */
  needsReconnect?: boolean;
}

export interface SidebarClient {
  id: string;
  name: string;
  companyName?: string;
  logoUrl?: string | null;
  isActive?: boolean;
  accounts: ConnectedAccount[];
}

export interface DashboardSidebarProps {
  activePath: string;
  groups: { primary: NavItem[]; content: NavItem[]; manage: NavItem[]; marketplace?: NavItem[] };
  /** Given a path, whether this role may open it. */
  isLocked: (item: NavItem) => boolean;
  onNavigate: (path: string) => void;

  trialDays?: number | null;
  currentClient?: string | null;
  onClearClient?: () => void;

  isAgency?: boolean;
  clients?: SidebarClient[];
  clientsLoading?: boolean;

  storage?: {
    usedBytes: number;
    limitGb: number;
    limitBytes: number;
    remainingBytes: number;
    percentage: number;
  } | null;

  credits?: {
    aiAvailable: number;
    aiMonthlyAllowance: number;
    aiMonthlyRemaining: number;
    aiPurchased: number;
    aiUnlimited: boolean;
    platformBalance: number;
  } | null;
  onBuyAiCredits?: () => void;

  accounts: ConnectedAccount[];
  /** True until the first list arrives, so an empty list is not read as "nothing connected". */
  accountsLoading?: boolean;
  unconnectedPlatforms: string[];
  renderPlatformIcon: (platform: string, size: number) => React.ReactNode;
  platformName: (platform: string) => string;

  account: { name: string; caption?: string };
  onAccountClick: (event: React.MouseEvent<HTMLElement>) => void;

  /** What the role may do. A Viewer gets none of these: no New, no accounts rail. */
  canCreatePosts?: boolean;
  canViewAccounts?: boolean;
  canConnectAccounts?: boolean;
}

/**
 * The sidebar, in Tailwind.
 *
 * Presentational on purpose: which pages appear, who may open them and what is connected
 * are all decided in DashboardLayout, and passed in. That separation is what let this be
 * rewritten without touching the permission logic it depends on — the part that would
 * actually be dangerous to get wrong.
 *
 * The look follows one rule: a tinted ground and no borders between items. The tint
 * separates the sidebar from the content, so nothing inside needs a line of its own, and
 * a long list of pages stops reading as a stack of boxes.
 */
export function DashboardSidebar(props: DashboardSidebarProps) {
  const { groups, activePath, isLocked, onNavigate } = props;
  const [expandedClients, setExpandedClients] = React.useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const saved = localStorage.getItem('soocify:sidebar-expanded-clients');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const [unassignedExpanded, setUnassignedExpanded] = React.useState(false);

  const toggleClient = React.useCallback((clientId: string) => {
    setExpandedClients((prev) => {
      const next = { ...prev, [clientId]: !prev[clientId] };
      try {
        localStorage.setItem('soocify:sidebar-expanded-clients', JSON.stringify(next));
      } catch {
        // Ignore storage errors in private mode
      }
      return next;
    });
  }, []);

  const unassignedAccounts = React.useMemo(
    () => (props.isAgency ? props.accounts.filter((a) => !a.clientId) : []),
    [props.isAgency, props.accounts],
  );


  return (
    <div className="flex h-full flex-col bg-surface-muted">
      {/* Brand */}
      <div className="flex items-center gap-2 px-4 pb-2 pt-4">
        {/* The wordmark leads back to the public landing page. */}
        <Link
          href="/"
          title="Go to the Soocify home page"
          className="flex-1 truncate text-[17px] font-extrabold tracking-[-0.02em] text-text hover:text-brand"
        >
          Soocify
        </Link>

        {typeof props.trialDays === 'number' && (
          <button
            type="button"
            onClick={() => onNavigate('/billing')}
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-bold text-white',
              props.trialDays <= 3
                ? 'bg-danger'
                : props.trialDays <= 7
                  ? 'bg-warning'
                  : 'bg-success',
            )}
          >
            {props.trialDays}d
          </button>
        )}
      </div>

      {/* The one action the sidebar exists to offer, to those who may create. */}
      {props.canCreatePosts !== false && (
        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={() => onNavigate('/posts/create')}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-[10px] bg-accent text-[14px] font-semibold text-accent-text transition-colors hover:bg-accent-hover"
          >
            <PlusIcon />
            New
          </button>
        </div>
      )}

      {props.currentClient && (
        <div className="px-3 pb-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-info-surface px-2.5 py-1 text-[12px] font-medium text-info">
            Client: {props.currentClient}
            <button
              type="button"
              onClick={props.onClearClient}
              aria-label="Clear client"
              className="opacity-60 hover:opacity-100"
            >
              <CloseIcon />
            </button>
          </span>
        </div>
      )}

      {/* Navigation and the accounts rail share one scroll. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <NavGroup items={groups.primary} {...{ activePath, isLocked, onNavigate }} />

        {!!groups.marketplace?.length && (
          <NavGroup label="Marketplace" items={groups.marketplace} {...{ activePath, isLocked, onNavigate }} />
        )}

        {groups.content.length > 0 && (
          <NavGroup
            label="Content"
            items={groups.content}
            {...{ activePath, isLocked, onNavigate }}
          />
        )}

        {/* What the organization actually publishes to. Hidden from a role that may
            not see the accounts: the server refuses it the list, and what was left
            (the "Connect more" platform icons) read as the workspace's accounts. */}
        {props.canViewAccounts !== false && props.isAgency ? (
          <div className="mt-5">
            <div className="mb-1 flex items-center gap-0.5 px-3">
              <span className="flex-1 text-[12px] font-semibold text-subtle">Clients</span>
              <RailButton label="Manage clients" onClick={() => onNavigate('/clients')}>
                <GearIcon />
              </RailButton>
              <RailButton label="Add client" onClick={() => onNavigate('/clients')}>
                <PlusIcon small />
              </RailButton>
            </div>

            {props.clientsLoading ? (
              <ul className="flex flex-col gap-0.5" aria-label="Loading clients">
                {[0, 1, 2].map((row) => (
                  <li key={row} className="flex items-center gap-2 px-3 py-1.5">
                    <span className="h-[26px] w-[26px] shrink-0 animate-pulse rounded-lg bg-surface-sunken" />
                    <span className="h-3 flex-1 animate-pulse rounded bg-surface-sunken" />
                  </li>
                ))}
              </ul>
            ) : !props.clients || props.clients.length === 0 ? (
              <div className="px-3">
                <p className="text-[12px] leading-relaxed text-subtle">No clients yet.</p>
                <button
                  type="button"
                  onClick={() => onNavigate('/clients')}
                  className="mt-1 text-[12px] font-medium text-brand hover:underline"
                >
                  + Add your first client
                </button>
              </div>
            ) : (
              <ul className="flex flex-col gap-1">
                {props.clients.map((client) => {
                  const isExpanded = !!expandedClients[client.id];
                  const isClientActive =
                    activePath === `/clients/${client.id}` ||
                    activePath.startsWith(`/clients/${client.id}/`);

                  return (
                    <li key={client.id}>
                      <div
                        className={cn(
                          'flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 transition-colors',
                          isClientActive
                            ? 'bg-surface-sunken'
                            : 'hover:bg-surface-sunken/60',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => toggleClient(client.id)}
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? 'Hide' : 'Display'} ${client.name} channels`}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          {client.logoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={client.logoUrl}
                              alt={client.name}
                              className="h-[26px] w-[26px] shrink-0 rounded-lg object-cover ring-1 ring-border"
                            />
                          ) : (
                            <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg bg-brand/15 text-[12px] font-bold text-brand">
                              {(client.name || '?').charAt(0).toUpperCase()}
                            </span>
                          )}

                          <span
                            className={cn(
                              'min-w-0 flex-1 truncate text-[13px] font-medium text-text',
                              isClientActive && 'font-semibold',
                            )}
                          >
                            {client.name}
                          </span>

                          <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-subtle">
                            {client.accounts.length}
                          </span>

                          <span
                            className={cn(
                              'shrink-0 text-subtle transition-transform duration-150',
                              isExpanded && 'rotate-90',
                            )}
                          >
                            <ChevronIcon />
                          </span>
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="ml-3 mt-0.5 border-l border-border pl-2">
                          {client.accounts.length === 0 ? (
                            <div className="px-2 py-1.5">
                              <p className="text-[11px] text-subtle">No channels connected</p>
                              {props.canConnectAccounts !== false && (
                                <button
                                  type="button"
                                  onClick={() => onNavigate(`/social-accounts?clientId=${client.id}`)}
                                  className="mt-0.5 text-[11px] font-medium text-brand hover:underline"
                                >
                                  + Connect channel
                                </button>
                              )}
                            </div>
                          ) : (
                            <ul className="flex flex-col gap-0.5 py-0.5">
                              {client.accounts.map((account) => (
                                <AccountRow
                                  key={account.id}
                                  account={account}
                                  activePath={activePath}
                                  onNavigate={onNavigate}
                                  renderPlatformIcon={props.renderPlatformIcon}
                                />
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {!props.accountsLoading && unassignedAccounts.length > 0 && (
              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => setUnassignedExpanded((v) => !v)}
                  aria-expanded={unassignedExpanded}
                  className="flex w-full items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium text-subtle transition-colors hover:bg-surface-sunken/60 hover:text-text"
                >
                  <span className="flex-1 truncate">Agency channels</span>
                  <span className="rounded-full bg-surface-sunken px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                    {unassignedAccounts.length}
                  </span>
                  <span
                    className={cn(
                      'transition-transform duration-150',
                      unassignedExpanded && 'rotate-90',
                    )}
                  >
                    <ChevronIcon />
                  </span>
                </button>
                {unassignedExpanded && (
                  <ul className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-border pl-2">
                    {unassignedAccounts.map((account) => (
                      <AccountRow
                        key={account.id}
                        account={account}
                        activePath={activePath}
                        onNavigate={onNavigate}
                        renderPlatformIcon={props.renderPlatformIcon}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        ) : props.canViewAccounts !== false && (
        <div className="mt-5">
          <div className="mb-1 flex items-center gap-0.5 px-3">
            <span className="flex-1 text-[12px] font-semibold text-subtle">Social accounts</span>
            <RailButton label="Manage social accounts" onClick={() => onNavigate('/social-accounts')}>
              <GearIcon />
            </RailButton>
            {props.canConnectAccounts !== false && (
              <RailButton label="Connect an account" onClick={() => onNavigate('/social-accounts')}>
                <PlusIcon small />
              </RailButton>
            )}
          </div>

          {props.accountsLoading ? (
            <ul className="flex flex-col gap-0.5" aria-label="Loading social accounts">
              {[0, 1, 2].map((row) => (
                <li key={row} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="h-[26px] w-[26px] shrink-0 animate-pulse rounded-full bg-surface-sunken" />
                  <span className="h-3 flex-1 animate-pulse rounded bg-surface-sunken" />
                </li>
              ))}
            </ul>
          ) : props.accounts.length === 0 ? (
            <p className="px-3 text-[12px] leading-relaxed text-subtle">
              Nothing connected yet.
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {props.accounts.slice(0, 8).map(account => (
                <AccountRow
                  key={account.id}
                  account={account}
                  activePath={activePath}
                  onNavigate={onNavigate}
                  renderPlatformIcon={props.renderPlatformIcon}
                />
              ))}
            </ul>
          )}

          {!props.accountsLoading && props.canConnectAccounts !== false && props.unconnectedPlatforms.length > 0 && (
            <div className="mt-3 px-3">
              <p className="mb-1.5 text-[12px] text-subtle">Connect more</p>
              <div className="flex flex-wrap gap-1.5">
                {props.unconnectedPlatforms.slice(0, 5).map(platform => (
                  <button
                    key={platform}
                    type="button"
                    title={props.platformName(platform)}
                    aria-label={`Connect ${props.platformName(platform)}`}
                    onClick={() => onNavigate('/social-accounts')}
                    className="grid h-7 w-7 place-items-center rounded-[8px] border border-border bg-surface transition-colors hover:border-border-strong"
                  >
                    {props.renderPlatformIcon(platform, 15)}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="Connect another account"
                  onClick={() => onNavigate('/social-accounts')}
                  className="grid h-7 w-7 place-items-center rounded-[8px] border border-border bg-surface text-muted transition-colors hover:border-border-strong"
                >
                  <PlusIcon small />
                </button>
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Organization credits (AI credits + Platform balance) */}
      {props.credits && (
        <div className="border-t border-border px-4 py-2.5">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <button
              type="button"
              onClick={() => (props.onBuyAiCredits ? props.onBuyAiCredits() : onNavigate('/billing'))}
              className="inline-flex items-center gap-1 font-semibold text-subtle transition-colors hover:text-brand"
            >
              <SparkleRailIcon />
              <span>AI Credits</span>
            </button>
            <span className="tabular-nums font-medium text-text">
              {props.credits.aiUnlimited
                ? 'Unlimited'
                : props.credits.aiMonthlyAllowance > 0
                  ? `${props.credits.aiAvailable.toLocaleString()} / ${(
                      props.credits.aiMonthlyAllowance + props.credits.aiPurchased
                    ).toLocaleString()}`
                  : props.credits.aiAvailable.toLocaleString()}
            </span>
          </div>

          {!props.credits.aiUnlimited &&
            props.credits.aiMonthlyAllowance + props.credits.aiPurchased > 0 && (() => {
              const totalPool = props.credits.aiMonthlyAllowance + props.credits.aiPurchased;
              const pct = Math.min(100, Math.max(0, (props.credits.aiAvailable / totalPool) * 100));
              return (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      pct <= 10 ? 'bg-danger' : pct <= 25 ? 'bg-warning' : 'bg-brand',
                    )}
                    style={{ width: `${props.credits.aiAvailable > 0 ? Math.max(4, pct) : 0}%` }}
                  />
                </div>
              );
            })()}

          <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
            <button
              type="button"
              onClick={() => onNavigate('/billing')}
              className="truncate tabular-nums text-subtle transition-colors hover:text-text"
              title="Organization platform credit balance — click to manage on Billing"
            >
              Credits: <span className="font-medium text-muted">${props.credits.platformBalance.toFixed(2)}</span>
            </button>
            {props.onBuyAiCredits && (
              <button
                type="button"
                onClick={props.onBuyAiCredits}
                className="shrink-0 font-semibold text-brand hover:underline"
              >
                + Buy AI
              </button>
            )}
          </div>
        </div>
      )}

      {/* Storage usage & remaining quota — shown for all account types */}
      {props.storage && (
        <button
          type="button"
          onClick={() => onNavigate('/media')}
          className="border-t border-border px-4 py-2.5 text-left transition-colors hover:bg-surface-sunken/60"
        >
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-subtle">Storage</span>
            <span className="tabular-nums text-muted">
              {formatStorageBytes(props.storage.usedBytes)} /{' '}
              {props.storage.limitGb > 0 ? `${props.storage.limitGb} GB` : 'Unlimited'}
            </span>
          </div>
          {props.storage.limitBytes > 0 && (
            <>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    props.storage.percentage >= 90
                      ? 'bg-danger'
                      : props.storage.percentage >= 75
                        ? 'bg-warning'
                        : 'bg-brand',
                  )}
                  style={{ width: `${Math.max(props.storage.usedBytes > 0 ? 3 : 0, props.storage.percentage)}%` }}
                />
              </div>
              <p className="mt-1 text-[10.5px] tabular-nums text-subtle">
                {formatStorageBytes(props.storage.remainingBytes)} remaining
              </p>
            </>
          )}
        </button>
      )}

      {DISCORD_INVITE_URL && (
        <a
          href={DISCORD_INVITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2.5 border-t border-border px-4 py-2.5 text-[13px] font-medium text-muted no-underline transition-colors hover:bg-surface-sunken hover:text-[#5865F2]"
        >
          <DiscordIcon size={16} />
          <span className="flex-1">Join our Discord</span>
          <span aria-hidden="true" className="text-[11px] text-subtle">↗</span>
        </a>
      )}

      {/* Pinned: the account row stays put while the list above scrolls. */}
      <button
        type="button"
        onClick={props.onAccountClick}
        className="flex items-center gap-2.5 border-t border-border px-4 py-3 text-left transition-colors hover:bg-surface-sunken"
      >
        <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-brand text-[13px] font-semibold text-white">
          {(props.account.name || '?').charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-text">
            {props.account.name}
          </span>
          {props.account.caption && (
            <span className="block truncate text-[12px] text-muted">{props.account.caption}</span>
          )}
        </span>
      </button>
    </div>
  );
}

function NavGroup({
  label,
  items,
  activePath,
  isLocked,
  onNavigate,
}: {
  label?: string;
  items: NavItem[];
  activePath: string;
  isLocked: (item: NavItem) => boolean;
  onNavigate: (path: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className={label ? 'mt-4' : undefined}>
      {label && <p className="mb-1 px-3 text-[12px] font-semibold text-subtle">{label}</p>}

      <ul className="flex flex-col gap-0.5">
        {items.map(item => {
          const locked = isLocked(item);
          // Prefix match, so a detail page keeps its parent lit: someone on
          // /posts/123/edit is still in Posts.
          const active = activePath === item.path || activePath.startsWith(`${item.path}/`);

          return (
            <li key={item.text}>
              <button
                type="button"
                disabled={locked}
                aria-current={active ? 'page' : undefined}
                title={locked ? `Your role does not have access to ${item.text}` : undefined}
                onClick={() => !locked && onNavigate(item.path)}
                className={cn(
                  'flex h-[38px] w-full items-center gap-2.5 rounded-[8px] px-3 text-[14px] transition-colors',
                  active
                    ? 'bg-surface-sunken font-semibold text-text'
                    : 'font-medium text-muted hover:bg-surface-sunken/60 hover:text-text',
                  locked && 'cursor-not-allowed opacity-45 hover:bg-transparent hover:text-muted',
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
                <span className="min-w-0 flex-1 truncate text-left">{item.text}</span>
                {!locked && !!item.badge && (
                  <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-info-surface px-1.5 text-[11px] font-semibold tabular-nums text-info">
                    {item.badge}
                  </span>
                )}
                {locked && <LockIcon />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RailButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-6 w-6 place-items-center rounded-[6px] text-subtle transition-colors hover:bg-surface-sunken hover:text-text"
    >
      {children}
    </button>
  );
}

function PlusIcon({ small }: { small?: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      className={small ? 'h-3.5 w-3.5' : 'h-4 w-4'}
      aria-hidden="true"
    >
      <path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-3 w-3" aria-hidden="true">
      <path d="m6 6 8 8M14 6l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <circle cx="10" cy="10" r="2.6" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M10 3v1.6M10 15.4V17M17 10h-1.6M4.6 10H3M14.9 5.1l-1.1 1.1M6.2 13.8l-1.1 1.1M14.9 14.9l-1.1-1.1M6.2 6.2 5.1 5.1"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}


function AccountRow({
  account,
  activePath,
  onNavigate,
  renderPlatformIcon,
}: {
  account: ConnectedAccount;
  activePath: string;
  onNavigate: (path: string) => void;
  renderPlatformIcon: (platform: string, size: number) => React.ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onNavigate(`/social-accounts/${account.id}`)}
        aria-current={activePath === `/social-accounts/${account.id}` ? 'page' : undefined}
        className={cn(
          'flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition-colors',
          activePath === `/social-accounts/${account.id}`
            ? 'bg-surface-sunken'
            : 'hover:bg-surface-sunken/60',
        )}
      >
        <span className="relative shrink-0">
          {account.profileImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={account.profileImageUrl}
              alt=""
              className={cn(
                'h-[24px] w-[24px] rounded-full object-cover',
                account.isOverPlanLimit && 'grayscale opacity-45',
              )}
            />
          ) : (
            <span
              className={cn(
                'flex h-[24px] w-[24px] items-center justify-center rounded-full bg-surface-sunken text-[11px] font-medium text-muted',
                account.isOverPlanLimit && 'opacity-45',
              )}
            >
              {(account.accountName || '?').charAt(0).toUpperCase()}
            </span>
          )}

          {account.needsReconnect && (
            <span
              className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-surface-muted"
              title="Needs reconnecting"
              aria-label="Needs reconnecting"
            />
          )}

          <span className="absolute -bottom-0.5 -right-0.5 grid h-[14px] w-[14px] place-items-center rounded-full bg-surface-muted ring-2 ring-surface-muted">
            {renderPlatformIcon(account.platform, 9)}
          </span>
        </span>

        <span
          className={cn(
            'min-w-0 flex-1 truncate text-[12.5px] text-text',
            activePath === `/social-accounts/${account.id}` && 'font-semibold',
            account.isOverPlanLimit && 'text-subtle line-through',
          )}
        >
          {account.accountName}
        </span>

        {account.isOverPlanLimit && (
          <span
            className="shrink-0 rounded-[4px] bg-surface-sunken px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-subtle"
            title="Not covered by your current plan — upgrade to use this channel again"
          >
            Over limit
          </span>
        )}
      </button>
    </li>
  );
}

function formatStorageBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(gb < 10 ? 2 : 1)} GB`;
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
      <path
        d="M7.5 5.5 12 10l-4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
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

function SparkleRailIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className="h-3 w-3 text-brand" aria-hidden="true">
      <path d="M8 1.25 9.45 5.55 13.75 7 9.45 8.45 8 12.75 6.55 8.45 2.25 7l4.3-1.45L8 1.25Zm4.75 8.5.75 2 2 .75-2 .75-.75 2-.75-2-2-.75 2-.75.75-2Z" />
    </svg>
  );
}
