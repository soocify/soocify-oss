import { BadRequestException } from '@nestjs/common';

/** A reporting window: since is inclusive, until exclusive; null means unbounded. */
export interface UsageRange {
  since: Date | null;
  until: Date | null;
  /** As asked for, echoed back so the page can label the figures. */
  from: string | null;
  to: string | null;
  days: number | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Read the window from query parameters: a custom from/to (YYYY-MM-DD, both
 * inclusive, in UTC), or a number of days back (0 = all time; 30 by default).
 */
export function parseUsageRange(query: { days?: string; from?: string; to?: string }): UsageRange {
  const from = query.from?.trim() || null;
  const to = query.to?.trim() || null;

  if (from || to) {
    if ((from && !DATE.test(from)) || (to && !DATE.test(to))) {
      throw new BadRequestException('Dates must be in YYYY-MM-DD form.');
    }
    const since = from ? new Date(`${from}T00:00:00.000Z`) : null;
    // "To" includes that whole day.
    const until = to ? new Date(new Date(`${to}T00:00:00.000Z`).getTime() + DAY_MS) : null;
    if ((since && isNaN(since.getTime())) || (until && isNaN(until.getTime()))) {
      throw new BadRequestException('That is not a real date.');
    }
    if (since && until && since >= until) {
      throw new BadRequestException('The start date must be on or before the end date.');
    }
    return { since, until, from, to, days: null };
  }

  const n = query.days === undefined || query.days === '' ? 30 : Number(query.days);
  const days = Number.isFinite(n) && n >= 0 && n <= 3650 ? Math.floor(n) : 30;
  return {
    since: days > 0 ? new Date(Date.now() - days * DAY_MS) : null,
    until: null,
    from: null,
    to: null,
    days,
  };
}

/** The window as a calendar-day range, for tables keyed by day. */
export function dayBounds(range: UsageRange): { fromDay: string | null; untilDay: string | null } {
  return {
    fromDay: range.since ? range.since.toISOString().slice(0, 10) : null,
    untilDay: range.until ? range.until.toISOString().slice(0, 10) : null,
  };
}
