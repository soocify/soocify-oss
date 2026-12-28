import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Brackets, In, Repository } from 'typeorm';
import { PlatformType } from '../../common/enums';
import { InboxLead, InboxLeadSource } from './entities/inbox-lead.entity';
import { InboxThread } from './entities/inbox-thread.entity';
import { InboxMessage, InboxMessageDirection } from './entities/inbox-message.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { INBOX_INBOUND_EVENT, INBOX_OUTBOUND_EVENT, InboxInboundEvent, InboxOutboundEvent } from './inbox-auto-reply.events';
import {
  FlowNode,
  LeadFlow,
  LeadStage,
  LeadWorkflowTrigger,
  assigneesOf,
  normalizeFlows,
  normalizeStages,
  readFlows,
  readStages,
  runFlows,
} from './inbox-lead-pipeline';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { CreateInboxLeadDto, ListInboxLeadsQueryDto, UpdateInboxLeadDto } from './dto/inbox-lead.dto';

export interface LeadSettings {
  /** Save a lead when a customer sends an email address or phone number. Free: no AI. */
  autoCapture: boolean;
  /**
   * Phone numbers, emails and "@domain" entries that are never a lead: your own
   * numbers, staff, suppliers. A message from one of them, or the detail itself when
   * a customer writes it (say, your shop number), is ignored.
   */
  ignored: string[];
  /** The pipeline, in board order. New leads land in the first stage. */
  stages: LeadStage[];
  /** Workflows (boxes and arrows) that act on leads on their own. */
  flows: LeadFlow[];
}

/** What PATCH leads/settings accepts. */
export interface LeadSettingsPatch {
  autoCapture?: boolean;
  ignored?: string[];
  stages?: Array<Partial<LeadStage>>;
  flows?: unknown[];
  /** Where leads in a removed stage go. Needed when a removed stage still has leads. */
  moveRemovedTo?: string;
}

const DEFAULT_LEAD_SETTINGS = { autoCapture: true };
export const MAX_IGNORED = 200;
/** How many recent inbound messages are read for contact details. */
const SCAN_MESSAGES = 30;

/**
 * Leads: potential customers found in the inbox.
 *
 * A conversation can be saved as a lead by hand, and with auto-capture on, a lead is
 * created the moment a customer shares an email address or phone number. Contact
 * details are found with plain patterns, so capture costs no AI credits.
 */
@Injectable()
export class InboxLeadsService {
  private readonly logger = new Logger(InboxLeadsService.name);

  constructor(
    @InjectRepository(InboxLead) private readonly leadRepository: Repository<InboxLead>,
    @InjectRepository(InboxThread) private readonly threadRepository: Repository<InboxThread>,
    @InjectRepository(InboxMessage) private readonly messageRepository: Repository<InboxMessage>,
    @InjectRepository(Organization) private readonly organizationRepository: Repository<Organization>,
    private readonly realtime: RealtimeGateway,
  ) {}

  // --- Reading ---------------------------------------------------------------

  async list(organizationId: string, query: ListInboxLeadsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const qb = this.leadRepository
      .createQueryBuilder('lead')
      .leftJoin('lead.assignedTo', 'assignee')
      .addSelect(['assignee.id', 'assignee.firstName', 'assignee.lastName', 'assignee.email'])
      .where('lead.organizationId = :organizationId', { organizationId });

    if (query.status) qb.andWhere('lead.status = :status', { status: query.status });
    if (query.assignedToUserId) qb.andWhere('lead.assignedToUserId = :assignee', { assignee: query.assignedToUserId });
    if (query.search) {
      const term = `%${query.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      qb.andWhere(
        new Brackets((w) =>
          w
            .where('lead.name ILIKE :term', { term })
            .orWhere('lead.email ILIKE :term', { term })
            .orWhere('lead.phone ILIKE :term', { term })
            .orWhere('lead.company ILIKE :term', { term }),
        ),
      );
    }

    const [data, total] = await qb
      .orderBy('lead.lastContactAt', 'DESC', 'NULLS LAST')
      .addOrderBy('lead.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { data, total, page, limit, counts: await this.counts(organizationId) };
  }

  /** How many leads sit in each status, for the filter chips and the tab badge. */
  async counts(organizationId: string, stages?: LeadStage[]): Promise<Record<string, number>> {
    stages ??= (await this.getSettings(organizationId)).stages;
    const rows: Array<{ status: string; count: string }> = await this.leadRepository
      .createQueryBuilder('lead')
      .select('lead.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('lead.organizationId = :organizationId', { organizationId })
      .groupBy('lead.status')
      .getRawMany();
    const counts: Record<string, number> = Object.fromEntries(stages.map((s) => [s.key, 0]));
    counts.all = 0;
    for (const row of rows) {
      counts[row.status] = (counts[row.status] ?? 0) + Number(row.count);
      counts.all += Number(row.count);
    }
    return counts;
  }

  async get(organizationId: string, id: string): Promise<InboxLead> {
    const lead = await this.leadRepository.findOne({ where: { id, organizationId }, relations: ['assignedTo'] });
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  /**
   * Everything said with a lead: the conversation it was saved from (any channel), email
   * conversations with its address, and emails started from it. Newest conversation
   * first; each with its last 30 messages, oldest first.
   */
  async activity(organizationId: string, id: string) {
    const lead = await this.get(organizationId, id);
    const qb = this.threadRepository
      .createQueryBuilder('t')
      .where('t.organizationId = :organizationId', { organizationId })
      .andWhere(
        new Brackets((w) => {
          w.where(`t.metadata->>'leadId' = :leadId`, { leadId: lead.id });
          if (lead.threadId) w.orWhere('t.id = :threadId', { threadId: lead.threadId });
          if (lead.email) {
            w.orWhere('(t.platform = :email AND t.participantExternalId = :address)', {
              email: PlatformType.EMAIL,
              address: lead.email.toLowerCase(),
            });
          }
        }),
      )
      .orderBy('t.lastMessageAt', 'DESC', 'NULLS LAST')
      .take(10);
    const threads = await qb.getMany();
    if (!threads.length) return { threads: [] };
    // Last 30 per conversation, in one query.
    const messages: Array<{ id: string; thread_id: string; direction: string; text: string | null; sent_at: Date; author_name: string | null; status: string }> =
      await this.messageRepository.query(
        `SELECT id, thread_id, direction, text, sent_at, author_name, status FROM (
           SELECT m.*, row_number() OVER (PARTITION BY m.thread_id ORDER BY m.sent_at DESC) AS n
             FROM inbox_messages m WHERE m.thread_id = ANY($1::uuid[])
         ) x WHERE n <= 30 ORDER BY sent_at ASC`,
        [threads.map((t) => t.id)],
      );
    return {
      threads: threads.map((t) => ({
        id: t.id,
        platform: t.platform,
        channel: t.channel,
        subject: t.subject,
        participantName: t.participantName,
        status: t.status,
        lastMessageAt: t.lastMessageAt,
        messages: messages
          .filter((m) => m.thread_id === t.id)
          .map((m) => ({ id: m.id, direction: m.direction, text: m.text, sentAt: m.sent_at, authorName: m.author_name, status: m.status })),
      })),
    };
  }

  /** The lead saved from a conversation, or null. */
  findByThread(organizationId: string, threadId: string): Promise<InboxLead | null> {
    return this.leadRepository.findOne({ where: { organizationId, threadId } });
  }

  // --- Writing ---------------------------------------------------------------

  async create(organizationId: string, dto: CreateInboxLeadDto, userId: string): Promise<InboxLead> {
    await this.assertAssignee(organizationId, dto.assignedToUserId);
    const { stages } = await this.getSettings(organizationId);
    assertStage(stages, dto.status);
    const lead = await this.leadRepository.save(
      this.leadRepository.create({
        organizationId,
        name: dto.name,
        email: dto.email ?? null,
        phone: dto.phone ?? null,
        company: dto.company ?? null,
        jobTitle: dto.jobTitle ?? null,
        linkedinUrl: withScheme(dto.linkedinUrl),
        website: withScheme(dto.website),
        status: dto.status ?? stages[0].key,
        source: InboxLeadSource.MANUAL,
        value: dto.value != null ? String(dto.value) : null,
        currency: dto.currency ? dto.currency.toUpperCase() : null,
        notes: dto.notes ?? null,
        tags: cleanTags(dto.tags),
        assignedToUserId: dto.assignedToUserId ?? null,
        createdByUserId: userId,
        lastContactAt: new Date(),
      }),
    );
    this.changed(organizationId);
    return this.afterCreate(organizationId, lead);
  }

  /**
   * Save a conversation as a lead, filled in from the conversation: the person's name
   * and picture, and any email address or phone number they wrote. Saving the same
   * conversation again returns the existing lead.
   */
  async createFromThread(organizationId: string, threadId: string, userId: string): Promise<InboxLead> {
    const thread = await this.threadRepository.findOne({ where: { id: threadId, organizationId } });
    if (!thread) throw new NotFoundException('Conversation not found');
    const existing = await this.findByThread(organizationId, threadId);
    if (existing) return existing;

    const { ignored, stages } = await this.getSettings(organizationId);
    const contact = await this.contactFromThread(thread.id, ignoreMatcher(ignored));
    try {
      const lead = await this.leadRepository.save(
        this.leadRepository.create({
          organizationId,
          threadId: thread.id,
          name: (thread.participantName || 'Unknown').slice(0, 200),
          email: contact.email,
          phone: contact.phone,
          platform: thread.platform,
          channel: thread.channel,
          avatarUrl: thread.participantAvatarUrl?.slice(0, 1000) ?? null,
          status: stages[0].key,
          source: InboxLeadSource.MANUAL,
          tags: [],
          createdByUserId: userId,
          lastContactAt: thread.lastMessageAt ?? new Date(),
        }),
      );
      this.changed(organizationId);
      return this.afterCreate(organizationId, lead);
    } catch (error: any) {
      // Two people pressed "Save as lead" at once: the unique index kept one.
      if (error?.code === '23505') {
        const lead = await this.findByThread(organizationId, threadId);
        if (lead) return lead;
      }
      throw error;
    }
  }

  async update(organizationId: string, id: string, dto: UpdateInboxLeadDto): Promise<InboxLead> {
    const lead = await this.get(organizationId, id);
    await this.assertAssignee(organizationId, dto.assignedToUserId);
    if (dto.status !== undefined) assertStage((await this.getSettings(organizationId)).stages, dto.status);
    const hadValue = lead.value != null && Number(lead.value) > 0;

    if (dto.name !== undefined) lead.name = dto.name;
    if (dto.email !== undefined) lead.email = dto.email;
    if (dto.phone !== undefined) lead.phone = dto.phone;
    if (dto.company !== undefined) lead.company = dto.company;
    if (dto.jobTitle !== undefined) lead.jobTitle = dto.jobTitle;
    if (dto.linkedinUrl !== undefined) lead.linkedinUrl = withScheme(dto.linkedinUrl);
    if (dto.website !== undefined) lead.website = withScheme(dto.website);
    if (dto.value !== undefined) lead.value = dto.value === null ? null : String(dto.value);
    if (dto.currency !== undefined) lead.currency = dto.currency ? dto.currency.toUpperCase() : null;
    if (dto.notes !== undefined) lead.notes = dto.notes;
    if (dto.tags !== undefined) lead.tags = cleanTags(dto.tags);
    if (dto.assignedToUserId !== undefined) lead.assignedToUserId = dto.assignedToUserId;
    if (dto.status !== undefined && dto.status !== lead.status) {
      lead.status = dto.status;
      lead.lastContactAt = new Date();
    }
    // Drop the loaded relation so the column above wins on save.
    delete (lead as any).assignedTo;
    await this.leadRepository.save(lead);
    this.changed(organizationId);
    // A deal value entered for the first time can move the lead (unless the stage was set by hand just now).
    if (!hadValue && lead.value != null && Number(lead.value) > 0 && dto.status === undefined) {
      await this.advance(organizationId, lead, 'value_added');
    }
    return this.get(organizationId, id);
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const result = await this.leadRepository.delete({ id, organizationId });
    if (!result.affected) throw new NotFoundException('Lead not found');
    this.changed(organizationId);
  }

  /** Every lead (or one status) as CSV, safe to open in a spreadsheet. */
  async exportCsv(organizationId: string, status?: string): Promise<string> {
    const { stages } = await this.getSettings(organizationId);
    const stageLabel = (key: string) => stages.find((s) => s.key === key)?.label ?? key;
    const leads = await this.leadRepository.find({
      where: { organizationId, ...(status ? { status } : {}) },
      relations: ['assignedTo'],
      order: { createdAt: 'DESC' },
      take: 10000,
    });
    const header = ['Name', 'Email', 'Phone', 'Company', 'Job title', 'LinkedIn', 'Website', 'Status', 'Value', 'Currency', 'Platform', 'Source', 'Assigned to', 'Tags', 'Notes', 'Last contact', 'Created'];
    const rows = leads.map((l) => [
      l.name,
      l.email,
      l.phone,
      l.company,
      l.jobTitle,
      l.linkedinUrl,
      l.website,
      stageLabel(l.status),
      l.value,
      l.currency,
      l.platform,
      l.source,
      l.assignedTo ? [l.assignedTo.firstName, l.assignedTo.lastName].filter(Boolean).join(' ') || l.assignedTo.email : '',
      (l.tags || []).join('; '),
      l.notes,
      l.lastContactAt ? new Date(l.lastContactAt).toISOString() : '',
      new Date(l.createdAt).toISOString(),
    ]);
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  // --- Settings --------------------------------------------------------------

  async getSettings(organizationId: string): Promise<LeadSettings> {
    const org = await this.organizationRepository.findOne({ where: { id: organizationId }, select: ['id', 'settings'] });
    const raw = (org?.settings as any)?.inboxLeads || {};
    const stages = readStages(raw.stages);
    return {
      autoCapture: raw.autoCapture !== false && DEFAULT_LEAD_SETTINGS.autoCapture,
      ignored: Array.isArray(raw.ignored) ? raw.ignored.filter((v: unknown) => typeof v === 'string') : [],
      stages,
      flows: readFlows(raw.flows, raw.workflows, stages),
    };
  }

  async updateSettings(organizationId: string, patch: LeadSettingsPatch): Promise<LeadSettings> {
    const current = await this.getSettings(organizationId);
    const next: LeadSettings = { ...current };
    if (typeof patch.autoCapture === 'boolean') next.autoCapture = patch.autoCapture;
    if (Array.isArray(patch.ignored)) next.ignored = normalizeIgnored(patch.ignored);

    let moveFrom: string[] = [];
    if (Array.isArray(patch.stages)) {
      next.stages = normalizeStages(patch.stages, current.stages);
      const kept = new Set(next.stages.map((s) => s.key));
      const removed = current.stages.filter((s) => !kept.has(s.key));
      if (removed.length) {
        const counts = await this.counts(organizationId, current.stages);
        const occupied = removed.filter((s) => (counts[s.key] ?? 0) > 0);
        if (occupied.length) {
          if (!patch.moveRemovedTo || !kept.has(patch.moveRemovedTo)) {
            const list = occupied.map((s) => `${s.label} (${counts[s.key]})`).join(', ');
            throw new BadRequestException(`Some removed stages still have leads: ${list}. Choose a stage to move them to.`);
          }
          moveFrom = occupied.map((s) => s.key);
        }
      }
      // Steps naming a removed stage are blanked; the canvas asks for a new one.
      next.flows = readFlows(current.flows, null, next.stages);
    }
    if (Array.isArray(patch.flows)) {
      next.flows = normalizeFlows(patch.flows, next.stages);
      for (const userId of assigneesOf(next.flows)) await this.assertAssignee(organizationId, userId);
    }

    if (moveFrom.length) {
      await this.leadRepository.update({ organizationId, status: In(moveFrom) }, { status: patch.moveRemovedTo! });
    }
    // In-place jsonb edit, so other settings written meanwhile are kept.
    await this.organizationRepository.query(
      `UPDATE organizations
          SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{inboxLeads}', $2::jsonb, true)
        WHERE id = $1`,
      [organizationId, JSON.stringify(next)],
    );
    if (moveFrom.length || patch.stages) this.changed(organizationId);
    return next;
  }

  // --- Auto-capture ------------------------------------------------------------

  /**
   * New customer messages: if auto-capture is on and they shared an email address or
   * phone number, save (or update) the conversation's lead. Never throws.
   */
  @OnEvent(INBOX_INBOUND_EVENT, { async: true })
  async onInbound(event: InboxInboundEvent): Promise<void> {
    if (event.historical) {
      // Old mail: capture contact details, but run no workflows on it.
      await this.capture(event.organizationId, event.threadId).catch((error) =>
        this.logger.warn(`Lead capture failed for thread ${event.threadId}: ${error?.message}`),
      );
      return;
    }
    try {
      const before = await this.leadForThread(event.organizationId, event.threadId);
      await this.capture(event.organizationId, event.threadId);
      const after = await this.leadForThread(event.organizationId, event.threadId);
      if (!after) return;
      if (!before) {
        // Created just now because they shared a contact detail.
        const moved = await this.advance(event.organizationId, after, 'lead_created');
        await this.advance(event.organizationId, moved ? { ...after, status: moved } : after, 'contact_shared');
        return;
      }
      const moved = await this.advance(event.organizationId, after, 'customer_replied');
      if (!moved && ((!before.email && after.email) || (!before.phone && after.phone))) {
        await this.advance(event.organizationId, after, 'contact_shared');
      }
    } catch (error: any) {
      this.logger.warn(`Lead capture failed for thread ${event.threadId}: ${error?.message}`);
    }
  }

  /** A reply went out (person, AI auto-reply or email): run the "team replied" rules. */
  @OnEvent(INBOX_OUTBOUND_EVENT, { async: true })
  async onOutbound(event: InboxOutboundEvent): Promise<void> {
    try {
      const lead = event.leadId
        ? await this.leadRepository.findOne({ where: { id: event.leadId, organizationId: event.organizationId } })
        : event.threadId
          ? await this.leadForThread(event.organizationId, event.threadId)
          : null;
      if (lead) await this.advance(event.organizationId, lead, 'team_replied');
    } catch (error: any) {
      this.logger.warn(`Lead workflow failed after a reply in ${event.threadId}: ${error?.message}`);
    }
  }

  // --- Workflows ---------------------------------------------------------------

  /**
   * Run the workspace's workflows for `trigger` on one lead: move it, assign it, tag it.
   * Returns the stage it moved to, or null. Never moves a lead someone moved meanwhile.
   */
  async advance(
    organizationId: string,
    lead: InboxLead,
    trigger: LeadWorkflowTrigger,
    matches?: (node: FlowNode) => boolean,
    settings?: Pick<LeadSettings, 'stages' | 'flows'>,
  ): Promise<string | null> {
    const { stages, flows } = settings ?? (await this.getSettings(organizationId));
    const effect = runFlows(trigger, lead, stages, flows, matches);
    const patch: Partial<InboxLead> = {};
    if (effect.status) patch.status = effect.status;
    if (effect.assignTo && effect.assignTo !== lead.assignedToUserId && (await this.isMember(organizationId, effect.assignTo))) {
      patch.assignedToUserId = effect.assignTo;
    }
    const tags = Array.from(new Set([...(lead.tags || []), ...effect.tags])).slice(0, 20);
    if (tags.length !== (lead.tags || []).length) patch.tags = tags;
    if (!Object.keys(patch).length) return null;
    // A move is activity; for "no activity" runs the clock is left alone.
    if (patch.status && trigger !== 'inactive') patch.lastContactAt = new Date();
    const result = await this.leadRepository.update({ id: lead.id, organizationId, status: lead.status }, patch);
    if (!result.affected) return null;
    this.changed(organizationId);
    return patch.status ?? null;
  }

  /**
   * Hourly: "no activity for N days" rules. A lead moves once per sweep, by the first
   * rule that fits, and its last-contact time is left alone.
   */
  @Cron(CronExpression.EVERY_HOUR, { name: 'inbox-lead-inactive-rules' })
  async sweepInactive(): Promise<void> {
    try {
      const orgs: Array<{ id: string }> = await this.organizationRepository.query(
        `SELECT id FROM organizations
          WHERE settings->'inboxLeads'->'flows' @> '[{"nodes":[{"kind":"inactive"}]}]'::jsonb
             OR (settings->'inboxLeads'->'flows' IS NULL
                 AND settings->'inboxLeads'->'workflows' @> '[{"trigger":"inactive"}]'::jsonb)`,
      );
      for (const org of orgs) {
        const settings = await this.getSettings(org.id);
        const done = new Set<string>();
        for (const flow of settings.flows) {
          const start = flow.nodes.find((n) => n.type === 'trigger');
          if (!flow.enabled || start?.kind !== 'inactive') continue;
          const days = Number(start.config.days) || 7;
          const leads = await this.leadRepository
            .createQueryBuilder('lead')
            .where('lead.organizationId = :org', { org: org.id })
            .andWhere(`COALESCE(lead.lastContactAt, lead.createdAt) < now() - make_interval(days => :days)`, { days })
            .orderBy('lead.lastContactAt', 'ASC', 'NULLS FIRST')
            .take(500)
            .getMany();
          for (const lead of leads) {
            // One change per lead per sweep, so moves do not chain.
            if (done.has(lead.id)) continue;
            const changed = await this.advance(org.id, lead, 'inactive', (n) => n.id === start.id, { stages: settings.stages, flows: [flow] });
            if (changed) done.add(lead.id);
          }
        }
      }
    } catch (error: any) {
      this.logger.warn(`Inactive-lead workflows failed: ${error?.message}`);
    }
  }

  async capture(organizationId: string, threadId: string): Promise<'created' | 'updated' | 'skipped'> {
    const settings = await this.getSettings(organizationId);
    if (!settings.autoCapture) return 'skipped';
    const thread = await this.threadRepository.findOne({ where: { id: threadId, organizationId } });
    if (!thread) return 'skipped';
    const ignore = ignoreMatcher(settings.ignored);
    // The sender is on the ignore list (a WhatsApp sender id is their phone number).
    if (ignore.phone(thread.participantExternalId) || ignore.email(thread.participantExternalId)) return 'skipped';

    const contact = await this.contactFromThread(thread.id, ignore);
    // An email conversation already knows the sender's address.
    if (thread.platform === PlatformType.EMAIL && thread.participantExternalId && !ignore.email(thread.participantExternalId)) {
      contact.email = thread.participantExternalId.toLowerCase();
    }
    const existing = await this.findByThread(organizationId, thread.id);
    if (existing) {
      // Fill gaps only; never overwrite what the team typed.
      const patch: Partial<InboxLead> = { lastContactAt: thread.lastMessageAt ?? new Date() };
      if (!existing.email && contact.email) patch.email = contact.email;
      if (!existing.phone && contact.phone) patch.phone = contact.phone;
      if (existing.name === 'Unknown' && thread.participantName) patch.name = thread.participantName.slice(0, 200);
      await this.leadRepository.update({ id: existing.id }, patch);
      this.changed(organizationId);
      return 'updated';
    }
    if (!contact.email && !contact.phone) return 'skipped';

    try {
      await this.leadRepository.insert({
        organizationId,
        threadId: thread.id,
        name: (thread.participantName || 'Unknown').slice(0, 200),
        email: contact.email,
        phone: contact.phone,
        platform: thread.platform,
        channel: thread.channel,
        avatarUrl: thread.participantAvatarUrl?.slice(0, 1000) ?? null,
        status: settings.stages[0].key,
        source: InboxLeadSource.AUTO,
        tags: [],
        lastContactAt: thread.lastMessageAt ?? new Date(),
      });
    } catch (error: any) {
      if (error?.code === '23505') return 'updated'; // saved by someone else just now
      throw error;
    }
    this.changed(organizationId);
    return 'created';
  }

  // --- Helpers -----------------------------------------------------------------

  /** The newest email address and phone number the customer wrote in this conversation. */
  private async contactFromThread(
    threadId: string,
    ignore: IgnoreMatcher = ignoreMatcher([]),
  ): Promise<{ email: string | null; phone: string | null }> {
    const messages = await this.messageRepository.find({
      where: { threadId, direction: InboxMessageDirection.INBOUND },
      order: { sentAt: 'DESC' },
      take: SCAN_MESSAGES,
      select: ['id', 'text'],
    });
    let email: string | null = null;
    let phone: string | null = null;
    for (const message of messages) {
      const found = extractContacts(message.text || '');
      email ??= found.emails.find((e) => !ignore.email(e)) ?? null;
      phone ??= found.phones.find((p) => !ignore.phone(p)) ?? null;
      if (email && phone) break;
    }
    return { email, phone };
  }

  /** The lead for a conversation: saved from it, or the lead an email thread was started for. */
  private async leadForThread(organizationId: string, threadId: string): Promise<InboxLead | null> {
    const lead = await this.findByThread(organizationId, threadId);
    if (lead) return lead;
    const thread = await this.threadRepository.findOne({ where: { id: threadId, organizationId }, select: ['id', 'metadata'] });
    const leadId = thread?.metadata?.leadId;
    return leadId ? this.leadRepository.findOne({ where: { id: leadId, organizationId } }) : null;
  }

  /** "Lead created" workflows; returns the lead as they left it. */
  private async afterCreate(organizationId: string, lead: InboxLead): Promise<InboxLead> {
    try {
      const before = { status: lead.status, assignedToUserId: lead.assignedToUserId, tags: lead.tags };
      await this.advance(organizationId, lead, 'lead_created');
      const after = await this.leadRepository.findOne({ where: { id: lead.id } });
      if (after && JSON.stringify(before) !== JSON.stringify({ status: after.status, assignedToUserId: after.assignedToUserId, tags: after.tags })) {
        return after;
      }
    } catch (error: any) {
      this.logger.warn(`Lead workflows failed for new lead ${lead.id}: ${error?.message}`);
    }
    return lead;
  }

  private async isMember(organizationId: string, userId: string): Promise<boolean> {
    const [member] = await this.leadRepository.query(
      `SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2 AND is_active = true LIMIT 1`,
      [organizationId, userId],
    );
    return Boolean(member);
  }

  private async assertAssignee(organizationId: string, userId: string | null | undefined): Promise<void> {
    if (!userId) return;
    const [member] = await this.leadRepository.query(
      `SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2 AND is_active = true LIMIT 1`,
      [organizationId, userId],
    );
    if (!member) throw new BadRequestException('That person is not a member of this workspace.');
  }

  private changed(organizationId: string): void {
    this.realtime.emitOrgChanged(organizationId, ['inbox-leads']);
  }
}

// ---------------------------------------------------------------------------

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/i;
/**
 * A phone number: an optional +, then 9–15 digits that may be split by spaces, dots,
 * dashes or brackets. Nine digits at least, so prices, dates and order numbers
 * ("Rs 12,500", "2026-12-27", "#4521") are not taken for one.
 */
const PHONE = /(?:\+|\b)\d[\d\s().-]{7,20}\d\b/g;

/** Every email address and phone number in a message, in order. */
export function extractContacts(text: string): { emails: string[]; phones: string[] } {
  const emails = (text.match(new RegExp(EMAIL.source, 'gi')) || []).map((e) => e.toLowerCase());
  const phones: string[] = [];
  for (const candidate of text.match(PHONE) || []) {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) continue;
    // A date like 2026-12-27 or 27.12.2026 is not a phone number.
    if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$|^\d{1,2}[-./]\d{1,2}[-./]\d{4}$/.test(candidate.trim())) continue;
    phones.push((candidate.trim().startsWith('+') ? '+' : '') + digits);
  }
  return { emails, phones };
}

/** The first email address and phone number in a message. */
export function extractContact(text: string): { email: string | null; phone: string | null } {
  const { emails, phones } = extractContacts(text);
  return { email: emails[0] ?? null, phone: phones[0] ?? null };
}

export interface IgnoreMatcher {
  email: (value: string | null | undefined) => boolean;
  phone: (value: string | null | undefined) => boolean;
}

/**
 * Tests against the ignore list. Phones match on their last digits (8 at least), so
 * "+977 9801234567", "9801234567" and "009779801234567" are the same number.
 * "@example.com" ignores a whole email domain.
 */
export function ignoreMatcher(entries: string[]): IgnoreMatcher {
  const emails = new Set<string>();
  const domains: string[] = [];
  const phones: string[] = [];
  for (const entry of entries) {
    const value = entry.trim().toLowerCase();
    if (value.startsWith('@')) domains.push(value);
    else if (value.includes('@')) emails.add(value);
    else phones.push(value.replace(/\D/g, ''));
  }
  const samePhone = (a: string, b: string) => {
    const n = Math.min(a.length, b.length);
    return n >= 8 && a.slice(-n) === b.slice(-n);
  };
  return {
    email: (value) => {
      const v = (value || '').trim().toLowerCase();
      return Boolean(v) && v.includes('@') && (emails.has(v) || domains.some((d) => v.endsWith(d)));
    },
    phone: (value) => {
      const digits = (value || '').replace(/\D/g, '');
      return digits.length >= 8 && phones.some((p) => samePhone(p, digits));
    },
  };
}

/** Clean, de-duplicate and check ignore-list entries; refuses anything that is not an email, @domain or phone. */
export function normalizeIgnored(entries: string[]): string[] {
  const out = new Set<string>();
  const bad: string[] = [];
  for (const raw of entries) {
    const value = String(raw).trim();
    if (!value) continue;
    if (/^@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(value) || /^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(value)) {
      out.add(value.toLowerCase());
    } else if (/^\+?[0-9 ()\-.]{7,30}$/.test(value) && value.replace(/\D/g, '').length >= 8 && value.replace(/\D/g, '').length <= 15) {
      out.add((value.startsWith('+') ? '+' : '') + value.replace(/\D/g, ''));
    } else {
      bad.push(value);
    }
  }
  if (bad.length) {
    throw new BadRequestException(
      `Not a phone number, email or @domain: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ` and ${bad.length - 5} more` : ''}`,
    );
  }
  if (out.size > MAX_IGNORED) throw new BadRequestException(`The ignore list holds up to ${MAX_IGNORED} entries.`);
  return Array.from(out);
}

/** "linkedin.com/in/x" → "https://linkedin.com/in/x"; null stays null. */
function withScheme(url: string | null | undefined): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function cleanTags(tags: string[] | undefined): string[] {
  return Array.from(new Set((tags || []).map((t) => String(t).trim()).filter(Boolean))).slice(0, 20);
}

/** CSV cell, quoted, with formula-looking text defused for spreadsheets. */
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function assertStage(stages: LeadStage[], status: string | undefined): void {
  if (status !== undefined && !stages.some((s) => s.key === status)) {
    throw new BadRequestException('That stage is not in this workspace\'s pipeline.');
  }
}
