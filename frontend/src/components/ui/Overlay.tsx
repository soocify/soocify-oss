'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';

/**
 * A hint attached to something too small to label.
 *
 * CSS-only on hover and focus: a tooltip that needs JavaScript to appear is one
 * that will not appear for a keyboard user, and this is the most-used primitive in
 * the app after Button.
 */
export function Tooltip({
  title,
  children,
  side = 'top',
  align = 'center',
  className,
}: {
  title?: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom';
  /** 'end' lines the tooltip up with the trigger's right edge, for triggers near the
      right of the screen where a centred tooltip would run off it. */
  align?: 'center' | 'end';
  className?: string;
}) {
  if (!title) return <>{children}</>;

  return (
    <span className={cn('group/tt relative inline-flex', className)}>
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 whitespace-nowrap rounded-[6px] bg-text px-2 py-1 text-[12px] font-medium text-surface opacity-0 transition-opacity',
          align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2',
          'group-hover/tt:opacity-100 group-has-[:focus-visible]/tt:opacity-100',
          side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
        )}
      >
        {title}
      </span>
    </span>
  );
}

/**
 * A menu anchored to the thing that opened it.
 *
 * Closes on outside click and on Escape, because a dropdown that only closes by
 * choosing something traps anyone who opened it by mistake.
 *
 * The panel renders through a portal into `document.body` instead of sitting
 * absolutely inside the trigger's own box. A plain absolute panel gets clipped by
 * the first scrollable or `overflow`-anything ancestor between it and the page —
 * a table wrapped in `overflow-x-auto` is exactly that, and it is a common enough
 * container for a row of actions that the clipping needs to be impossible rather
 * than avoided case by case.
 */
export function Dropdown({
  trigger,
  children,
  align = 'right',
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => React.ReactNode;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left?: number; right?: number } | null>(null);
  const holder = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (holder.current?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    // The panel is positioned in fixed coordinates taken once, on open, so it would
    // drift away from its trigger on scroll rather than clip against it. Closing is
    // simpler than tracking every ancestor that might be the one that scrolled.
    const onScroll = () => setOpen(false);

    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const toggle = () => {
    setOpen((wasOpen) => {
      if (!wasOpen && holder.current) {
        const rect = holder.current.getBoundingClientRect();
        setPosition(
          align === 'right'
            ? { top: rect.bottom + 4, right: window.innerWidth - rect.right }
            : { top: rect.bottom + 4, left: rect.left },
        );
      }
      return !wasOpen;
    });
  };

  return (
    <div ref={holder} className="relative inline-flex">
      {trigger({ open, toggle })}

      {open && position && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panel}
            style={{ position: 'fixed', top: position.top, left: position.left, right: position.right }}
            className={cn(
              'z-50 min-w-[200px] rounded-[10px] border border-border bg-surface py-1 shadow-[var(--shadow-pop)]',
              className,
            )}
          >
            {typeof children === 'function' ? children(() => setOpen(false)) : children}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** One row in a Dropdown. */
export function MenuItem({
  onClick,
  icon,
  children,
  disabled,
  selected,
  className,
}: {
  onClick?: () => void;
  icon?: React.ReactNode;
  children: React.ReactNode;
  disabled?: boolean;
  selected?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 px-3 py-2 text-left text-[14px] transition-colors',
        selected ? 'bg-surface-sunken font-medium text-text' : 'text-muted hover:bg-surface-muted hover:text-text',
        disabled && 'cursor-not-allowed opacity-45 hover:bg-transparent',
        className,
      )}
    >
      {icon && <span className="flex h-4 w-4 shrink-0 items-center justify-center text-subtle">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

/** A divider between groups of menu rows. */
export function MenuDivider() {
  return <div className="my-1 border-t border-border" />;
}
