import { registerAs } from '@nestjs/config';

/**
 * What a competitor refresh costs, and the ceiling on how much work one can do.
 *
 * Priced in two parts because the cost genuinely has two parts. Reading the profile is a
 * fixed page load; reading the posts is not — the scraper pages through the timeline
 * until it reaches the window, so a competitor posting daily costs many times what a
 * quiet one does. Measured against live Pages, both platforms land near 130KB per post:
 * a 19-post Instagram sync moves about 2.6MB, and each Facebook timeline page is roughly
 * 1MB for eight posts. A flat per-account price would overcharge the quiet accounts and
 * undercharge the busy ones by a wide margin.
 *
 * Defaults are set so a typical 20-post daily sync costs about $0.025 — a little above
 * residential bandwidth at retail, leaving margin without making daily tracking of a
 * dozen competitors expensive.
 */
export default registerAs('competitors', () => ({
  /** Charged once per run, covering the profile read, whether or not posts come back. */
  baseCost: Number(process.env.COMPETITOR_SYNC_BASE_COST || 0.005),

  /** Charged per post returned by the run. */
  perPostCost: Number(process.env.COMPETITOR_SYNC_POST_COST || 0.001),

  /**
   * Upper bound on what a single run can charge.
   *
   * A competitor that suddenly posts hundreds of times, or a bug in the pagination loop,
   * should not be able to empty a balance in one run.
   */
  maxCostPerRun: Number(process.env.COMPETITOR_SYNC_MAX_COST || 0.25),
}));
