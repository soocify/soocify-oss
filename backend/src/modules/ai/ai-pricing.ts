import { AiModality } from './entities/ai-generation.entity';

/**
 * Credits charged per generation, by modality.
 *
 * Deliberately not one flat rate. What these cost a provider differs by orders
 * of magnitude — text is fractions of a cent, an image is cents, a video clip
 * is dollars — so a single "credit" would either give video away or make text
 * absurd. Video is priced here even though no video provider is wired yet, so
 * that turning one on is a configuration change rather than a pricing decision
 * made under pressure.
 */
export const AI_CREDIT_COST: Record<AiModality, number> = {
  text: 1,
  image: 5,
  video: 50,
  // Cheaper than generating an image: the model is improving a frame that already
  // exists rather than inventing one, and it is the operation people run
  // repeatedly on the same asset while fitting it to several platforms.
  enhance: 3,
};

/** Cost for a request, which may ask for several variants at once. */
export function creditsFor(modality: AiModality, variants = 1): number {
  return AI_CREDIT_COST[modality] * Math.max(1, variants);
}
