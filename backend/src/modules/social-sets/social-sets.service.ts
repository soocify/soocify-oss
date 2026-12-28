import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Client } from '../clients/entities/client.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SocialSet } from './entities/social-set.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';

export interface SocialSetInput {
  name?: string;
  color?: string;
  emoji?: string | null;
  accountIds?: string[];
  clientId?: string | null;
}

const MAX_SETS = 50;

@Injectable()
export class SocialSetsService {
  constructor(
    @InjectRepository(SocialSet) private readonly sets: Repository<SocialSet>,
    @InjectRepository(SocialAccount) private readonly accounts: Repository<SocialAccount>,
  ) {}

  /** Sets in this workspace. An account that was disconnected simply drops out of its sets. */
  async list(organizationId: string, clientId?: string | null): Promise<SocialSet[]> {
    const rows = await this.sets.find({
      where: { organizationId, ...(clientId ? { clientId } : {}) },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
    const live = await this.liveAccountIds(organizationId, rows.flatMap((r) => r.accountIds));
    return rows.map((r) => ({ ...r, accountIds: r.accountIds.filter((id) => live.has(id)) }));
  }

  async create(organizationId: string, userId: string | null, input: SocialSetInput): Promise<SocialSet> {
    const count = await this.sets.count({ where: { organizationId } });
    if (count >= MAX_SETS) throw new BadRequestException(`A workspace can have up to ${MAX_SETS} social sets.`);
    const name = this.cleanName(input.name);
    await this.assertClient(organizationId, input.clientId);
    const accountIds = await this.validAccounts(organizationId, input.accountIds);
    const set = this.sets.create({
      organizationId,
      clientId: input.clientId || null,
      name,
      color: this.cleanColor(input.color),
      emoji: input.emoji ? String(input.emoji).slice(0, 8) : null,
      accountIds,
      sortOrder: count,
      createdById: userId,
    });
    return this.sets.save(set);
  }

  async update(organizationId: string, id: string, input: SocialSetInput): Promise<SocialSet> {
    const set = await this.sets.findOne({ where: { id, organizationId } });
    if (!set) throw new NotFoundException('That social set no longer exists.');
    if (input.name !== undefined) set.name = this.cleanName(input.name);
    if (input.color !== undefined) set.color = this.cleanColor(input.color);
    if (input.emoji !== undefined) set.emoji = input.emoji ? String(input.emoji).slice(0, 8) : null;
    if (input.accountIds !== undefined) set.accountIds = await this.validAccounts(organizationId, input.accountIds);
    if (input.clientId) await this.assertClient(organizationId, input.clientId);
    if (input.clientId !== undefined) set.clientId = input.clientId || null;
    return this.sets.save(set);
  }

  async reorder(organizationId: string, ids: string[]): Promise<void> {
    await Promise.all(ids.map((id, i) => this.sets.update({ id, organizationId }, { sortOrder: i })));
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const result = await this.sets.delete({ id, organizationId });
    if (!result.affected) throw new NotFoundException('That social set no longer exists.');
  }

  private cleanName(name?: string): string {
    const clean = String(name ?? '').trim().slice(0, 80);
    if (!clean) throw new BadRequestException('Give the set a name.');
    return clean;
  }

  private cleanColor(color?: string): string {
    return /^#[0-9a-f]{3,8}$/i.test(color || '') ? (color as string) : '#F97316';
  }

  private async assertClient(organizationId: string, clientId?: string | null): Promise<void> {
    if (!clientId) return;
    const found = await this.sets.manager.getRepository(Client).exist({ where: { id: clientId, organizationId } });
    if (!found) throw new NotFoundException('Client not found');
  }

  /** Only this workspace's accounts can go in its sets. */
  private async validAccounts(organizationId: string, ids?: string[]): Promise<string[]> {
    const unique = Array.from(new Set((ids || []).filter((id) => typeof id === 'string'))).slice(0, 100);
    if (!unique.length) throw new BadRequestException('Pick at least one account for the set.');
    const live = await this.liveAccountIds(organizationId, unique);
    const kept = unique.filter((id) => live.has(id));
    if (!kept.length) throw new BadRequestException('None of those accounts belong to this workspace.');
    return kept;
  }

  private async liveAccountIds(organizationId: string, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.accounts.find({
      where: { organizationId, id: In(Array.from(new Set(ids))) },
      select: ['id'],
    });
    return new Set(rows.map((r) => r.id));
  }
}
