'use client';

import React from 'react';
import { cn } from './cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Shows a spinner and blocks further clicks. Implies disabled. */
  loading?: boolean;
  /** Drawn before the label. */
  icon?: React.ReactNode;
  fullWidth?: boolean;
}

/**
 * Buttons.
 *
 * Four variants, deliberately: one primary action per view, a quieter secondary, a ghost
 * for things that are barely actions at all, and danger. More than that and nobody can
 * tell which button on a page is the one to press.
 *
 * `loading` disables as well as spinning — a save that has been submitted twice is a
 * support ticket, and remembering to set both flags is exactly what gets forgotten.
 */
const VARIANTS: Record<Variant, string> = {
  // The only coloured button. Secondary stays neutral so a pair never shows two colours.
  primary:
    'bg-accent text-accent-text hover:bg-accent-hover border border-transparent font-semibold shadow-sm',
  secondary:
    'bg-surface text-text border border-border hover:bg-surface-muted hover:border-border-strong font-medium',
  ghost: 'bg-transparent text-muted border border-transparent hover:bg-surface-muted hover:text-text',
  danger: 'bg-danger text-white border border-transparent hover:opacity-90',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-[8px]',
  md: 'h-9 px-3.5 text-sm gap-2 rounded-[10px]',
  lg: 'h-11 px-5 text-[15px] gap-2 rounded-[10px]',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  fullWidth,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      // Explicit, because a button inside a form defaults to submit and quietly posts it.
      type={rest.type ?? 'button'}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        fullWidth && 'w-full',
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}

/** Sized in `em` so it tracks the button's own text rather than needing a size prop. */
function Spinner() {
  return (
    <svg
      className="h-[1em] w-[1em] animate-spin"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
