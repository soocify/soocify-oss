import { Logger } from '@nestjs/common';
import { InboxChannel } from '../../inbox/entities/inbox-thread.entity';
import { isInboxCapable } from '../../inbox/inbox-capability';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { Post } from '../entities/post.entity';

/** Networks where a post can be followed by a chain of replies from the same account. */
export const THREAD_PLATFORMS = ['twitter', 'bluesky', 'mastodon', 'threads'] as const;

/** Each network's limit for one post in a thread. */
export const THREAD_PART_LIMITS: Record<string, number> = {
  twitter: 280,
  bluesky: 300,
  mastodon: 500,
  threads: 500,
};

export const MAX_THREAD_PARTS = 25;

/** The follow-up posts saved with a post (the first post is the post's own content). */
export function threadPartsOf(post: Pick<Post, 'metadata'>): string[] {
  const raw = post.metadata?.thread;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((part: unknown) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .slice(0, MAX_THREAD_PARTS);
}

/**
 * Post the rest of a thread as replies, each answering the one before.
 *
 * Runs after the first post succeeded. A failed reply stops the chain (posting
 * part 4 under part 2 would read out of order) and is reported, but does not
 * mark the post failed: the first post is live and cannot be taken back.
 */
export async function publishThreadReplies(
  post: Post,
  account: SocialAccount,
  adapter: unknown,
  rootId: string | null | undefined,
  logger: Logger,
  decorate?: (text: string) => Promise<string>,
): Promise<{ posted: number; total: number; error?: string }> {
  const parts = threadPartsOf(post);
  if (!parts.length || !rootId) return { posted: 0, total: parts.length };
  if (!(THREAD_PLATFORMS as readonly string[]).includes(account.platform) || !isInboxCapable(adapter)) {
    return { posted: 0, total: parts.length };
  }

  const limit = THREAD_PART_LIMITS[account.platform] ?? 500;
  let parent = rootId;
  let posted = 0;
  for (const part of parts) {
    try {
      const text = decorate ? await decorate(part) : part;
      // Never silently over the limit: the network would refuse the whole reply.
      const fitted = [...text].length > limit ? `${[...text].slice(0, limit - 1).join('')}…` : text;
      const reply = await adapter.sendReply(account, InboxChannel.COMMENT, rootId, fitted, parent);
      if (!reply?.externalId) throw new Error('The network did not return an id for the reply.');
      parent = reply.externalId;
      posted += 1;
      // Some networks (Threads) process each post before the next can reply to it.
      await new Promise((r) => setTimeout(r, account.platform === 'threads' ? 3000 : 800));
    } catch (error: any) {
      const message = error?.response?.data?.detail || error?.response?.data?.error?.message || error?.message || 'unknown error';
      logger.warn(`Thread for post ${post.id} on ${account.platform} stopped at part ${posted + 2}: ${message}`);
      return { posted, total: parts.length, error: message };
    }
  }
  logger.log(`Thread for post ${post.id} on ${account.platform}: ${posted + 1} posts published`);
  return { posted, total: parts.length };
}
