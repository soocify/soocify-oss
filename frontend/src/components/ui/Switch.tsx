'use client';

import React from 'react';
import { cn } from './cn';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Read out by assistive technology. Required when there is no visible label beside it. */
  label?: string;
  className?: string;
}

/**
 * An on/off toggle.
 *
 * A real `<button role="switch">` rather than a styled checkbox, so it is reachable by
 * keyboard and announced with its state. `aria-checked` is what a screen reader reads —
 * the visual position means nothing to it.
 *
 * Use for settings that take effect immediately. Anything that needs saving should be a
 * checkbox, because a switch that has not applied yet is a lie.
 */
export function Switch({ checked, onChange, disabled, label, className }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'border-transparent bg-accent' : 'border-border bg-surface-sunken',
        className,
      )}
    >
      <span
        className={cn(
          'inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform',
          checked ? 'translate-x-[22px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  );
}
