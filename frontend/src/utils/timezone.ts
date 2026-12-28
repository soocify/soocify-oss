/** The browser's own zone, which is the right default for a new organization. */
export function detectedTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Every zone the runtime knows, rather than the eight that used to be hard-coded.
 *
 * Intl.supportedValuesOf is the real list; older browsers do not have it, so the
 * short list survives as a fallback — plus whatever the organization already has
 * saved, so an existing value is never silently dropped from its own dropdown.
 */
export function allTimezones(current?: string): string[] {
  const fallback = [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Paris',
    'Asia/Kathmandu',
    'Asia/Tokyo',
  ];

  let zones: string[] = fallback;
  try {
    const supported = (Intl as any).supportedValuesOf?.('timeZone');
    if (Array.isArray(supported) && supported.length) zones = ['UTC', ...supported];
  } catch {
    /* keep the fallback */
  }

  const detected = detectedTimezone();
  return Array.from(new Set([...zones, detected, ...(current ? [current] : [])]));
}

/** The clock time right now in a zone, so the choice can be sanity-checked. */
export function localTimeIn(zone?: string): string {
  try {
    return new Date().toLocaleTimeString([], {
      timeZone: zone || 'UTC',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

/** "Asia/Kathmandu (GMT+5:45)" — the offset is what makes a zone name readable. */
export function timezoneLabel(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date());
    const offset = parts.find((part) => part.type === 'timeZoneName')?.value;
    const name = zone.split('/').pop()?.replace(/_/g, ' ') || zone;
    return offset ? `${name} — ${zone} (${offset})` : `${name} — ${zone}`;
  } catch {
    return zone;
  }
}


/** How far `timeZone` is ahead of UTC, in ms, at the instant `date` represents. */
function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
    .formatToParts(date)
    .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {} as Record<string, string>);

  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asIfUtc - date.getTime();
}

/** A "YYYY-MM-DDTHH:mm" wall-clock string, read as a time in `timeZone`, as the UTC instant it names. */
export function wallTimeInZoneToUtc(localDateTimeStr: string, timeZone: string): Date {
  const [datePart, timePart] = localDateTimeStr.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute] = timePart.split(':').map(Number);
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return new Date(guess.getTime() - timeZoneOffsetMs(guess, timeZone));
}

/** The wall-clock reading of `date` inside `timeZone`, for a datetime-local input. */
export function toZonedInput(date: Date | null, timeZone: string): string {
  if (!date) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
    .formatToParts(date)
    .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {} as Record<string, string>);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * An instant as a Date whose own (browser-local) fields read as the wall clock in `timeZone`.
 *
 * Lets code that reads getHours() and getDate() — a calendar grid — show an organization's
 * time without knowing about zones. The result is for display and layout only: it is not
 * the real instant, so turn it back with `wallClockToInstant` before sending it anywhere.
 */
export function wallClockDate(instant: Date | string, timeZone: string): Date {
  const [d, t] = toZonedInput(new Date(instant), timeZone).split('T');
  const [year, month, day] = d.split('-').map(Number);
  const [hour, minute] = t.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/** The reverse of `wallClockDate`: the real instant a wall-clock Date names in `timeZone`. */
export function wallClockToInstant(wall: Date, timeZone: string): Date {
  const pad = (n: number) => String(n).padStart(2, '0');
  return wallTimeInZoneToUtc(
    `${wall.getFullYear()}-${pad(wall.getMonth() + 1)}-${pad(wall.getDate())}T${pad(wall.getHours())}:${pad(wall.getMinutes())}`,
    timeZone,
  );
}
