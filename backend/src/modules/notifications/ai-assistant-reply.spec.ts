import { NotificationEmailService } from './notification-email.service';
import { DEFAULT_NOTIFICATION_PREFERENCES } from './notification-preferences.service';

const setup = (prefs: Record<string, boolean> = {}) => {
  const users = { findOne: jest.fn().mockResolvedValue({ id: 'u1', email: 'me@example.test', isActive: true, notificationPreferences: prefs }) };
  const mail = { sendTemplate: jest.fn().mockResolvedValue(true) };
  const inApp = { notify: jest.fn().mockResolvedValue(undefined) };
  const push = { sendToUser: jest.fn().mockResolvedValue({ sent: 1, failed: 0, pruned: 0 }) };
  const service = new NotificationEmailService(users as any, {} as any, mail as any, inApp as any, push as any);
  return { service, mail, inApp, push };
};

const reply = {
  organizationId: 'o1',
  userId: 'u1',
  request: 'cut the first 2 seconds and make it warmer',
  reply: 'Cut the first two seconds and warmed it up.',
  done: ['Cut 0.0–2.0 s', 'Adjusted colour'],
  failed: ['Reframed: this clip is not in the picture'],
  status: 'done' as const,
  projectId: 'p 1',
  projectName: 'Launch teaser',
};

describe('notifyAiAssistantReply', () => {
  it('tells only the person who asked, in the app, by push and by email, with the reply and what was done', async () => {
    const { service, mail, inApp, push } = setup();
    await service.notifyAiAssistantReply(reply);

    expect(inApp.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: { userIds: ['u1'] },
        type: 'ai_assistant_reply',
        link: '/media/video-editor?project=p%201',
        body: expect.stringContaining('Cut the first two seconds and warmed it up.'),
        data: expect.objectContaining({ done: reply.done, failed: reply.failed }),
      }),
    );
    expect(push.sendToUser).toHaveBeenCalledWith('u1', 'aiAssistantReply', expect.objectContaining({ body: reply.reply }));
    const sent = mail.sendTemplate.mock.calls[0][0];
    expect(sent.to).toEqual(['me@example.test']);
    expect(sent.template).toBe('ai-assistant-reply');
    expect(sent.data).toEqual(expect.objectContaining({ request: reply.request, reply: reply.reply, done: reply.done, failed: reply.failed }));
  });

  it('skips the email when AI-reply emails (or all emails) are off, but still notifies in the app', async () => {
    for (const prefs of [{ aiAssistantReplies: false }, { emailNotifications: false }] as Record<string, boolean>[]) {
      const { service, mail, inApp } = setup(prefs);
      await service.notifyAiAssistantReply(reply);
      expect(mail.sendTemplate).not.toHaveBeenCalled();
      expect(inApp.notify).toHaveBeenCalled();
    }
  });

  it('is on by default', () => {
    expect(DEFAULT_NOTIFICATION_PREFERENCES.aiAssistantReplies).toBe(true);
    expect(DEFAULT_NOTIFICATION_PREFERENCES.pushAiAssistantReply).toBe(true);
  });
});
