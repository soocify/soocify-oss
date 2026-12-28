'use client';

import React from 'react';
import { cn } from './cn';

/**
 * The containers: cards, page headers, settings rows and status pills.
 *
 * All of them separate content with a border rather than a shadow. That is the single
 * decision that makes an interface read as calm — content sits on the page instead of
 * floating above it, and nothing competes for depth with a menu that genuinely is raised.
 */

export function Card({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-[14px] border border-border bg-surface', className)}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-4 border-b border-border px-5 py-4',
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-text">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function CardBody({ className, children }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
}

/** The heading at the top of a page, with its one primary action. */
export function PageHeader({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-6 flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/**
 * One setting: what it is, what it does, and the control that changes it.
 *
 * The description carries its weight — a row that says only "Timezone" leaves someone
 * guessing what it affects, which is the difference between a settings page people use
 * and one they avoid.
 */
export function SettingRow({
  title,
  description,
  control,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  control: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 border-b border-border py-5 last:border-b-0',
        'sm:flex-row sm:items-start sm:justify-between sm:gap-8',
        className,
      )}
    >
      <div className="min-w-0 sm:max-w-[34rem]">
        <h3 className="text-[15px] font-semibold text-text">{title}</h3>
        {description && (
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{description}</p>
        )}
      </div>
      <div className="shrink-0 sm:min-w-[10rem]">{control}</div>
    </div>
  );
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const TONES: Record<Tone, string> = {
  neutral: 'bg-surface-muted text-muted border-border',
  success: 'bg-success-surface text-success border-transparent',
  warning: 'bg-warning-surface text-warning border-transparent',
  danger: 'bg-danger-surface text-danger border-transparent',
  info: 'bg-info-surface text-info border-transparent',
};

/** A status, not a button. Nothing here is clickable. */
export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-medium',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * What to show where there is nothing yet.
 *
 * Always with the action that fixes it: an empty state that only says "no posts" leaves
 * someone to work out what to do next on their own.
 */
export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      {icon && <div className="text-subtle">{icon}</div>}
      <h3 className="text-[15px] font-semibold text-text">{title}</h3>
      {description && (
        <p className="max-w-md text-[13px] leading-relaxed text-muted">{description}</p>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
