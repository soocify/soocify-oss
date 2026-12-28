import axios from 'axios';
import { EmailAuthType } from '../entities/inbox-email-account.entity';
import { friendlyError } from './email-transport';
import { InboxEmailService } from './inbox-email.service';
import { encryptSecret } from '../inbox-knowledge-sources';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeService(env: Record<string, string> = {}) {
  const savedAccounts: any[] = [];
  const accountRepository = {
    count: jest.fn().mockResolvedValue(0),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((v) => ({ id: 'acc-1', ...v })),
    save: jest.fn(async (v) => {
      savedAccounts.push(v);
      return v;
    }),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const threadRepository = {
    create: jest.fn((v) => ({ id: 'thread-1', ...v })),
    save: jest.fn(async (v) => v),
  };
  const messageRepository = {
    create: jest.fn((v) => ({ id: 'msg-1', ...v })),
    save: jest.fn(async (v) => v),
  };
  const leadRepository = { findOne: jest.fn().mockResolvedValue(null), update: jest.fn() };
  const transport = {
    verify: jest.fn().mockResolvedValue({ imap: null, smtp: null }),
    verifyImap: jest.fn().mockResolvedValue(null),
    send: jest.fn().mockResolvedValue({ raw: Buffer.from('raw') }),
    fileInSent: jest.fn().mockResolvedValue(undefined),
  };
  const configValues: Record<string, string> = {
    'auth.jwt.secret': 'test-jwt-secret-key-12345',
    API_URL: 'https://api.soocify.test',
    FRONTEND_URL: 'https://app.soocify.test',
    EMAIL_SEND_CREDIT_COST: '0',
    ...env,
  };
  const config = {
    get: jest.fn((k: string) => configValues[k]),
  };
  const subscriptionLimits = {
    assertCapability: jest.fn().mockResolvedValue(undefined),
    hasCapability: jest.fn().mockResolvedValue(true),
    limitFor: jest.fn().mockResolvedValue(5),
  };
  const realtime = { emitOrgChanged: jest.fn() };

  const service = new InboxEmailService(
    accountRepository as any,
    threadRepository as any,
    messageRepository as any,
    leadRepository as any,
    {} as any,
    {} as any,
    { registerEmailSender: jest.fn() } as any,
    transport as any,
    config as any,
    subscriptionLimits as any,
    {} as any,
    {} as any,
    realtime as any,
    { emit: jest.fn() } as any,
  );

  return { service, accountRepository, threadRepository, messageRepository, transport, savedAccounts };
}

describe('InboxEmailService multi-provider OAuth', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('generates Google OAuth URL falling back to GOOGLE_CLIENT_ID/SECRET', async () => {
    const { service } = makeService({
      GOOGLE_CLIENT_ID: 'g-client',
      GOOGLE_CLIENT_SECRET: 'g-secret',
    });

    const { url } = await service.getOAuthUrl('google', 'org-1', 'user-1', { returnTo: '/inbox' });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('g-client');
    expect(parsed.searchParams.get('redirect_uri')).toBe('https://api.soocify.test/api/v1/inbox/email/oauth/google/callback');
    expect(parsed.searchParams.get('scope')).toContain('https://mail.google.com/');
    expect(parsed.searchParams.get('access_type')).toBe('offline');
    expect(parsed.searchParams.get('prompt')).toBe('consent select_account');
    expect(parsed.searchParams.get('state')).toBeTruthy();
  });

  it('generates Zoho OAuth URL with selected region and Yahoo OAuth URL', async () => {
    const { service } = makeService({
      ZOHO_EMAIL_CLIENT_ID: 'z-client',
      ZOHO_EMAIL_CLIENT_SECRET: 'z-secret',
      YAHOO_EMAIL_CLIENT_ID: 'y-client',
      YAHOO_EMAIL_CLIENT_SECRET: 'y-secret',
    });

    const zoho = new URL((await service.getOAuthUrl('zoho', 'org-1', 'user-1', { region: 'eu' })).url);
    expect(zoho.origin + zoho.pathname).toBe('https://accounts.zoho.eu/oauth/v2/auth');
    expect(zoho.searchParams.get('scope')).toContain('ZOHOMAIL.PROTOCOL.IMAP');
    expect(zoho.searchParams.get('scope')).toContain('ZohoMail.messages.CREATE');

    const yahoo = new URL((await service.getOAuthUrl('yahoo', 'org-1', 'user-1')).url);
    expect(yahoo.origin + yahoo.pathname).toBe('https://api.login.yahoo.com/oauth2/request_auth');
    expect(yahoo.searchParams.get('scope')).toContain('mail-w');
  });

  it('rejects unsupported providers and missing credentials', async () => {
    const { service } = makeService();
    await expect(service.getOAuthUrl('icloud', 'org-1', 'user-1')).rejects.toThrow(/Unsupported email OAuth provider/);
    await expect(service.getOAuthUrl('zoho', 'org-1', 'user-1')).rejects.toThrow(/ZOHO_EMAIL_CLIENT_ID/);
  });

  it('completes Google OAuth callback and stores oauth_google mailbox', async () => {
    const { service, savedAccounts, transport } = makeService({
      GOOGLE_EMAIL_CLIENT_ID: 'g-id',
      GOOGLE_EMAIL_CLIENT_SECRET: 'g-sec',
    });

    const { url } = await service.getOAuthUrl('google', 'org-1', 'user-1');
    const state = new URL(url).searchParams.get('state')!;

    mockedAxios.post.mockResolvedValueOnce({
      data: {
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        expires_in: 3600,
        id_token: fakeJwt({ email: 'Founder@Acme.com', name: 'Acme Founder' }),
      },
    });

    const redirect = await service.handleOAuthCallback('google', { code: 'auth-code', state });
    expect(redirect).toBe('https://app.soocify.test/inbox?emailConnected=1&email=founder%40acme.com');
    expect(transport.verify).toHaveBeenCalledWith(
      expect.objectContaining({
        imap: expect.objectContaining({ host: 'imap.gmail.com', port: 993, secure: true, oauthProvider: 'Google' }),
        smtp: expect.objectContaining({ host: 'smtp.gmail.com', port: 465, secure: true, oauthProvider: 'Google' }),
      }),
    );
    expect(savedAccounts[0]).toMatchObject({
      emailAddress: 'founder@acme.com',
      displayName: 'Acme Founder',
      authType: EmailAuthType.OAUTH_GOOGLE,
      imapHost: 'imap.gmail.com',
      smtpHost: 'smtp.gmail.com',
      lastError: null,
    });
  });

  it('rejects state generated for a different provider', async () => {
    const { service } = makeService({
      GOOGLE_EMAIL_CLIENT_ID: 'g-id',
      GOOGLE_EMAIL_CLIENT_SECRET: 'g-sec',
    });

    const { url } = await service.getOAuthUrl('google', 'org-1', 'user-1');
    const state = new URL(url).searchParams.get('state')!;

    const redirect = await service.handleOAuthCallback('yahoo', { code: 'abc', state });
    expect(redirect).toContain('emailError=Yahoo+sign-in+session+expired');
  });

  it('completes Zoho OAuth callback with region detection and fallback IMAP host', async () => {
    const { service, savedAccounts, transport } = makeService({
      ZOHO_EMAIL_CLIENT_ID: 'z-id',
      ZOHO_EMAIL_CLIENT_SECRET: 'z-sec',
    });

    const { url } = await service.getOAuthUrl('zoho', 'org-1', 'user-1', { region: 'com' });
    const state = new URL(url).searchParams.get('state')!;

    mockedAxios.post.mockResolvedValueOnce({
      data: { access_token: 'zoho-at', refresh_token: 'zoho-rt', expires_in: 3600 },
    });
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            accountId: '987654321',
            primaryEmailAddress: 'sales@acme.eu',
            accountDisplayName: 'Acme EU Sales',
            isPrimary: true,
          },
        ],
      },
    });
    transport.verifyImap.mockResolvedValueOnce('IMAP: refused').mockResolvedValueOnce(null);

    const redirect = await service.handleOAuthCallback('zoho', {
      code: 'z-code',
      state,
      accountsServer: 'https://accounts.zoho.eu',
    });

    expect(redirect).toBe('https://app.soocify.test/inbox?emailConnected=1&email=sales%40acme.eu');
    expect(savedAccounts[0]).toMatchObject({
      emailAddress: 'sales@acme.eu',
      authType: EmailAuthType.OAUTH_ZOHO,
      imapHost: 'imap.zoho.eu',
      smtpHost: 'smtp.zoho.eu',
      oauthTenant: 'eu:987654321',
      lastError: null,
    });
  });

  it('completes Yahoo OAuth callback using Basic auth and userinfo fallback', async () => {
    const { service, savedAccounts, transport } = makeService({
      YAHOO_EMAIL_CLIENT_ID: 'y-id',
      YAHOO_EMAIL_CLIENT_SECRET: 'y-sec',
    });

    const { url } = await service.getOAuthUrl('yahoo', 'org-1', 'user-1');
    const state = new URL(url).searchParams.get('state')!;

    mockedAxios.post.mockResolvedValueOnce({
      data: { access_token: 'yahoo-at', refresh_token: 'yahoo-rt', expires_in: 3600 },
    });
    mockedAxios.get.mockResolvedValueOnce({
      data: { email: 'owner@yahoo.com', name: 'Yahoo Owner' },
    });

    const redirect = await service.handleOAuthCallback('yahoo', { code: 'y-code', state });
    expect(redirect).toBe('https://app.soocify.test/inbox?emailConnected=1&email=owner%40yahoo.com');
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://api.login.yahoo.com/oauth2/get_token',
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('y-id:y-sec').toString('base64')}`,
        }),
      }),
    );
    expect(transport.verify).toHaveBeenCalledWith(
      expect.objectContaining({
        imap: expect.objectContaining({ host: 'imap.mail.yahoo.com', oauthProvider: 'Yahoo' }),
        smtp: expect.objectContaining({ host: 'smtp.mail.yahoo.com', oauthProvider: 'Yahoo' }),
      }),
    );
    expect(savedAccounts[0]).toMatchObject({
      emailAddress: 'owner@yahoo.com',
      authType: EmailAuthType.OAUTH_YAHOO,
    });
  });

  it('sends email via Zoho Mail REST API for oauth_zoho accounts and records Zoho RFC mailId', async () => {
    const { service, accountRepository, threadRepository, messageRepository, transport } = makeService({
      ZOHO_EMAIL_CLIENT_ID: 'z-id',
      ZOHO_EMAIL_CLIENT_SECRET: 'z-sec',
    });

    const secret = 'test-jwt-secret-key-12345';
    accountRepository.findOne.mockResolvedValueOnce({
      id: 'acc-zoho',
      organizationId: 'org-1',
      emailAddress: 'sales@acme.eu',
      displayName: 'Acme Sales',
      authType: EmailAuthType.OAUTH_ZOHO,
      oauthAccessToken: encryptSecret('fresh-zoho-token', secret),
      oauthRefreshToken: encryptSecret('zoho-refresh', secret),
      oauthTokenExpiresAt: new Date(Date.now() + 30 * 60_000),
      oauthTenant: 'eu:987654321',
      isActive: true,
      signature: null,
      signatureLinks: null,
    });

    mockedAxios.post.mockResolvedValueOnce({
      data: {
        status: { code: 200, description: 'success' },
        data: { messageId: '1726208416259127700', mailId: '<zoho-msg-1@acme.eu>' },
      },
    });

    await service.send('org-1', 'user-1', {
      accountId: 'acc-zoho',
      to: 'lead@example.com',
      subject: 'Hello from Zoho',
      text: 'Quick follow-up.',
    });

    expect(transport.send).not.toHaveBeenCalled();
    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://mail.zoho.eu/api/accounts/987654321/messages',
      expect.objectContaining({
        fromAddress: 'sales@acme.eu',
        toAddress: 'lead@example.com',
        subject: 'Hello from Zoho',
      }),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Zoho-oauthtoken fresh-zoho-token' }),
      }),
    );
    expect(threadRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: '<zoho-msg-1@acme.eu>' }),
    );
    expect(messageRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: '<zoho-msg-1@acme.eu>' }),
    );
  });

  it('formats provider-specific OAuth errors in friendlyError', () => {
    const authErr = { code: 'EAUTH', message: 'XOAUTH2 failed' };
    expect(friendlyError(authErr, 'IMAP', 'Google')).toContain('Google sign-in was refused');
    expect(friendlyError(authErr, 'IMAP', 'Zoho')).toContain('Zoho sign-in was refused');
    expect(friendlyError(authErr, 'SMTP', 'Yahoo')).toContain('Yahoo sign-in was refused');
    expect(friendlyError(authErr, 'IMAP', 'Microsoft')).toContain('Microsoft 365 admin');
  });
});
