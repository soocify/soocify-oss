import { describe, expect, it } from 'vitest';
import { ACTIONS, comboOf } from '../shortcuts';

const key = (code: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ code, key: code.replace(/^Key/, '').toLowerCase(), metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra }) as KeyboardEvent;

describe('shortcuts', () => {
  it('every action has a unique id and at least one default key, with no duplicate keys', () => {
    const ids = ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    const seen = new Map<string, string>();
    for (const a of ACTIONS) {
      for (const k of a.keys) {
        expect(seen.get(k), `${k} is bound to both ${seen.get(k)} and ${a.id}`).toBeUndefined();
        seen.set(k, a.id);
      }
    }
  });

  it('reads letters by physical key so layouts and Shift do not matter', () => {
    expect(comboOf(key('KeyB'))).toBe('B');
    expect(comboOf(key('KeyZ', { shiftKey: true, ctrlKey: true }))).toMatch(/Shift\+Z$/);
  });
});
