/**
 * The spend rules, as a pure function of the numbers, so they can be tested
 * without Meta or a database.
 */

export interface AdActor {
  type: 'user' | 'api_key';
  id: string | null;
  label: string | null;
}

export interface LimitSettings {
  currency: string | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  maxCampaignDailyBudget: number | null;
  aiMayLaunch: boolean;
}

export interface SpendPicture {
  /** The ad account's currency. */
  currency: string;
  /** What everything already running is set to spend per day, across the workspace. */
  committedDaily: number;
  /** What this action would add per day. */
  additionalDaily: number;
  /** The daily budget the campaign itself would have afterwards. */
  campaignDaily: number;
  /** Spent so far this calendar month, across the workspace. */
  monthToDateSpend: number;
  /** Days left in the month, today included. */
  daysLeftInMonth: number;
}

export type LimitVerdict = { allowed: true } | { allowed: false; reason: string };

const fmt = (amount: number, currency: string) => `${amount.toFixed(2)} ${currency}`;

/** May this action start, resume or raise spending? */
export function checkSpend(settings: LimitSettings, actor: AdActor, picture: SpendPicture): LimitVerdict {
  const isAssistant = actor.type === 'api_key';

  if (isAssistant && !settings.aiMayLaunch) {
    return {
      allowed: false,
      reason:
        'This workspace does not let AI assistants or API keys start spending. The campaign is saved paused; a person can launch it in Soocify.',
    };
  }

  const hasAnyLimit =
    settings.dailyLimit !== null || settings.monthlyLimit !== null || settings.maxCampaignDailyBudget !== null;

  // An assistant never spends without a ceiling someone chose.
  if (isAssistant && settings.dailyLimit === null) {
    return {
      allowed: false,
      reason:
        'Set a daily ad spend limit in Soocify (Ads → Spend limits) before AI assistants can launch or raise budgets. The campaign is saved paused.',
    };
  }

  if (!hasAnyLimit) return { allowed: true };

  if (settings.currency && settings.currency !== picture.currency) {
    return {
      allowed: false,
      reason: `Spend limits are set in ${settings.currency}, but this ad account spends in ${picture.currency}. Set the limits in ${picture.currency} or use an ad account in ${settings.currency}.`,
    };
  }
  const currency = settings.currency || picture.currency;

  if (settings.maxCampaignDailyBudget !== null && picture.campaignDaily > settings.maxCampaignDailyBudget + 1e-9) {
    return {
      allowed: false,
      reason: `This campaign would spend ${fmt(picture.campaignDaily, currency)} a day; the most any one campaign may spend is ${fmt(settings.maxCampaignDailyBudget, currency)}.`,
    };
  }

  const newDaily = picture.committedDaily + picture.additionalDaily;
  if (settings.dailyLimit !== null && newDaily > settings.dailyLimit + 1e-9) {
    return {
      allowed: false,
      reason: `That would take running campaigns to ${fmt(newDaily, currency)} a day, over the daily limit of ${fmt(settings.dailyLimit, currency)} (${fmt(picture.committedDaily, currency)} already running).`,
    };
  }

  if (settings.monthlyLimit !== null) {
    const projected = picture.monthToDateSpend + newDaily * Math.max(1, picture.daysLeftInMonth);
    if (projected > settings.monthlyLimit + 1e-9) {
      return {
        allowed: false,
        reason: `At ${fmt(newDaily, currency)} a day this month would reach about ${fmt(projected, currency)} (${fmt(picture.monthToDateSpend, currency)} spent so far), over the monthly limit of ${fmt(settings.monthlyLimit, currency)}.`,
      };
    }
  }

  return { allowed: true };
}

/** Days left in the current month, today included, in UTC. */
export function daysLeftInMonth(now = new Date()): number {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return end.getUTCDate() - now.getUTCDate() + 1;
}

/** A lifetime budget expressed per day over the days it has left. */
export function lifetimeAsDaily(lifetime: number, endTime?: string | null, now = Date.now()): number {
  if (!endTime) return lifetime; // no end: count it all against today, the safe side
  const days = Math.max(1, Math.ceil((new Date(endTime).getTime() - now) / 86400000));
  return lifetime / days;
}

/** Currencies Meta counts in whole units rather than hundredths. */
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'HUF', 'TWD', 'PYG', 'IDR', 'COP', 'CRC', 'UGX']);

/** Meta budgets are in the currency's smallest unit; this converts both ways. */
export function minorFactor(currency: string): number {
  return ZERO_DECIMAL.has((currency || '').toUpperCase()) ? 1 : 100;
}
