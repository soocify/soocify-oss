import { ScheduleFrequency } from '../../common/enums';

/**
 * When a plan is next due.
 *
 * A repeating plan is one row: a start time, a frequency and an end date. The reminders
 * used to measure against that stored start time, which is right exactly once — the day
 * it passes, every future occurrence stops being reminded about, because the arithmetic
 * says the plan is in the past.
 *
 * Returns null when nothing is due: a one-off that has happened, or a series that has
 * run past its end date.
 */
export function nextOccurrence(
  plan: {
    plannedDate: Date | string;
    frequency?: ScheduleFrequency | string | null;
    endDate?: Date | string | null;
    frequencyDetails?: Record<string, any> | null;
  },
  now: Date = new Date(),
): Date | null {
  const start = new Date(plan.plannedDate);
  if (Number.isNaN(start.getTime())) return null;

  const frequency = plan.frequency || ScheduleFrequency.ONCE;

  if (frequency === ScheduleFrequency.ONCE) {
    return start.getTime() > now.getTime() ? start : null;
  }

  // The end date is a date, not a timestamp: a series ending on the 30th includes
  // anything on the 30th, so the boundary is the end of that day.
  const end = plan.endDate ? new Date(plan.endDate) : null;
  if (end && !Number.isNaN(end.getTime())) end.setHours(23, 59, 59, 999);

  const candidate = new Date(start);

  // A hard stop for the day-stepping loop below, so a daysOfWeek list that matches
  // nothing cannot walk forward forever.
  const stopAt = end ? end.getTime() : now.getTime() + 400 * 86400000;

  // Stepping rather than solving: a month is not a fixed length, and daylight saving
  // moves the wall-clock time these are written in. Bounded so a corrupt frequency
  // cannot spin — three years of weekly steps is far past any plan worth reminding on.
  for (let step = 0; step < 400; step += 1) {
    if (candidate.getTime() > now.getTime()) {
      if (end && candidate.getTime() > end.getTime()) return null;
      return candidate;
    }

    switch (frequency) {
      case ScheduleFrequency.DAILY:
        candidate.setDate(candidate.getDate() + 1);
        break;
      case ScheduleFrequency.WEEKLY: {
        // "Weekly" here can mean several days of the week: the plan carries a
        // daysOfWeek list, and a plan set to Sunday-to-Friday is due six times a week,
        // not once. Stepping a day at a time and keeping the days that qualify is what
        // makes the reminder agree with the calendar, which already expands it this way.
        const days: number[] = Array.isArray(plan.frequencyDetails?.daysOfWeek)
          ? plan.frequencyDetails!.daysOfWeek
          : [];

        if (!days.length) {
          candidate.setDate(candidate.getDate() + 7);
          break;
        }

        do {
          candidate.setDate(candidate.getDate() + 1);
        } while (!days.includes(candidate.getDay()) && candidate.getTime() <= stopAt);
        break;
      }
      case ScheduleFrequency.MONTHLY:
        candidate.setMonth(candidate.getMonth() + 1);
        break;
      case ScheduleFrequency.CUSTOM: {
        // Custom carries its own interval in days; anything else is not a series
        // this can reason about, and guessing would send reminders at random.
        const days = Number(plan.frequencyDetails?.intervalDays);
        if (!Number.isFinite(days) || days <= 0) return null;
        candidate.setDate(candidate.getDate() + days);
        break;
      }
      default:
        return null;
    }

    if (end && candidate.getTime() > end.getTime()) return null;
  }

  return null;
}
