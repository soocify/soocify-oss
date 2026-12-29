import { describe, expect, it } from 'vitest';
import { NEUTRAL, canvasFilter, colourGains, full, isNeutral, toneCurve } from '../colour';

describe('colour pipeline', () => {
  it('treats the defaults as neutral and fills in missing fields', () => {
    expect(isNeutral(undefined)).toBe(true);
    expect(isNeutral({ brightness: 0.1 })).toBe(false);
    expect(full({ contrast: 1.2 })).toEqual({ ...NEUTRAL, contrast: 1.2 });
  });

  it('warms by raising red and lowering blue (same formula as the server render)', () => {
    const g = colourGains(1, 0);
    expect(g.r).toBeCloseTo(1.25);
    expect(g.b).toBeCloseTo(0.75);
    expect(colourGains(0, 0)).toEqual({ r: 1, g: 1, b: 1 });
  });

  it('has no tone curve when neutral, and a rising curve from 0 to 1 otherwise', () => {
    expect(toneCurve(0, 0)).toBeNull();
    for (const [s, h] of [[0.5, 0], [-1, 1], [1, -1]]) {
      const curve = toneCurve(s, h)!;
      expect(curve[0][0]).toBe(0);
      expect(curve[curve.length - 1][0]).toBe(1);
      for (let i = 1; i < curve.length; i++) expect(curve[i][1]).toBeGreaterThanOrEqual(curve[i - 1][1]);
    }
    expect(toneCurve(1, 0)![1][1]).toBeGreaterThan(0.25); // lifting shadows brightens the darks
  });

  it('adds no filter for a neutral clip', () => {
    expect(canvasFilter(undefined)).toBe('none');
  });
});
