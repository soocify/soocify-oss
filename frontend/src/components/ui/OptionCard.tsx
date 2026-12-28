'use client';

import React from 'react';
import { cn } from './cn';

export interface OptionCardProps {
  selected: boolean;
  onSelect: () => void;
  /** A mark for the option — a platform logo, a glyph. Sits in a tinted tile. */
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** What choosing this actually means, including anything it cannot do. */
  description?: React.ReactNode;
  disabled?: boolean;
  /** Groups the radios so arrow keys move between the options of one question. */
  name?: string;
  className?: string;
}

/**
 * One choice in a short list of choices, drawn as a card.
 *
 * A radio in a list is fine for picking a colour; it is not fine for picking a thing that
 * needs a paragraph to explain it. Here the whole card is the control, so the explanation
 * is part of what you click rather than something beside it — which is the difference
 * between reading the caveat and skipping it.
 *
 * Built on a real `input[type=radio]`, kept visually hidden rather than replaced by a div:
 * that keeps arrow-key navigation, form semantics and screen-reader grouping for free.
 */
export function OptionCard({
  selected,
  onSelect,
  icon,
  title,
  description,
  disabled,
  name,
  className,
}: OptionCardProps) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-4 rounded-[12px] border p-4 transition-colors',
        selected ? 'border-text bg-surface' : 'border-border bg-surface hover:border-border-strong',
        disabled && 'cursor-not-allowed opacity-55 hover:border-border',
        className,
      )}
    >
      {icon && (
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-surface-muted text-text">
          {icon}
        </span>
      )}

      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold text-text">{title}</span>
        {description && (
          <span className="mt-1 block text-[13px] leading-[1.6] text-muted">{description}</span>
        )}
      </span>

      <input
        type="radio"
        name={name}
        checked={selected}
        disabled={disabled}
        onChange={() => onSelect()}
        // Not `hidden`: a hidden input cannot be focused, which takes the keyboard with it.
        className="peer sr-only"
      />

      <span
        aria-hidden="true"
        className={cn(
          'mt-1 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors',
          selected ? 'border-[5px] border-text' : 'border-border-strong',
          // The focus ring belongs on something visible, and the input is not.
          'peer-focus-visible:ring-2 peer-focus-visible:ring-brand peer-focus-visible:ring-offset-2',
        )}
      />
    </label>
  );
}
