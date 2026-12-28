import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import * as fs from 'fs';
import * as path from 'path';
import * as pug from 'pug';
import { PlatformSettingsService } from '../platform/platform-settings.service';
import { BrandingService } from '../branding/branding.service';
import { EmailLogService } from './email-log.service';

/** A file sent with the message, in nodemailer's own shape. */
export interface MailAttachment {
  filename: string;
  content: Buffer | string;
  contentType?: string;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  /** Files to send alongside it — an invoice PDF, typically. */
  attachments?: MailAttachment[];
  /**
   * Send as this organization: its name on the message, its address when the
   * domain is verified, its footer at the bottom. Without it, mail goes out as
   * Soocify.
   */
  organizationId?: string;

  // ---- logging ----
  // Carried through so the row in email_logs says what was sent and why, not
  // just that something went to an address.
  /** Template this came from, when it came from one. */
  template?: string | null;
  /** transactional | marketing | system. */
  category?: string;
  userId?: string | null;
  /** What the message is about — 'subscription', 'invoice' — and its id. */
  relatedType?: string | null;
  relatedId?: string | null;
  /** Skip the log row and the tracking pixel. For connection tests only. */
  skipLog?: boolean;
}

export interface SendTemplateOptions {
  to: string | string[];
  subject: string;
  /** Sign the message as this organization, where it has its own branding. */
  organizationId?: string;
  /** Template file name under src/templates, without the .pug extension. */
  template: string;
  /** Locals passed to the template. `title` defaults to the subject. */
  data?: Record<string, any>;
  /** Files to send alongside it — an invoice PDF, typically. */
  attachments?: MailAttachment[];

  /** transactional | marketing | system. Defaults to transactional. */
  category?: string;
  userId?: string | null;
  relatedType?: string | null;
  relatedId?: string | null;
}

/**
 * Wrapper around nodemailer. SMTP config is resolved from platform settings
 * (editable in Platform Admin) first, then MAIL_* env vars. The transporter is
 * rebuilt automatically whenever the resolved config changes, so a settings
 * change takes effect without a restart. If SMTP is not configured, emails are
 * logged instead of sent so local/dev keeps working.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;
  private signature = '';
  private from = 'Soocify <no-reply@soocify.com>';
  /** Compiled templates, keyed by name. Pug compilation is the expensive part. */
  private readonly compiled = new Map<string, pug.compileTemplate>();

  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly brandingService: BrandingService,
    private readonly emailLog: EmailLogService,
  ) {}

  /**
   * Every email template lives in one place: the `pug/` folder at the project
   * root. It sits outside `src`, so it is not compiled — editing a template
   * takes effect without a rebuild.
   *
   * Resolved from the working directory first (how the app is normally run),
   * then relative to this file, so a dist-only deploy that ships `pug/`
   * alongside `dist/` still finds them.
   */
  private templateDir(): string {
    const candidates = [
      path.join(process.cwd(), 'pug'),
      path.join(__dirname, '..', '..', '..', 'pug'),
      path.join(__dirname, '..', '..', '..', '..', 'pug'),
    ];
    return candidates.find((dir) => fs.existsSync(dir)) || candidates[0];
  }

  /**
   * Render a template to HTML. Values are escaped by Pug, so callers do not
   * have to escape user-supplied content themselves.
   */
  renderTemplate(template: string, data: Record<string, any> = {}): string {
    let fn = this.compiled.get(template);
    if (!fn) {
      const file = path.join(this.templateDir(), `${template}.pug`);
      // basedir lets templates resolve `extends layout.pug` from the same folder.
      fn = pug.compileFile(file, { basedir: this.templateDir() });
      this.compiled.set(template, fn);
    }
    return fn(data);
  }

  /**
   * Render a template in an organization's branding: its name, logo, primary colour
   * and footer note. Without an organization it renders as Soocify.
   */
  async renderBranded(opts: {
    template: string;
    subject: string;
    organizationId?: string;
    data?: Record<string, any>;
  }): Promise<string> {
    const branding = opts.organizationId
      ? await this.brandingService.mailIdentity(opts.organizationId)
      : {};

    return this.renderTemplate(opts.template, {
      title: opts.subject,
      heading: opts.subject,
      appName: branding.appName,
      logoUrl: branding.logoUrl,
      // A template that sets its own accent (a red failure notice) keeps it;
      // otherwise the organization's primary colour drives the whole email.
      accent: opts.data?.accent || branding.accent,
      footerNote: branding.footer,
      ...opts.data,
    });
  }

  /**
   * Render a template and send it. Accepts several recipients, sending one
   * message each so addresses are never disclosed between them.
   */
  async sendTemplate(opts: SendTemplateOptions): Promise<boolean> {
    let html: string;
    try {
      html = await this.renderBranded(opts);
    } catch (err: any) {
      this.logger.error(`[Mail:template] "${opts.template}" failed to render: ${err.message}`);
      return false;
    }

    const recipients = Array.isArray(opts.to) ? opts.to : [opts.to];
    const results = await Promise.all(
      recipients.map((to) =>
        this.sendMail({
          to,
          subject: opts.subject,
          html,
          organizationId: opts.organizationId,
          attachments: opts.attachments,
          // One recipient per message means one log row each, and so one
          // tracking pixel each — an open can be attributed to a person.
          template: opts.template,
          category: opts.category,
          userId: opts.userId,
          relatedType: opts.relatedType,
          relatedId: opts.relatedId,
        }),
      ),
    );
    return results.every(Boolean);
  }

  /** Build (or reuse a cached) transporter from the current resolved config. */
  private async getTransporter(): Promise<nodemailer.Transporter | null> {
    const cfg = await this.settings.getMailConfig();
    this.from = cfg.from;

    if (!cfg.host || !cfg.user || !cfg.pass) {
      this.transporter = null;
      this.signature = '';
      return null;
    }

    const sig = `${cfg.host}|${cfg.port}|${cfg.secure}|${cfg.user}|${cfg.pass}|${cfg.from}`;
    if (this.transporter && sig === this.signature) {
      return this.transporter;
    }

    this.transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure || cfg.port === 465,
      auth: { user: cfg.user, pass: cfg.pass },
    });
    this.signature = sig;
    this.logger.log(`Mail transport ready (host=${cfg.host}, port=${cfg.port})`);
    return this.transporter;
  }

  /**
   * Send an email. Returns true if dispatched, false if skipped (no transport)
   * or failed — callers can log/track accordingly.
   */
  async sendMail(opts: SendMailOptions): Promise<boolean> {
    // The row is opened before anything can go wrong, so a message that never
    // leaves still shows up in the log as an attempt rather than as silence.
    const log = opts.skipLog
      ? null
      : await this.emailLog.open({
          recipient: String(opts.to),
          subject: opts.subject,
          template: opts.template ?? null,
          category: opts.category ?? 'transactional',
          organizationId: opts.organizationId ?? null,
          userId: opts.userId ?? null,
          relatedType: opts.relatedType ?? null,
          relatedId: opts.relatedId ?? null,
        });

    const transporter = await this.getTransporter();
    if (!transporter) {
      this.logger.log(`[Mail:skipped] to=${opts.to} subject="${opts.subject}" (SMTP not configured)`);
      await this.emailLog.close(log, 'skipped', { error: 'SMTP not configured' });
      return false;
    }

    // A verified sending address replaces ours; an unverified one is ignored,
    // because mail sent as a domain we cannot prove we may use is spam-filtered
    // and takes everyone else's deliverability down with it.
    const identity = opts.organizationId
      ? await this.brandingService.mailIdentity(opts.organizationId)
      : {};

    // Only HTML mail can carry a beacon, and only a logged message has an id to
    // point it at.
    const html =
      log && opts.html ? this.emailLog.injectPixel(opts.html, log.id) : opts.html;

    try {
      await transporter.sendMail({
        from: identity.from || this.from,
        to: opts.to,
        subject: opts.subject,
        html,
        text: opts.text,
        attachments: opts.attachments,
      });
      this.logger.log(`[Mail:sent] to=${opts.to} subject="${opts.subject}"`);
      // Stored exactly as delivered, pixel included; it is taken out again when
      // an administrator reads the message back.
      await this.emailLog.close(log, 'sent', { bodyHtml: html });
      return true;
    } catch (err: any) {
      this.logger.error(`[Mail:error] to=${opts.to} subject="${opts.subject}": ${err.message}`);
      await this.emailLog.close(log, 'failed', { bodyHtml: html, error: err.message });
      return false;
    }
  }

  /**
   * Send a test email to verify the current SMTP configuration. Surfaces the
   * real error message so an admin can debug their settings.
   */
  async sendTest(to: string): Promise<{ success: boolean; to: string; error?: string }> {
    const transporter = await this.getTransporter();
    if (!transporter) {
      return { success: false, to, error: 'SMTP is not configured. Set the host, username and password first.' };
    }
    try {
      await transporter.sendMail({
        from: this.from,
        to,
        subject: 'Soocify SMTP test email',
        html: this.renderTemplate('smtp-test', {
          title: 'SMTP is working',
          heading: 'SMTP is working',
        }),
      });
      return { success: true, to };
    } catch (err: any) {
      return { success: false, to, error: err.message };
    }
  }
}
