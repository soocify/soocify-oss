import { checkSpend, daysLeftInMonth, lifetimeAsDaily, LimitSettings, SpendPicture } from './ad-limits';

const person = { type: 'user' as const, id: 'u', label: 'Pat' };
const claude = { type: 'api_key' as const, id: 'k', label: 'Claude' };
const none: LimitSettings = { currency: null, dailyLimit: null, monthlyLimit: null, maxCampaignDailyBudget: null, aiMayLaunch: true };
const picture = (over: Partial<SpendPicture> = {}): SpendPicture => ({
  currency: 'USD', committedDaily: 10, additionalDaily: 5, campaignDaily: 5, monthToDateSpend: 100, daysLeftInMonth: 10, ...over,
});

describe('checkSpend', () => {
  it('lets a person launch when no limits are set', () => {
    expect(checkSpend(none, person, picture()).allowed).toBe(true);
  });

  it('never lets an assistant spend without a daily limit', () => {
    expect(checkSpend(none, claude, picture())).toMatchObject({ allowed: false });
  });

  it('blocks assistants entirely when the workspace says so', () => {
    const verdict = checkSpend({ ...none, dailyLimit: 1000, aiMayLaunch: false }, claude, picture());
    expect(verdict).toMatchObject({ allowed: false });
  });

  it('enforces the daily limit on what would be running', () => {
    const settings = { ...none, currency: 'USD', dailyLimit: 20 };
    expect(checkSpend(settings, claude, picture({ committedDaily: 10, additionalDaily: 10 })).allowed).toBe(true);
    expect(checkSpend(settings, claude, picture({ committedDaily: 10, additionalDaily: 10.01 })).allowed).toBe(false);
  });

  it('enforces the per-campaign maximum and the monthly projection', () => {
    expect(checkSpend({ ...none, maxCampaignDailyBudget: 4 }, person, picture()).allowed).toBe(false);
    // 100 spent + 15/day * 10 days = 250
    expect(checkSpend({ ...none, monthlyLimit: 250 }, person, picture()).allowed).toBe(true);
    expect(checkSpend({ ...none, monthlyLimit: 249 }, person, picture()).allowed).toBe(false);
  });

  it('refuses a currency the limits are not in', () => {
    expect(checkSpend({ ...none, currency: 'NPR', dailyLimit: 5000 }, claude, picture()).allowed).toBe(false);
  });
});

describe('helpers', () => {
  it('counts days left including today', () => {
    expect(daysLeftInMonth(new Date('2026-12-21T10:00:00Z'))).toBe(11);
    expect(daysLeftInMonth(new Date('2026-02-28T10:00:00Z'))).toBe(1);
  });

  it('spreads a lifetime budget over the days left', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    expect(lifetimeAsDaily(100, '2026-12-11T00:00:00Z', now)).toBe(10);
    expect(lifetimeAsDaily(100, null, now)).toBe(100);
  });
});
