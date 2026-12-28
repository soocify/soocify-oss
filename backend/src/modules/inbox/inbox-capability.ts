import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { InboxChannel } from './entities/inbox-thread.entity';

/** A conversation as a platform reports it, before it becomes a thread. */
export interface PlatformThread {
  channel: InboxChannel;
  /** The platform's id for the conversation: a post id, a conversation id, a review id. */
  externalId: string;
  participantExternalId?: string;
  participantName?: string;
  participantAvatarUrl?: string;
  subject?: string;
  permalinkUrl?: string;
  rating?: number;
  messages: PlatformMessage[];
  metadata?: Record<string, any>;
}

/** One message inside a conversation, as the platform reports it. */
export interface PlatformMessage {
  externalId: string;
  text?: string;
  authorExternalId?: string;
  authorName?: string;
  /** True when the author is the connected account itself, not the other person. */
  fromMe?: boolean;
  mediaUrls?: string[];
  parentExternalId?: string;
  sentAt: Date;
  metadata?: Record<string, any>;
}

export interface PlatformReplyResult {
  externalId: string;
  sentAt: Date;
}

/**
 * What a platform can do in the inbox.
 *
 * Adapters implement only the parts their API actually supports — X charges for
 * message access, TikTok has no direct-message API at all — and the inbox asks
 * `supportsInboxChannel` before it tries. Anything not implemented simply never
 * appears, rather than failing at the point a person hits Send.
 */
export interface InboxCapableAdapter {
  /** Whether this platform can do this kind of conversation at all. */
  supportsInboxChannel(channel: InboxChannel): boolean;

  /**
   * Conversations with activity since `since`. Used by the periodic sync and as
   * the backfill when a webhook mentions a thread that is not stored yet.
   */
  fetchThreads(account: SocialAccount, channel: InboxChannel, since: Date): Promise<PlatformThread[]>;

  /**
   * Send a reply. `threadExternalId` identifies the conversation and
   * `replyToExternalId` the specific message being answered, which comment trees
   * need and direct messages ignore.
   */
  sendReply(
    account: SocialAccount,
    channel: InboxChannel,
    threadExternalId: string,
    text: string,
    replyToExternalId?: string,
  ): Promise<PlatformReplyResult>;
}

/**
 * Posting a comment on your own post, right after it publishes.
 *
 * Separate from `sendReply`: that answers a conversation, this starts one, and
 * the platforms that allow it want the published post's id rather than a thread.
 */
export interface FirstCommentCapableAdapter {
  commentOnOwnPost(
    account: SocialAccount,
    platformPostId: string,
    text: string,
  ): Promise<PlatformReplyResult>;
}

export function canCommentOnOwnPost(adapter: unknown): adapter is FirstCommentCapableAdapter {
  return typeof (adapter as FirstCommentCapableAdapter)?.commentOnOwnPost === 'function';
}

/** Narrowing helper — adapters opt in by implementing the two methods above. */
export function isInboxCapable(adapter: unknown): adapter is InboxCapableAdapter {
  const candidate = adapter as InboxCapableAdapter;
  return (
    typeof candidate?.supportsInboxChannel === 'function' &&
    typeof candidate?.fetchThreads === 'function' &&
    typeof candidate?.sendReply === 'function'
  );
}
