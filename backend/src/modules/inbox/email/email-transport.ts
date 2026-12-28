import { Injectable, Logger } from '@nestjs/common';
import * as dns from 'dns';
import { isIP } from 'net';
import * as nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { isPrivateAddress } from '../../mcp/mcp-media';
import { isAutomatedEmail, normalizeMessageId, parseReferences } from './email-threading';

/** Connection details with the password or OAuth access token in clear, only ever held in memory. */
export interface MailServer {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password?: string;
  accessToken?: string;
  /** Human-readable OAuth provider name (e.g. "Microsoft", "Google", "Zoho", "Yahoo") for actionable error messages. */
  oauthProvider?: string;
}

export interface MailboxSettings {
  imap: MailServer;
  smtp: MailServer;
}

export interface OutgoingEmail {
  from: { name?: string | null; address: string };
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
}

export interface ParsedEmail {
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  fromAddress: string | null;
  fromName: string | null;
  /** Recipients (To), lower-cased; used for mail from the Sent folder. */
  toAddresses: string[];
  toName: string | null;
  subject: string;
  text: string;
  date: Date;
  automated: boolean;
}

/** One batch of a folder read from a date (history import). */
export interface FolderBatch {
  /** The folder's path on the server, or null when it has none (no Sent folder). */
  folder: string | null;
  uidValidity: string;
  /** Emails in the folder since the date. */
  total: number;
  /** Still to read after this batch. */
  remaining: number;
  /** The highest UID in this batch: pass it back as afterUid for the next one. */
  lastUid: number;
  messages: ParsedEmail[];
}

export interface FetchResult {
  uidValidity: string;
  highestUid: number;
  messages: ParsedEmail[];
}

/** Ports mail servers actually use. Anything else is not a mail server. */
export const IMAP_PORTS = [993, 143];
export const SMTP_PORTS = [465, 587, 25, 2525];
const TIMEOUT_MS = 20_000;
/** Largest message read whole; attachments past this are cut, the text is kept. */
const MAX_SOURCE_BYTES = 2_000_000;

export class MailConnectionError extends Error {}

/**
 * Talks to mail servers: checks a login, sends a message, reads new mail.
 *
 * Every host is resolved first and refused if it points at a private, loopback or
 * link-local address, then the connection goes to that checked address (with the
 * host name kept for TLS), so a DNS answer cannot change between check and use.
 * Self-hosted installs that run their own mail server on a private network can
 * allow it with EMAIL_ALLOW_PRIVATE_HOSTS=true.
 *
 * Its own class so tests can replace it without a real mail server.
 */
@Injectable()
export class EmailTransport {
  private readonly logger = new Logger(EmailTransport.name);

  /** Check only the IMAP login without reading anything. Returns null on success or an error message. */
  async verifyImap(server: MailServer): Promise<string | null> {
    return this.withImap(server, async () => undefined).then(
      () => null,
      (error) => friendlyError(error, 'IMAP', server.accessToken ? server.oauthProvider || true : false),
    );
  }

  /** Check both logins without sending or reading anything. */
  async verify(settings: MailboxSettings): Promise<{ imap: string | null; smtp: string | null }> {
    const [imap, smtp] = await Promise.all([
      this.verifyImap(settings.imap),
      this.smtpTransport(settings.smtp)
        .then((transport) => transport.verify().finally(() => transport.close()))
        .then(
          () => null,
          (error) => friendlyError(error, 'SMTP', settings.smtp.accessToken ? settings.smtp.oauthProvider || true : false),
        ),
    ]);
    return { imap, smtp };
  }

  /** Send one message. Returns the raw message, so it can also be filed in Sent. */
  async send(server: MailServer, email: OutgoingEmail): Promise<{ raw: Buffer }> {
    const raw = await buildRawEmail(email);
    const transport = await this.smtpTransport(server);
    try {
      await transport.sendMail({ envelope: { from: email.from.address, to: [email.to] }, raw });
    } catch (error) {
      throw new MailConnectionError(friendlyError(error, 'SMTP', server.accessToken ? server.oauthProvider || true : false));
    } finally {
      transport.close();
    }
    return { raw };
  }

  /**
   * File a sent message in the mailbox's Sent folder, so it shows in the person's own
   * mail app. Gmail and Microsoft 365 do this themselves and are skipped. Best effort: never throws.
   */
  async fileInSent(server: MailServer, raw: Buffer): Promise<void> {
    if (/(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com)$/i.test(server.host)) return;
    try {
      await this.withImap(server, async (client) => {
        const folders = await client.list();
        const sent = folders.find((f: any) => f.specialUse === '\\Sent') || folders.find((f: any) => /^sent( items| messages)?$/i.test(f.name));
        if (sent) await client.append(sent.path, raw, ['\\Seen']);
      });
    } catch (error: any) {
      this.logger.debug(`Could not file a sent email: ${error?.message}`);
    }
  }

  /**
   * New mail in INBOX since `lastUid`. On the first read (or after the server reset
   * its UIDs) it takes recent mail from `since` instead, newest `max` only.
   */
  async fetchNew(
    server: MailServer,
    state: { uidValidity: string | null; lastUid: number; since: Date; max: number },
  ): Promise<FetchResult> {
    try {
      return await this.withImap(server, async (client) => {
        const lock = await client.getMailboxLock('INBOX', { readOnly: true });
        try {
          const mailbox: any = client.mailbox;
          const uidValidity = String(mailbox?.uidValidity ?? '');
          const fresh = !state.uidValidity || state.uidValidity !== uidValidity || state.lastUid <= 0;

          let uids: number[];
          if (fresh) {
            uids = ((await client.search({ since: state.since }, { uid: true })) || []) as number[];
          } else {
            uids = ((await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true })) || []) as number[];
            // "n:*" always returns the newest message, even when it is older than n.
            uids = uids.filter((uid) => uid > state.lastUid);
          }
          uids.sort((a, b) => a - b);
          const highestKnown = fresh ? Math.max(0, Number(mailbox?.uidNext ?? 1) - 1) : state.lastUid;
          if (!uids.length) return { uidValidity, highestUid: highestKnown, messages: [] };

          // Oldest first, at most `max` per run; the rest wait for the next run.
          const batch = fresh ? uids.slice(-state.max) : uids.slice(0, state.max);
          const messages: ParsedEmail[] = [];
          for await (const message of client.fetch(
            batch.join(','),
            { uid: true, source: { maxLength: MAX_SOURCE_BYTES } as any, internalDate: true },
            { uid: true },
          )) {
            try {
              messages.push(await parseEmail(message.uid, message.source as Buffer, message.internalDate as Date));
            } catch (error: any) {
              this.logger.debug(`Skipped an unreadable email (uid ${message.uid}): ${error?.message}`);
            }
          }
          const highestUid = fresh ? Math.max(highestKnown, batch[batch.length - 1]) : batch[batch.length - 1];
          return { uidValidity, highestUid, messages };
        } finally {
          lock.release();
        }
      });
    } catch (error) {
      if (error instanceof MailConnectionError) throw error;
      throw new MailConnectionError(friendlyError(error, 'IMAP', server.accessToken ? server.oauthProvider || true : false));
    }
  }

  /**
   * History import: mail in INBOX (or the Sent folder) since a date, oldest first, the
   * next `max` after `afterUid`. If the folder's UIDVALIDITY changed, it starts over
   * (the importer skips what it already stored).
   */
  async fetchFolder(
    server: MailServer,
    options: { folder: 'inbox' | 'sent'; since: Date; afterUid: number; uidValidity: string | null; max: number },
  ): Promise<FolderBatch> {
    try {
      return await this.withImap(server, async (client) => {
        let path = 'INBOX';
        if (options.folder === 'sent') {
          const folders = await client.list();
          const sent =
            folders.find((f: any) => f.specialUse === '\\Sent') ||
            folders.find((f: any) => /^(sent|sent items|sent messages|sent mail)$/i.test(f.name));
          if (!sent) return { folder: null, uidValidity: '', total: 0, remaining: 0, lastUid: 0, messages: [] };
          path = sent.path;
        }
        const lock = await client.getMailboxLock(path, { readOnly: true });
        try {
          const uidValidity = String((client.mailbox as any)?.uidValidity ?? '');
          const afterUid = options.uidValidity && options.uidValidity !== uidValidity ? 0 : options.afterUid;
          const uids = (((await client.search({ since: options.since }, { uid: true })) || []) as number[]).sort((a, b) => a - b);
          const pending = uids.filter((uid) => uid > afterUid);
          const batch = pending.slice(0, options.max);
          const messages: ParsedEmail[] = [];
          if (batch.length) {
            for await (const message of client.fetch(
              batch.join(','),
              { uid: true, source: { maxLength: MAX_SOURCE_BYTES } as any, internalDate: true },
              { uid: true },
            )) {
              try {
                messages.push(await parseEmail(message.uid, message.source as Buffer, message.internalDate as Date));
              } catch (error: any) {
                this.logger.debug(`Skipped an unreadable email (uid ${message.uid}): ${error?.message}`);
              }
            }
          }
          return {
            folder: path,
            uidValidity,
            total: uids.length,
            remaining: pending.length - batch.length,
            lastUid: batch.length ? batch[batch.length - 1] : afterUid,
            messages: messages.sort((a, b) => a.uid - b.uid),
          };
        } finally {
          lock.release();
        }
      });
    } catch (error) {
      if (error instanceof MailConnectionError) throw error;
      throw new MailConnectionError(friendlyError(error, 'IMAP', server.accessToken ? server.oauthProvider || true : false));
    }
  }

  // ---------------------------------------------------------------------------

  private async withImap<T>(server: MailServer, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const address = await resolveMailHost(server.host, server.port, IMAP_PORTS);
    const client = new ImapFlow({
      host: address,
      port: server.port,
      secure: server.secure,
      // Without TLS from the start, STARTTLS is required: a password never crosses in clear.
      doSTARTTLS: server.secure ? undefined : true,
      servername: server.host,
      auth: server.accessToken
        ? { user: server.user, accessToken: server.accessToken }
        : { user: server.user, pass: server.password || '' },
      logger: false,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 60_000,
      tls: { servername: server.host, rejectUnauthorized: true },
    } as any);
    client.on('error', () => undefined); // reported through the awaited calls instead
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  private async smtpTransport(server: MailServer) {
    const address = await resolveMailHost(server.host, server.port, SMTP_PORTS);
    return nodemailer.createTransport({
      host: address,
      port: server.port,
      secure: server.secure,
      requireTLS: !server.secure,
      auth: server.accessToken
        ? { type: 'OAuth2', user: server.user, accessToken: server.accessToken }
        : { user: server.user, pass: server.password || '' },
      name: 'soocify',
      tls: { servername: server.host, rejectUnauthorized: true },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 60_000,
    } as any);
  }
}

/**
 * The address to connect to for a mail host, after refusing ports that are not mail
 * ports and hosts that resolve to private networks.
 */
export async function resolveMailHost(host: string, port: number, allowedPorts: number[]): Promise<string> {
  const name = String(host || '').trim().toLowerCase();
  if (!/^[a-z0-9.-]{1,253}$/.test(name) && isIP(name) === 0) {
    throw new MailConnectionError(`"${host}" is not a valid server name.`);
  }
  if (!allowedPorts.includes(Number(port))) {
    throw new MailConnectionError(`Port ${port} is not a mail port. Use ${allowedPorts.join(' or ')}.`);
  }
  const allowPrivate = process.env.EMAIL_ALLOW_PRIVATE_HOSTS === 'true';
  let addresses: string[];
  if (isIP(name)) {
    addresses = [name];
  } else {
    try {
      addresses = (await dns.promises.lookup(name, { all: true })).map((entry) => entry.address);
    } catch {
      throw new MailConnectionError(`Could not find the server "${host}". Check the spelling.`);
    }
  }
  if (!addresses.length) throw new MailConnectionError(`Could not find the server "${host}".`);
  if (!allowPrivate && (name === 'localhost' || addresses.some((address) => isPrivateAddress(address)))) {
    throw new MailConnectionError(`"${host}" points at a private network address, which is not allowed.`);
  }
  return addresses[0];
}

/** The full RFC 5322 message, with our own Message-ID so replies can be matched. */
export async function buildRawEmail(email: OutgoingEmail): Promise<Buffer> {
  const references = email.references?.length ? email.references.join(' ') : undefined;
  // nodemailer's buffer transport only builds the message; nothing is sent here.
  const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'crlf' } as any);
  const info: any = await builder.sendMail({
    from: email.from.name ? { name: email.from.name, address: email.from.address } : email.from.address,
    to: email.to,
    subject: email.subject,
    text: email.text,
    html: email.html || undefined,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo || undefined,
    references,
    date: new Date(),
    headers: { 'X-Mailer': 'Soocify' },
  });
  return Buffer.isBuffer(info.message) ? info.message : Buffer.from(String(info.message));
}

export async function parseEmail(uid: number, source: Buffer, internalDate?: Date | null): Promise<ParsedEmail> {
  const parsed = await simpleParser(source, { skipHtmlToText: false, skipImageLinks: true, skipTextLinks: true });
  const from = parsed.from?.value?.[0];
  const fromAddress = from?.address ? from.address.toLowerCase() : null;
  const toList = (Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : []).flatMap((group: any) => group?.value || []);
  return {
    uid,
    messageId: normalizeMessageId(parsed.messageId),
    inReplyTo: normalizeMessageId(Array.isArray(parsed.inReplyTo) ? parsed.inReplyTo[0] : parsed.inReplyTo),
    references: parseReferences(parsed.references as any),
    fromAddress,
    fromName: from?.name || null,
    toAddresses: toList.map((t: any) => String(t?.address || '').toLowerCase()).filter(Boolean),
    toName: toList[0]?.name || null,
    subject: parsed.subject || '',
    text: (parsed.text || '').slice(0, 50_000),
    date: parsed.date || internalDate || new Date(),
    automated: isAutomatedEmail(parsed.headers as any, fromAddress),
  };
}

/** What went wrong, in words someone setting up their mailbox can act on. */
export function friendlyError(error: any, side: 'IMAP' | 'SMTP', oauth: boolean | string = false): string {
  if (error instanceof MailConnectionError) return error.message;
  const message = String(error?.response || error?.responseText || error?.message || error || '');
  const code = String(error?.code || '');
  if (error?.authenticationFailed || code === 'EAUTH' || /auth|credentials|password|login|xoauth/i.test(message)) {
    if (oauth) {
      const provider = typeof oauth === 'string' && oauth.trim() ? oauth.trim() : null;
      if (provider === 'Microsoft') {
        return `${side}: Microsoft sign-in was refused or lacks ${side} permission. Reconnect with Microsoft (and ask your Microsoft 365 admin to allow ${side} if disabled).`;
      }
      if (provider === 'Google') {
        return `${side}: Google sign-in was refused or lacks ${side} permission. Reconnect with Google (and make sure IMAP is enabled in Gmail settings).`;
      }
      if (provider === 'Zoho') {
        return `${side}: Zoho sign-in was refused or lacks ${side} permission. Reconnect with Zoho (and enable IMAP access in Zoho Mail Settings → Mail Accounts).`;
      }
      if (provider === 'Yahoo') {
        return `${side}: Yahoo sign-in was refused or lacks ${side} permission. Reconnect with Yahoo.`;
      }
      return `${side}: ${provider ? `${provider} ` : 'OAuth '}sign-in was refused or lacks ${side} permission. Reconnect the mailbox.`;
    }
    return `${side}: the server refused the username or password. Gmail, Outlook, Yahoo and iCloud need an app password, not your normal one.`;
  }
  if (code === 'ETIMEDOUT' || /timed? ?out/i.test(message)) {
    return `${side}: the server did not answer in time. Check the server name and port.`;
  }
  if (code === 'ECONNREFUSED') return `${side}: the server refused the connection on that port.`;
  if (code === 'ENOTFOUND') return `${side}: could not find that server name.`;
  if (/certificate|self.signed|CERT_/i.test(message + code)) {
    return `${side}: the server's security certificate is not valid for that name.`;
  }
  return `${side}: ${message.slice(0, 200) || 'connection failed'}`;
}
