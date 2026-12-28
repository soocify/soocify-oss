import { InboxChannel } from './entities/inbox-thread.entity';
import { InboxMessageDirection } from './entities/inbox-message.entity';
import {
  InboxAutoReplyService,
  buildReplyPrompt,
  resolveAutoReplySettings,
} from './inbox-auto-reply.service';

describe('resolveAutoReplySettings', () => {
  it('is off and suggest-only by default', () => {
    expect(resolveAutoReplySettings(undefined)).toEqual({
      enabled: false,
      mode: 'suggest',
      channels: ['comment', 'dm'],
      instructions: '',
      maxPerThreadPerDay: 3,
      knowledgeSources: [],
    });
  });

  it('drops unknown channels and clamps the daily limit', () => {
    const s = resolveAutoReplySettings({ enabled: true, mode: 'auto', channels: ['dm', 'email', 'dm'], maxPerThreadPerDay: 999 });
    expect(s.channels).toEqual(['dm']);
    expect(s.maxPerThreadPerDay).toBe(100);
    // 0 is "no daily limit", not clamped up to 1.
    expect(resolveAutoReplySettings({ maxPerThreadPerDay: 0 }).maxPerThreadPerDay).toBe(0);
    expect(s.mode).toBe('auto');
  });
});

describe('buildReplyPrompt', () => {
  it('carries the conversation, the instructions and the no-invention rule', () => {
    const { systemPrompt, userPrompt } = buildReplyPrompt(
      { platform: 'instagram' as any, channel: InboxChannel.COMMENT, subject: 'Summer drop', participantName: 'Maya', socialAccount: { accountName: 'Bloom' } },
      [
        { direction: InboxMessageDirection.INBOUND, text: 'Is the orange one in stock?', authorName: 'Maya' },
      ],
      resolveAutoReplySettings({ instructions: 'Restock is every Friday.' }),
      null,
    );
    expect(systemPrompt).toMatch(/Never invent prices/);
    expect(systemPrompt).toMatch(/needsHuman/);
    expect(userPrompt).toContain('Maya: Is the orange one in stock?');
    expect(userPrompt).toContain('Restock is every Friday.');
    expect(userPrompt).toMatch(/public comment/);
  });
});

describe('InboxAutoReplyService.handleInbound', () => {
  const thread = {
    id: 't1', organizationId: 'o1', platform: 'instagram', channel: InboxChannel.DM,
    subject: null, participantName: 'Sam', metadata: {}, socialAccount: { accountName: 'Bloom', clientId: null },
  };
  const fresh = { id: 'm1', direction: InboxMessageDirection.INBOUND, text: 'Hi, do you ship to Abu Dhabi?', sentAt: new Date(), authorName: 'Sam' };

  function make(opts: { settings?: any; latest?: any; ai?: any } = {}) {
    const orgRepo = { findOne: jest.fn().mockResolvedValue({ id: 'o1', settings: { inboxAutoReply: opts.settings ?? { enabled: true, mode: 'auto' } } }), query: jest.fn() };
    const threadRepo = { findOne: jest.fn().mockResolvedValue(thread), query: jest.fn().mockResolvedValue(undefined) };
    const countQb = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getCount: jest.fn().mockResolvedValue(0) };
    const messageRepo = {
      findOne: jest.fn().mockResolvedValue(opts.latest === undefined ? fresh : opts.latest),
      find: jest.fn().mockResolvedValue([fresh]),
      createQueryBuilder: jest.fn().mockReturnValue(countQb),
    };
    const profileRepo = { findOne: jest.fn().mockResolvedValue(null) };
    const genRepo = { create: jest.fn((x) => x), save: jest.fn().mockResolvedValue({ id: 'g1' }) };
    const inbox = { reply: jest.fn().mockResolvedValue({}) };
    const provider = { generateJson: jest.fn().mockResolvedValue({ value: opts.ai ?? { reply: 'Yes! We ship across the UAE.', needsHuman: false }, model: 'm' }) };
    const credits = { assertAffordable: jest.fn().mockResolvedValue({}), spend: jest.fn().mockResolvedValue({ charge: { included: 1, purchased: 0, revenueUsd: 0 } }) };
    const realtime = { emitInboxMessage: jest.fn() };
    const svc = new InboxAutoReplyService(threadRepo as any, messageRepo as any, orgRepo as any, profileRepo as any, genRepo as any, inbox as any, provider as any, credits as any, realtime as any, { get: () => 'test-secret' } as any);
    return { svc, inbox, provider, credits, threadRepo };
  }

  it('does nothing while switched off', async () => {
    const { svc, provider } = make({ settings: { enabled: false } });
    expect(await svc.handleInbound('o1', 't1')).toBe('skipped');
    expect(provider.generateJson).not.toHaveBeenCalled();
  });

  it('sends automatically in auto mode and charges one credit', async () => {
    const { svc, inbox, credits } = make();
    expect(await svc.handleInbound('o1', 't1')).toBe('sent');
    expect(inbox.reply).toHaveBeenCalledWith('o1', 't1', 'Yes! We ship across the UAE.', null, expect.objectContaining({ autoReply: true }));
    expect(credits.spend).toHaveBeenCalledWith('o1', 1);
  });

  it('keeps a draft instead of sending when a person is needed', async () => {
    const { svc, inbox, threadRepo } = make({ ai: { reply: 'Sorry to hear that, a teammate will help shortly.', needsHuman: true, reason: 'Refund request' } });
    expect(await svc.handleInbound('o1', 't1')).toBe('suggested');
    expect(inbox.reply).not.toHaveBeenCalled();
    expect(threadRepo.query.mock.calls[0][0]).toMatch(/aiSuggestion/);
  });

  it('only drafts in suggest mode', async () => {
    const { svc, inbox } = make({ settings: { enabled: true, mode: 'suggest' } });
    expect(await svc.handleInbound('o1', 't1')).toBe('suggested');
    expect(inbox.reply).not.toHaveBeenCalled();
  });

  it('never answers old history or our own last message', async () => {
    const old = make({ latest: { ...fresh, sentAt: new Date(Date.now() - 5 * 864e5) } });
    expect(await old.svc.handleInbound('o1', 't1')).toBe('skipped');
    const ours = make({ latest: { ...fresh, direction: InboxMessageDirection.OUTBOUND } });
    expect(await ours.svc.handleInbound('o1', 't1')).toBe('skipped');
  });

  it('skips quietly without AI credits', async () => {
    const t = make();
    t.credits.assertAffordable.mockRejectedValue(new Error('no credits'));
    expect(await t.svc.handleInbound('o1', 't1')).toBe('skipped');
    expect(t.provider.generateJson).not.toHaveBeenCalled();
  });
});
