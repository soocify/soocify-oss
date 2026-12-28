'use client';

import React, { useId } from 'react';
import { cn } from './cn';

/**
 * Text inputs, selects and the label-and-help scaffolding around them.
 *
 * Kept together because they only make sense together: a control without a label that is
 * actually associated with it is unusable with a screen reader and unclickable by anyone
 * aiming for the text. `Field` generates the id and wires it up, so that cannot be
 * forgotten one input at a time.
 */

interface FieldShellProps {
  label?: string;
  /** Explanation under the control. Replaced by `error` when there is one. */
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  children: (props: { id: string; describedBy?: string; invalid: boolean }) => React.ReactNode;
}

export function Field({ label, hint, error, required, className, children }: FieldShellProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const invalid = Boolean(error);

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={id} className="text-[13px] font-medium text-text">
          {label}
          {/* Marked on the label rather than only enforced on submit. */}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </label>
      )}

      {children({ id, describedBy: hint || error ? helpId : undefined, invalid })}

      {(error || hint) && (
        <p
          id={helpId}
          className={cn('text-[12px] leading-snug', error ? 'text-danger' : 'text-muted')}
        >
          {error || hint}
        </p>
      )}
    </div>
  );
}

/** The shared look of anything you type or choose in. */
const CONTROL = [
  'w-full rounded-[10px] border bg-surface px-3 text-sm text-text',
  'placeholder:text-subtle transition-colors',
  'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-muted',
].join(' ');

const CONTROL_STATE = (invalid: boolean) =>
  invalid
    ? 'border-danger focus:border-danger'
    : 'border-border hover:border-border-strong focus:border-brand';

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string;
  hint?: React.ReactNode;
  error?: string | null;
  fieldClassName?: string;
  /** Drawn inside the field on the left — a magnifier on a search box, a currency mark. */
  icon?: React.ReactNode;
  /** Drawn inside the field on the right — a unit, a clear button, a state pill. */
  trailing?: React.ReactNode;
}

/**
 * A text field.
 *
 * Wrapped in forwardRef because react-hook-form registers a field by handing it a
 * ref — without one, `{...register('email')}` silently drops the ref and the form
 * reads every field as empty.
 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    hint,
    error,
    required,
    fieldClassName,
    className,
    icon,
    trailing,
    ...rest
  },
  ref,
) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClassName}>
      {({ id, describedBy, invalid }) => (
        <div className="relative">
          {icon && (
            // Not focusable and not read out: it labels the field visually, and the
            // field already has a real label for anything that cannot see it.
            <span
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2 items-center text-subtle"
            >
              {icon}
            </span>
          )}
          <input
            ref={ref}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            required={required}
            className={cn(
              CONTROL,
              CONTROL_STATE(invalid),
              'h-9',
              icon && 'pl-9',
              trailing && 'pr-10',
              className,
            )}
            {...rest}
          />
          {trailing && (
            <span className="absolute right-2.5 top-1/2 flex -translate-y-1/2 items-center">
              {trailing}
            </span>
          )}
        </div>
      )}
    </Field>
  );
});

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: React.ReactNode;
  error?: string | null;
  fieldClassName?: string;
}

export function Textarea({
  label,
  hint,
  error,
  required,
  fieldClassName,
  className,
  rows = 4,
  ...rest
}: TextareaProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClassName}>
      {({ id, describedBy, invalid }) => (
        <textarea
          id={id}
          rows={rows}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          required={required}
          className={cn(CONTROL, CONTROL_STATE(invalid), 'py-2 leading-relaxed', className)}
          {...rest}
        />
      )}
    </Field>
  );
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: React.ReactNode;
  error?: string | null;
  fieldClassName?: string;
}

export function Select({
  label,
  hint,
  error,
  required,
  fieldClassName,
  className,
  children,
  ...rest
}: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} className={fieldClassName}>
      {({ id, describedBy, invalid }) => (
        <div className="relative">
          <select
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            required={required}
            className={cn(
              CONTROL,
              CONTROL_STATE(invalid),
              // Room for the chevron, and the native arrow removed so there is only one.
              'h-9 cursor-pointer appearance-none pr-9',
              className,
            )}
            {...rest}
          >
            {children}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
        </div>
      )}
    </Field>
  );
}

function ChevronDown({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="m5 7.5 5 5 5-5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
