/**
 * Read a date-time the way the person meant it.
 *
 * "2026-12-23T18:30:00" with timezone "Asia/Kathmandu" means 6:30 PM in Nepal.
 * `new Date()` reads a string with no offset as the server's own time — UTC in
 * production — so the timezone was stored as a label while the post went out
 * 5h45m late. A string that carries its own offset (Z, +05:45) is already
 * exact and is left alone.
 */
export function parseInTimeZone(value: string | Date, timeZone?: string | null): Date {
  if (value instanceof Date) return value;
  const text = String(value).trim();
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const isDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
  if (hasOffset || !isDateTime || !timeZone || timeZone === 'UTC') {
    return new Date(hasOffset || !isDateTime ? text : `${text}Z`);
  }

  // Treat the wall-clock time as UTC, then shift by the zone's offset at that
  // moment. Twice, so a time near a daylight-saving change settles correctly.
  const wallClock = new Date(`${text}Z`).getTime();
  let instant = wallClock - offsetMs(wallClock, timeZone);
  instant = wallClock - offsetMs(instant, timeZone);
  return new Date(instant);
}

/** True for an IANA zone name this runtime knows, e.g. Asia/Kathmandu. */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone || zone.length > 50) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** How far ahead of UTC the zone is at this instant, in ms. */
function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}
