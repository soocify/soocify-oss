import { createHmac } from 'crypto';
import { XWebhooksService } from './x-webhooks.service';
import { InboxWebhooksController } from './inbox-webhooks.controller';
import { inboxDelivery } from './inbox-delivery';

const config = (values: Record<string, string>) => ({ get: (k: string) => values[k] }) as any;

describe('X webhooks', () => {
  const svc = new XWebhooksService(config({ X_CONSUMER_SECRET: 'secret' }), {} as any, {} as any);

  it('answers the challenge with base64 HMAC-SHA256 of the token', () => {
    const expected = 'sha256=' + createHmac('sha256', 'secret').update('abc').digest('base64');
    expect(svc.crcResponse('abc')).toBe(expected);
  });

  it('accepts only deliveries signed with the consumer secret', () => {
    const body = Buffer.from('{"for_user_id":"1"}');
    const good = 'sha256=' + createHmac('sha256', 'secret').update(body).digest('base64');
    const bad = 'sha256=' + createHmac('sha256', 'other').update(body).digest('base64');
    expect(svc.isSignatureValid(body, good)).toBe(true);
    expect(svc.isSignatureValid(body, bad)).toBe(false);
    expect(svc.isSignatureValid(body, undefined)).toBe(false);
  });

  it('stays off until every setting is present', () => {
    expect(svc.enabled).toBe(false);
  });
});

describe('Threads webhook', () => {
  function make() {
    const inbox = {
      findAccountsByExternalId: jest.fn().mockResolvedValue([{ id: 'acc1', platform: 'threads' }]),
      nudgeAccount: jest.fn(),
    };
    const ctrl = new InboxWebhooksController(inbox as any, config({ THREADS_APP_SECRET: 'ts' }), {} as any, {} as any);
    return { ctrl, inbox };
  }
  const payload = { target_id: '777', values: [{ field: 'replies', value: { id: 'r1', root_post: { owner_id: '777' } } }] };
  const raw = Buffer.from(JSON.stringify(payload));

  it('fetches the account named in a correctly signed delivery', async () => {
    const { ctrl, inbox } = make();
    const sig = 'sha256=' + createHmac('sha256', 'ts').update(raw).digest('hex');
    await ctrl.receiveThreads({ rawBody: raw } as any, sig, payload);
    expect(inbox.findAccountsByExternalId).toHaveBeenCalledWith('threads', '777');
    expect(inbox.nudgeAccount).toHaveBeenCalledTimes(1);
  });

  it('nudges every workspace the account is connected in', async () => {
    const { ctrl, inbox } = make();
    inbox.findAccountsByExternalId.mockResolvedValue([
      { id: 'acc1', platform: 'threads' },
      { id: 'acc2', platform: 'threads' },
    ]);
    const sig = 'sha256=' + createHmac('sha256', 'ts').update(raw).digest('hex');
    await ctrl.receiveThreads({ rawBody: raw } as any, sig, payload);
    expect(inbox.nudgeAccount).toHaveBeenCalledTimes(2);
  });

  it('refuses a delivery with a wrong signature', async () => {
    const { ctrl, inbox } = make();
    await expect(ctrl.receiveThreads({ rawBody: raw } as any, 'sha256=00', payload)).rejects.toThrow('Invalid signature');
    expect(inbox.nudgeAccount).not.toHaveBeenCalled();
  });
});

describe('inboxDelivery', () => {
  it('is live for Meta platforms when the Meta webhook is configured, timed otherwise', () => {
    const c = config({ META_WEBHOOK_VERIFY_TOKEN: 'x' });
    expect(inboxDelivery('instagram', c)).toBe('webhook');
    expect(inboxDelivery('threads', c)).toBe('polling');
    expect(inboxDelivery('twitter', c)).toBe('polling');
    expect(inboxDelivery('tiktok', c)).toBe('polling');
    expect(inboxDelivery('threads', config({ THREADS_WEBHOOKS_ENABLED: 'true' }))).toBe('webhook');
  });
});
