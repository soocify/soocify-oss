import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';

export interface NotificationPreferences {
  emailNotifications: boolean;
  postPublished: boolean;
  postFailed: boolean;
  weeklyReport: boolean;
  monthlyReport: boolean;
  marketingEmails: boolean;
  /** An email each time the video editor's AI answers a request: what was asked, what it said and did. */
  aiAssistantReplies: boolean;

  /**
   * The master switch for push, and then one per kind of event.
   *
   * Separate from the email keys above deliberately: somebody who wants an email
   * when a post fails does not necessarily want their phone to buzz, and the two
   * channels suit different events. A comment on a community post is worth a
   * push and not worth an email.
   */
  pushNotifications: boolean;
  pushPostPublished: boolean;
  pushPostFailed: boolean;
  pushApprovalRequested: boolean;
  pushApprovalDecided: boolean;
  pushAiGenerationReady: boolean;
  pushAiAssistantReply: boolean;
  pushInboxMessage: boolean;
  /** A bid on your brief, a bid accepted, an engagement moving on. */
  pushMarketplaceActivity: boolean;
  pushNewFollower: boolean;
  pushCommunityComment: boolean;
  pushCommunityLike: boolean;
  pushCommunityRemix: boolean;
  pushModerationOutcome: boolean;
}

/** The event names `PushService` accepts, each mapping to a preference key. */
export type PushEventKey =
  | 'postPublished'
  | 'postFailed'
  | 'approvalRequested'
  | 'approvalDecided'
  | 'aiGenerationReady'
  | 'aiAssistantReply'
  | 'inboxMessage'
  | 'marketplaceActivity'
  | 'newFollower'
  | 'communityComment'
  | 'communityLike'
  | 'communityRemix'
  | 'moderationOutcome';

/** Which preference key gates which event. */
const PUSH_EVENT_PREFERENCE: Record<PushEventKey, keyof NotificationPreferences> = {
  postPublished: 'pushPostPublished',
  postFailed: 'pushPostFailed',
  approvalRequested: 'pushApprovalRequested',
  approvalDecided: 'pushApprovalDecided',
  aiGenerationReady: 'pushAiGenerationReady',
  aiAssistantReply: 'pushAiAssistantReply',
  inboxMessage: 'pushInboxMessage',
  marketplaceActivity: 'pushMarketplaceActivity',
  newFollower: 'pushNewFollower',
  communityComment: 'pushCommunityComment',
  communityLike: 'pushCommunityLike',
  communityRemix: 'pushCommunityRemix',
  moderationOutcome: 'pushModerationOutcome',
};

// Defaults applied when a user has never saved preferences.
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  emailNotifications: true,
  postPublished: true,
  postFailed: true,
  weeklyReport: true,
  monthlyReport: false,
  marketingEmails: false,
  aiAssistantReplies: true,

  // Push defaults on for what the person asked for or is waiting on, and off for
  // the high-volume social events. A like is the one notification a busy feed can
  // produce hundreds of, and defaulting it on is how an app gets muted entirely.
  pushNotifications: true,
  pushPostPublished: true,
  pushPostFailed: true,
  pushApprovalRequested: true,
  pushApprovalDecided: true,
  pushAiGenerationReady: true,
  pushAiAssistantReply: true,
  pushInboxMessage: true,
  pushMarketplaceActivity: true,
  pushNewFollower: true,
  pushCommunityComment: true,
  pushCommunityLike: false,
  pushCommunityRemix: true,
  pushModerationOutcome: true,
};

@Injectable()
export class NotificationPreferencesService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  /** Resolve a user's preferences, merged over defaults. */
  async get(userId: string): Promise<NotificationPreferences> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    return { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(user.notificationPreferences || {}) };
  }

  /**
   * Whether this user wants a push for this kind of event.
   *
   * Two gates, both of which must be open: the master switch and the per-event
   * key. Checked here rather than at each call site so one mute works everywhere,
   * including for any feature added later.
   */
  async allowsPush(userId: string, event: PushEventKey): Promise<boolean> {
    const prefs = await this.get(userId);
    if (!prefs.pushNotifications) return false;
    const key = PUSH_EVENT_PREFERENCE[event];
    return key ? prefs[key] !== false : true;
  }

  /** Persist a user's preferences (only known boolean keys are stored). */
  async update(
    userId: string,
    prefs: Partial<NotificationPreferences>,
  ): Promise<NotificationPreferences> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const merged: NotificationPreferences = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      ...(user.notificationPreferences || {}),
    };
    for (const key of Object.keys(DEFAULT_NOTIFICATION_PREFERENCES) as (keyof NotificationPreferences)[]) {
      if (typeof prefs[key] === 'boolean') {
        merged[key] = prefs[key] as boolean;
      }
    }

    user.notificationPreferences = merged as unknown as Record<string, boolean>;
    await this.userRepository.save(user);
    return merged;
  }
}
