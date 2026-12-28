'use client';

import React from 'react';
import { cn } from './cn';

/**
 * Tables.
 *
 * Thin wrappers over real table elements rather than a grid of divs: a `<table>` is what
 * screen readers announce as one, what keyboards navigate, and what a browser can lay out
 * without being told every column width.
 *
 * Rows are separated by a line and the header sits on a tinted band — enough to read a
 * dense table without the zebra striping that makes long lists hard to scan.
 */

export function Table({ className, children, ...rest }: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    // Wide tables scroll inside their own container rather than pushing the page sideways.
    <div className="w-full overflow-x-auto">
      <table className={cn('w-full border-collapse text-left text-sm', className)} {...rest}>
        {children}
      </table>
    </div>
  );
}

export function THead({ children, className }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead className={cn('border-b border-border bg-surface-muted', className)}>{children}</thead>
  );
}

export function TBody({ children, className }: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={className}>{children}</tbody>;
}

export function TR({
  interactive,
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }) {
  return (
    <tr
      className={cn(
        'border-b border-border last:border-b-0',
        interactive && 'cursor-pointer transition-colors hover:bg-surface-muted',
        className,
      )}
      {...rest}
    >
      {children}
    </tr>
  );
}

export function TH({
  align = 'left',
  className,
  children,
  ...rest
}: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope="col"
      className={cn(
        'px-4 py-2.5 text-[12px] font-semibold uppercase tracking-wide text-muted',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
      {...rest}
    >
      {children}
    </th>
  );
}

export function TD({
  align = 'left',
  className,
  children,
  ...rest
}: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn(
        'px-4 py-3 align-middle text-text',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
      {...rest}
    >
      {children}
    </td>
  );
}
