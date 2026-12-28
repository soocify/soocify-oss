import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Join class names, letting a caller's utility win over the component's own.
 *
 * Without the merge, `<Button className="bg-danger">` produces two background classes
 * and the winner depends on their order in the stylesheet rather than on intent.
 * `twMerge` understands that `bg-danger` and `bg-accent` are the same concern and keeps
 * the last one, so overriding a primitive works the way anyone would expect.
 */
export function cn(...classes: ClassValue[]): string {
  return twMerge(clsx(classes));
}
