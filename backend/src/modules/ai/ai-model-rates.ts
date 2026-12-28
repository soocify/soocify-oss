import { AiModality } from './entities/ai-generation.entity';

/**
 * What a generation actually costs us, as opposed to what it is billed at.
 *
 * These are provider list prices and they change: treat the numbers as a
 * starting point to be checked against the provider's pricing page, not as
 * fact. They exist so an administrator can see margin — credits charged
 * against money spent — because a credit price set by guesswork is only
 * visible as a mistake once the two are side by side.
 *
 * Text is priced per million tokens, split by input and output. Images are
 * priced per image, because that is how image endpoints bill: token counts
 * are usually absent from their responses.
 */
export interface TextRate {
  /** USD per 1,000,000 input tokens. */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
}

export const TEXT_RATES: Record<string, TextRate> = {
  'gpt-4o-mini': { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  'gpt-4o': { inputPerMillion: 2.5, outputPerMillion: 10 },
  'gpt-4.1-mini': { inputPerMillion: 0.4, outputPerMillion: 1.6 },
  'gpt-4.1': { inputPerMillion: 2, outputPerMillion: 8 },
};

/** USD per image produced, by model. */
export const IMAGE_RATES: Record<string, number> = {
  'gpt-image-1': 0.04,
  'gpt-image-1-mini': 0.01,
  'gpt-image-2': 0.06,
};

/** Used when a model is not in the tables above, so cost is never silently zero. */
export const FALLBACK_TEXT_RATE: TextRate = { inputPerMillion: 0.5, outputPerMillion: 1.5 };
export const FALLBACK_IMAGE_RATE = 0.04;

/**
 * Best estimate of what one generation cost, in USD.
 *
 * Returns null for video and enhancement. A provider is wired for both now, but
 * neither bills per token or per image — the charge depends on the model, the
 * clip length and the hardware it ran on, and the job response does not report
 * it. A made-up number here would quietly become the basis of a pricing
 * decision, which is worse than an honest absence. `creditsSpent` on the row is
 * what those runs are measured by.
 */
export function estimateCostUsd(params: {
  modality: AiModality;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  outputCount: number;
}): number | null {
  const { modality, model, promptTokens, completionTokens, outputCount } = params;

  // Neither reports what it cost, and both would otherwise fall through to the
  // token branch below and return a number derived from zero tokens.
  if (modality === 'video' || modality === 'enhance') return null;

  if (modality === 'image') {
    const rate = (model ? IMAGE_RATES[model] : undefined) ?? FALLBACK_IMAGE_RATE;
    return round(rate * Math.max(1, outputCount));
  }

  const rate = (model ? TEXT_RATES[model] : undefined) ?? FALLBACK_TEXT_RATE;
  const input = ((promptTokens ?? 0) / 1_000_000) * rate.inputPerMillion;
  const output = ((completionTokens ?? 0) / 1_000_000) * rate.outputPerMillion;
  return round(input + output);
}

/** Six decimals: a single cheap caption costs far less than a cent. */
function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
