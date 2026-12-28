import { ConfigService } from '@nestjs/config';
import { PlatformType } from '../../common/enums';

/**
 * How new comments and messages reach Soocify for each platform.
 *
 * `webhook`: the platform pushes them, so they arrive within seconds.
 * `polling`: Soocify asks on a timer, because the platform has no push for
 * conversations (TikTok, YouTube, Pinterest), or because ours is not switched on
 * yet (Threads before Meta approves reply access, X without a paid API plan,
 * LinkedIn before Community Management approval).
 */
export type InboxDelivery = 'webhook' | 'polling';

/** Minutes between checks for platforms that do not push. */
export const POLL_MINUTES = 10;
/** The same, for organizations with AI replies switched on: replies should not wait. */
export const FAST_POLL_MINUTES = 2;

export function inboxDelivery(platform: PlatformType | string, config: ConfigService): InboxDelivery {
  const on = (key: string) => {
    const value = config.get<string>(key);
    return Boolean(value && value !== 'false');
  };

  switch (platform) {
    case PlatformType.FACEBOOK:
    case PlatformType.INSTAGRAM:
    case PlatformType.WHATSAPP:
      return on('META_WEBHOOK_VERIFY_TOKEN') ? 'webhook' : 'polling';
    case PlatformType.THREADS:
      // Set once the Threads app has reply access and the webhook is subscribed in Meta.
      return on('THREADS_WEBHOOKS_ENABLED') ? 'webhook' : 'polling';
    case PlatformType.TWITTER:
      // Account Activity needs a paid X API plan; set once the webhook is registered.
      return on('X_WEBHOOKS_ENABLED') ? 'webhook' : 'polling';
    default:
      return 'polling';
  }
}
