import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { AiGeneration } from './entities/ai-generation.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { UsageRange } from '../usage/usage-range';

const num = (v: unknown): number => Number(v) || 0;


/**
 * AI usage across the platform, for super admins: who uses how many tokens,
 * what they paid in credits, and what it cost us in provider fees.
 *
 * Read from ai_generations, which every AI path (AI Studio, compose, brand
 * learning) already writes with its tokens, credits and estimated cost.
 */
@Injectable()
export class AiUsageAdminService {
  constructor(
    @InjectRepository(AiGeneration)
    private readonly generations: Repository<AiGeneration>,
  ) {}


  /** The sums every breakdown shares. */
  private withSums(qb: SelectQueryBuilder<AiGeneration>) {
    return qb
      .addSelect('COUNT(*)', 'generations')
      .addSelect(`COUNT(*) FILTER (WHERE g.status = 'failed')`, 'failed')
      .addSelect(`COUNT(*) FILTER (WHERE g.modality = 'text')`, 'text')
      .addSelect(`COUNT(*) FILTER (WHERE g.modality = 'image')`, 'image')
      .addSelect(`COUNT(*) FILTER (WHERE g.modality IN ('video', 'enhance'))`, 'other')
      .addSelect('COALESCE(SUM(g.promptTokens), 0)', 'promptTokens')
      .addSelect('COALESCE(SUM(g.completionTokens), 0)', 'completionTokens')
      .addSelect('COALESCE(SUM(g.totalTokens), 0)', 'totalTokens')
      .addSelect('COALESCE(SUM(g.creditsSpent), 0)', 'credits')
      .addSelect('COALESCE(SUM(g.costUsd), 0)', 'costUsd')
      // How each generation was paid for, from params.billing (recorded since the
      // AI credit wallet split began; older rows have none and count as unsplit).
      .addSelect(`COALESCE(SUM((g.params->'billing'->>'creditsIncluded')::numeric), 0)`, 'creditsIncluded')
      .addSelect(`COALESCE(SUM((g.params->'billing'->>'creditsPurchased')::numeric), 0)`, 'creditsPurchased')
      .addSelect(`COALESCE(SUM((g.params->'billing'->>'revenueUsd')::numeric), 0)`, 'revenueUsd')
      // Provider cost of the included part, pro rata by credits.
      .addSelect(
        `COALESCE(SUM(CASE WHEN g.creditsSpent > 0 AND g.costUsd IS NOT NULL
           THEN g.costUsd * COALESCE((g.params->'billing'->>'creditsIncluded')::numeric, 0) / g.creditsSpent END), 0)`,
        'includedCostUsd',
      )
      .addSelect('MAX(g.createdAt)', 'lastUsedAt');
  }

  private sums(row: Record<string, any>) {
    const usd = (v: unknown) => Math.round(num(v) * 10000) / 10000;
    const credits = num(row.credits);
    const creditsIncluded = num(row.creditsIncluded);
    const creditsPurchased = num(row.creditsPurchased);
    const costUsd = usd(row.costUsd);
    const includedCostUsd = usd(row.includedCostUsd);
    const revenueUsd = usd(row.revenueUsd);
    const paidCostUsd = usd(costUsd - includedCostUsd);
    return {
      creditsIncluded,
      creditsPurchased,
      /** Credits from before the split was recorded. */
      creditsUnsplit: Math.max(0, credits - creditsIncluded - creditsPurchased),
      revenueUsd,
      includedCostUsd,
      paidCostUsd,
      /** Revenue from purchased credits less what serving all usage cost. */
      profitUsd: usd(revenueUsd - costUsd),
      generations: num(row.generations),
      failed: num(row.failed),
      text: num(row.text),
      image: num(row.image),
      other: num(row.other),
      promptTokens: num(row.promptTokens),
      completionTokens: num(row.completionTokens),
      totalTokens: num(row.totalTokens),
      credits: num(row.credits),
      costUsd,
      lastUsedAt: row.lastUsedAt ?? null,
    };
  }

  private base(range: UsageRange) {
    const qb = this.generations.createQueryBuilder('g').select([]).where('1 = 1');
    if (range.since) qb.andWhere('g.createdAt >= :since', { since: range.since });
    if (range.until) qb.andWhere('g.createdAt < :until', { until: range.until });
    return qb;
  }

  /** Every organization that used AI in the window, heaviest token use first. */
  async overview(range: UsageRange, q?: string) {
    const totalsRow = await this.withSums(this.base(range)).getRawOne();

    const qb = this.withSums(
      this.base(range)
        .leftJoin(Organization, 'o', 'o.id = g.organizationId')
        .addSelect('g.organizationId', 'organizationId')
        .addSelect('o.name', 'organizationName'),
    )
      .groupBy('g.organizationId')
      .addGroupBy('o.name')
      .orderBy('"totalTokens"', 'DESC')
      .addOrderBy('"generations"', 'DESC')
      .limit(500);
    if (q?.trim()) qb.andWhere('o.name ILIKE :q', { q: `%${q.trim()}%` });

    const models = await this.withSums(this.base(range).addSelect('g.model', 'model'))
      .groupBy('g.model')
      .orderBy('"totalTokens"', 'DESC')
      .getRawMany();

    const rows = await qb.getRawMany();
    const plans = await this.plansFor(rows.map((r) => r.organizationId));
    return {
      range: { from: range.from, to: range.to, days: range.days },
      totals: { ...this.sums(totalsRow ?? {}), organizations: rows.length },
      organizations: rows.map((r) => ({
        organizationId: r.organizationId,
        organizationName: r.organizationName ?? '(deleted organization)',
        planName: plans.get(r.organizationId)?.planName ?? null,
        ...this.sums(r),
      })),
      plans: this.byPlan(rows, plans),
      models: models.map((r) => ({ model: r.model ?? 'unknown', ...this.sums(r) })),
    };
  }

  /** One organization: its users, its models and its latest generations. */
  async organization(organizationId: string, range: UsageRange) {
    const org = await this.generations.manager.findOne(Organization, {
      where: { id: organizationId },
      select: ['id', 'name'],
    });
    if (!org) throw new NotFoundException('Organization not found');

    const scoped = () => this.base(range).andWhere('g.organizationId = :organizationId', { organizationId });

    const [totalsRow, users, models, recent] = await Promise.all([
      this.withSums(scoped()).getRawOne(),
      this.withSums(
        scoped()
          .leftJoin(User, 'u', 'u.id = g.userId')
          .addSelect('g.userId', 'userId')
          .addSelect('u.email', 'email')
          .addSelect('u.firstName', 'firstName')
          .addSelect('u.lastName', 'lastName'),
      )
        .groupBy('g.userId')
        .addGroupBy('u.email')
        .addGroupBy('u.firstName')
        .addGroupBy('u.lastName')
        .orderBy('"totalTokens"', 'DESC')
        .getRawMany(),
      this.withSums(scoped().addSelect('g.model', 'model'))
        .groupBy('g.model')
        .orderBy('"totalTokens"', 'DESC')
        .getRawMany(),
      (() => {
        const qb = this.generations
          .createQueryBuilder('g')
          .select([
            'g.id', 'g.modality', 'g.status', 'g.prompt', 'g.model', 'g.platform', 'g.userId', 'g.params',
            'g.promptTokens', 'g.completionTokens', 'g.totalTokens', 'g.creditsSpent', 'g.costUsd', 'g.createdAt',
          ])
          .where('g.organizationId = :organizationId', { organizationId });
        if (range.since) qb.andWhere('g.createdAt >= :since', { since: range.since });
        if (range.until) qb.andWhere('g.createdAt < :until', { until: range.until });
        return qb.orderBy('g.createdAt', 'DESC').take(50).getMany();
      })(),
    ]);

    return {
      range: { from: range.from, to: range.to, days: range.days },
      organization: org,
      totals: this.sums(totalsRow ?? {}),
      users: users.map((r) => ({
        userId: r.userId,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
        email: r.email ?? null,
        ...this.sums(r),
      })),
      models: models.map((r) => ({ model: r.model ?? 'unknown', ...this.sums(r) })),
      recent: recent.map(({ params, ...g }) => ({
        ...g,
        kind: params?.kind ?? null,
        prompt: g.prompt.length > 160 ? `${g.prompt.slice(0, 157)}…` : g.prompt,
        creditsSpent: num(g.creditsSpent),
        costUsd: g.costUsd == null ? null : num(g.costUsd),
      })),
    };
  }

  /** Each organization's current plan: the plan of its latest subscription. */
  private async plansFor(organizationIds: string[]) {
    const map = new Map<string, { planName: string; allowance: number | null }>();
    if (organizationIds.length === 0) return map;
    const rows: { organizationId: string; planName: string; allowance: string | null }[] =
      await this.generations.manager.query(
        `SELECT DISTINCT ON (s.organization_id)
                s.organization_id AS "organizationId",
                sp.name AS "planName",
                sp.limits->>'aiCreditsPerMonth' AS "allowance"
           FROM subscriptions s
           JOIN subscription_plans sp ON sp.id = s.plan_id
          WHERE s.organization_id = ANY($1)
          ORDER BY s.organization_id, s.created_at DESC`,
        [organizationIds],
      );
    for (const r of rows) {
      map.set(r.organizationId, {
        planName: r.planName,
        allowance: r.allowance == null || r.allowance === '' ? null : Number(r.allowance),
      });
    }
    return map;
  }

  /** Usage rolled up by plan, with each plan's monthly AI credit allowance. */
  private byPlan(rows: Record<string, any>[], plans: Map<string, { planName: string; allowance: number | null }>) {
    const groups = new Map<string, { planName: string; allowance: number | null; organizations: number; rows: Record<string, any>[] }>();
    for (const r of rows) {
      const plan = plans.get(r.organizationId);
      const key = plan?.planName ?? 'No plan';
      const group = groups.get(key) ?? { planName: key, allowance: plan?.allowance ?? null, organizations: 0, rows: [] };
      group.organizations += 1;
      group.rows.push(r);
      groups.set(key, group);
    }
    const fields = ['generations', 'failed', 'text', 'image', 'other', 'promptTokens', 'completionTokens', 'totalTokens',
      'credits', 'costUsd', 'creditsIncluded', 'creditsPurchased', 'revenueUsd', 'includedCostUsd'];
    return [...groups.values()]
      .map((g) => {
        const total: Record<string, any> = {};
        for (const f of fields) total[f] = g.rows.reduce((sum, r) => sum + num(r[f]), 0);
        total.lastUsedAt = g.rows.map((r) => r.lastUsedAt).filter(Boolean).sort().pop() ?? null;
        return { planName: g.planName, allowancePerMonth: g.allowance, organizations: g.organizations, ...this.sums(total) };
      })
      .sort((a, b) => b.costUsd - a.costUsd || b.credits - a.credits);
  }
}
