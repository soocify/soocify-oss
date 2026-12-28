import { parseInTimeZone } from './zoned-time';

describe('parseInTimeZone', () => {
  it('reads a time with no offset in the given zone', () => {
    expect(parseInTimeZone('2026-12-23T18:30:00', 'Asia/Kathmandu').toISOString()).toBe('2026-12-23T12:45:00.000Z');
    expect(parseInTimeZone('2026-07-01T09:00', 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(parseInTimeZone('2026-01-15T09:00:00', 'America/New_York').toISOString()).toBe('2026-01-15T14:00:00.000Z');
  });

  it('leaves times that carry their own offset alone', () => {
    expect(parseInTimeZone('2026-12-23T12:45:00Z', 'Asia/Kathmandu').toISOString()).toBe('2026-12-23T12:45:00.000Z');
    expect(parseInTimeZone('2026-12-23T18:30:00+05:45', 'America/New_York').toISOString()).toBe('2026-12-23T12:45:00.000Z');
  });

  it('treats a bare time as UTC when no zone is given', () => {
    expect(parseInTimeZone('2026-12-23T18:30:00', undefined).toISOString()).toBe('2026-12-23T18:30:00.000Z');
    expect(parseInTimeZone('2026-12-23T18:30:00', 'UTC').toISOString()).toBe('2026-12-23T18:30:00.000Z');
  });
});
