import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { MailService } from '../mail/mail.service';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PublishStatus } from '../../common/enums';
import { InAppNotificationsService } from './in-app-notifications.service';
import { PushService } from './push.service';

/** How each platform is named in an email. */
const PLATFORM_NAMES: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  twitter: 'X',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  threads: 'Threads',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  pinterest: 'Pinterest',
  google_business: 'Google Business',
  whatsapp: 'WhatsApp',
};

/**
 * A public link for a published post, where the platform did not hand one back
 * but its post id is enough to build one. Null when it is not.
 */
export function fallbackPostUrl(platform: string, platformPostId?: string | null): string | null {
  if (!platformPostId) return null;
  switch (platform) {
    case 'twitter':
      return `https://x.com/i/web/status/${platformPostId}`;
    case 'pinterest':
      return `https://www.pinterest.com/pin/${platformPostId}/`;
    case 'facebook':
      return `https://www.facebook.com/${platformPostId}`;
    case 'youtube':
      return `https://www.youtube.com/watch?v=${platformPostId}`;
    case 'bluesky': {
      // at://did:plc:…/app.bsky.feed.post/<rkey>
      const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(platformPostId);
      return match ? `https://bsky.app/profile/${match[1]}/post/${match[2]}` : null;
    }
    default:
      return null;
  }
}
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
} from './notification-preferences.service';

/**
 * Sends preference-gated notification emails to an organization's users.
 * Each recipient is only emailed if their master email toggle AND the specific
 * event toggle are on (defaults apply when a user never saved preferences).
 */
@Injectable()
export class NotificationEmailService {
  private readonly logger = new Logger(NotificationEmailService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    private readonly mailService: MailService,
    private readonly inApp: InAppNotificationsService,
    private readonly push: PushService,
  ) {}

  /** Emails of active org users who opted into `key` (and email notifications). */
  async recipientsFor(
    organizationId: string,
    key: keyof NotificationPreferences,
  ): Promise<string[]> {
    const users = await this.userRepository.find({
      where: { organizationId, isActive: true },
    });
    return users
      .filter((u) => {
        const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(u.notificationPreferences || {}) };
        return prefs.emailNotifications && prefs[key];
      })
      .map((u) => u.email)
      .filter(Boolean);
  }

  private async send(
    recipients: string[],
    subject: string,
    template: string,
    data: Record<string, any>,
    organizationId?: string,
  ) {
    // Signed as the organization, where it has white-labelled.
    await this.mailService.sendTemplate({ to: recipients, subject, template, data, organizationId });
  }

  /**
   * "Your post is live", with a link to it on every platform it reached.
   *
   * Sent whenever at least one platform succeeded — scheduled or published by
   * hand, fully or partly — to the workspace's users who have post-published
   * emails turned on. Platforms that failed are listed too, so a partial
   * publish is never reported as a full one.
   */
  async notifyPostPublished(post: {
    id: string;
    organizationId: string;
    content?: string;
    title?: string;
  }): Promise<void> {
    try {
      const rows = await this.postPlatformRepository.find({
        where: { postId: post.id, isEnabled: true },
        relations: ['socialAccount'],
      });
      const describe = (row: PostPlatform) => {
        const platform = row.socialAccount?.platform ?? '';
        return {
          platform: PLATFORM_NAMES[platform] ?? (platform || 'Platform'),
          accountName: row.socialAccount?.accountName ?? '',
          url: row.publishedUrl || fallbackPostUrl(platform, row.platformPostId),
          error: row.errorMessage ?? null,
        };
      };
      const live = rows.filter((row) => row.publishStatus === PublishStatus.PUBLISHED).map(describe);
      const failed = rows.filter((row) => row.publishStatus === PublishStatus.FAILED).map(describe);
      if (!live.length) return;

      const label = post.title || (post.content ? post.content.slice(0, 60) : `Post ${post.id}`);
      const where = live.map((item) => item.platform).filter((v, i, all) => all.indexOf(v) === i).join(', ');
      const subject = failed.length
        ? `Your post is live on ${live.length} of ${live.length + failed.length} platforms`
        : `Your post is live on ${where}`;

      // In the app, for everyone in the workspace who wants to hear about it.
      await this.inApp.notify({
        organizationId: post.organizationId,
        audience: 'members',
        type: failed.length ? 'post_failed' : 'post_published',
        title: failed.length ? 'Your post is partly live' : `Your post is live on ${where}`,
        body: failed.length
          ? `${label} — failed on ${failed.map((f) => f.platform).join(', ')}`
          : label,
        link: `/posts/${post.id}`,
        data: { postId: post.id, live: live.length, failed: failed.length },
      });

      const recipients = await this.recipientsFor(post.organizationId, 'postPublished');
      if (!recipients.length) return;

      await this.send(recipients, subject, 'post-published', {
        heading: failed.length ? 'Your post is partly live' : 'Your post is live',
        preheader: `${label} — ${where}`,
        label,
        live,
        failed,
        postUrl: `${(process.env.FRONTEND_URL || '').replace(/\/+$/, '')}/posts/${post.id}`,
      }, post.organizationId);
    } catch (err: any) {
      this.logger.error(`notifyPostPublished failed for org ${post.organizationId}: ${err.message}`);
    }
  }

  /**
   * What the video editor's AI answered, for the person who asked: in the app, as a
   * push, and by email (unless they turned AI-reply emails off). Lists the request,
   * the reply, and what was and was not done, so nothing it did goes unseen.
   */
  async notifyAiAssistantReply(input: {
    organizationId: string;
    userId: string;
    request: string;
    reply: string;
    done: string[];
    failed: string[];
    status: 'done' | 'error';
    projectId?: string | null;
    projectName?: string | null;
  }): Promise<void> {
    try {
      const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
      const request = clip(input.request.trim(), 300);
      const reply = clip(input.reply.trim(), 600);
      const done = input.done.slice(0, 20).map((d) => clip(String(d), 160));
      const failed = input.failed.slice(0, 20).map((d) => clip(String(d), 200));
      const link = input.projectId ? `/media/video-editor?project=${encodeURIComponent(input.projectId)}` : '/media';
      const title = input.status === 'error' ? 'The AI could not finish your edit' : 'The AI replied to your edit';

      await this.inApp.notify({
        organizationId: input.organizationId,
        audience: { userIds: [input.userId] },
        type: 'ai_assistant_reply',
        title,
        body: `“${clip(request, 80)}” — ${reply}`,
        link,
        data: { request, reply, done, failed, status: input.status, projectId: input.projectId ?? null },
      });

      await this.push
        .sendToUser(input.userId, 'aiAssistantReply', {
          title,
          body: clip(reply, 180),
          data: { type: 'ai_assistant_reply', link },
          collapseKey: 'ai_assistant_reply',
        })
        .catch(() => undefined);

      const user = await this.userRepository.findOne({ where: { id: input.userId } });
      const prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(user?.notificationPreferences || {}) };
      if (!user?.email || !user.isActive || !prefs.emailNotifications || !prefs.aiAssistantReplies) return;

      await this.send([user.email], `${title}: “${clip(request, 50)}”`, 'ai-assistant-reply', {
        heading: title,
        preheader: clip(reply, 120),
        request,
        reply,
        done,
        failed,
        projectName: input.projectName || null,
        projectUrl: `${(process.env.FRONTEND_URL || '').replace(/\/+$/, '')}${link}`,
        ...(input.status === 'error' ? { accent: '#dc2626' } : {}),
      }, input.organizationId);
    } catch (err: any) {
      this.logger.error(`notifyAiAssistantReply failed for user ${input.userId}: ${err.message}`);
    }
  }

  /**
   * "Your post missed its slot — publish it now?" The button lands in the app,
   * which publishes it and shows the Published tab. Gated by the same preference
   * as a failed post: both say "something you scheduled did not go out".
   */
  async notifyPostMissed(post: {
    id: string;
    organizationId: string;
    content?: string;
    title?: string;
  }, scheduledFor: Date): Promise<void> {
    try {
      const label = post.title || (post.content ? post.content.slice(0, 60) : `Post ${post.id}`);
      const when = scheduledFor.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
      await this.inApp.notify({
        organizationId: post.organizationId,
        audience: 'members',
        type: 'post_missed',
        title: 'A scheduled post missed its slot',
        body: `${label} — scheduled for ${when}. Publish it now?`,
        link: `/posts?publish=${post.id}`,
        data: { postId: post.id, scheduledFor: scheduledFor.toISOString() },
      });
      const recipients = await this.recipientsFor(post.organizationId, 'postFailed');
      if (!recipients.length) return;
      await this.send(recipients, 'Your scheduled post was not published', 'post-missed', {
        heading: 'Your post missed its slot',
        preheader: `Scheduled for ${when} — publish it now?`,
        label,
        scheduledFor: when,
        actionUrl: `${process.env.FRONTEND_URL || ''}/posts?publish=${post.id}`,
      }, post.organizationId);
    } catch (err: any) {
      this.logger.error(`notifyPostMissed failed for org ${post.organizationId}: ${err.message}`);
    }
  }

  /** "Post failed to publish" notification. */
  async notifyPostFailed(post: {
    id: string;
    organizationId: string;
    content?: string;
    title?: string;
  }, reason?: string): Promise<void> {
    try {
      const label = post.title || (post.content ? post.content.slice(0, 60) : `Post ${post.id}`);
      await this.inApp.notify({
        organizationId: post.organizationId,
        audience: 'members',
        type: 'post_failed',
        title: 'A post failed to publish',
        body: reason ? `${label} — ${reason}` : label,
        link: `/posts/${post.id}`,
        data: { postId: post.id },
      });
      const recipients = await this.recipientsFor(post.organizationId, 'postFailed');
      if (!recipients.length) return;
      await this.send(recipients, 'Your post failed to publish', 'post-failed', {
        heading: '❌ Post failed to publish',
        preheader: reason || label,
        accent: '#d32f2f',
        label,
        reason,
      });
    } catch (err: any) {
      this.logger.error(`notifyPostFailed failed for org ${post.organizationId}: ${err.message}`);
    }
  }
}

