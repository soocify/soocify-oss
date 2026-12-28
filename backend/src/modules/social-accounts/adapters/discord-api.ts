import axios, { AxiosRequestConfig } from 'axios';

/**
 * A small client for Discord's REST API, authenticated as Soocify's bot.
 *
 * Discord servers are connected by installing one shared bot into them, so every
 * call uses the same bot token from the environment rather than a per-account one.
 * The server's id (guild id) is what identifies the account.
 */
export const DISCORD_API = 'https://discord.com/api/v10';

export function assertDiscordSnowflake(value: string | undefined | null, label = 'Discord ID'): string {
  const id = String(value || '').trim();
  if (!SNOWFLAKE_RE.test(id)) {
    throw new DiscordApiError(`Invalid ${label}.`, 400);
  }
  return id;
}

export const discordConfigured = () => Boolean(process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CLIENT_ID);

/** Channel types that can hold posts: text (0) and announcement (5). Forum (15) takes threads. */
export const POSTABLE_CHANNEL_TYPES = [0, 5];

export class DiscordApiError extends Error {
  constructor(message: string, public readonly status?: number, public readonly code?: number) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SNOWFLAKE_RE = /^\d{15,22}$/;

/** Call the API as the bot. Retries once on a rate limit, waiting as long as Discord asks. */
export async function discord<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  data?: any,
  extra: AxiosRequestConfig & { reason?: string } = {},
): Promise<T> {
  if (!path.startsWith('/') || /(?:^|\/)\.\.(?:\/|$)|\\|#|\r|\n/.test(path)) {
    throw new DiscordApiError('Invalid Discord API path.', 400);
  }
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) throw new DiscordApiError('Discord is not configured on this server. Set DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID.');
  const { reason, ...config } = extra;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await axios.request<T>({
        method,
        url: `${DISCORD_API}${path}`,
        data,
        timeout: 60_000,
        maxBodyLength: Infinity,
        ...config,
        headers: {
          Authorization: `Bot ${token}`,
          'User-Agent': 'SoocifyBot (https://soocify.com, 1.0)',
          ...(reason ? { 'X-Audit-Log-Reason': encodeURIComponent(reason).slice(0, 500) } : {}),
          ...(config.headers || {}),
        },
      });
      return res.data;
    } catch (error: any) {
      const status = error?.response?.status;
      const body = error?.response?.data;
      if (status === 429 && attempt < 2) {
        await sleep(Math.min(10_000, Math.ceil((Number(body?.retry_after) || 1) * 1000)));
        continue;
      }
      const message =
        status === 403
          ? `Discord refused: the Soocify bot is missing a permission in this server or channel (${body?.message || 'Missing Permissions'}).`
          : status === 404
            ? `Discord could not find that ${body?.message?.replace(/^Unknown /i, '').toLowerCase() || 'item'}. The bot may have been removed from the server.`
            : body?.message
              ? `Discord: ${body.message}`
              : error?.message || 'Discord request failed';
      throw new DiscordApiError(message, status, body?.code);
    }
  }
  throw new DiscordApiError('Discord kept rate-limiting the request. Try again in a minute.');
}

/** A link to a message in the Discord app. */
export const messageUrl = (guildId: string, channelId: string, messageId: string) =>
  `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;

/** Our stored post id is "channelId:messageId". */
export function splitPostId(id: string): { channelId: string; messageId: string } {
  const [channelId, messageId] = String(id || '').split(':');
  if (!channelId || !messageId) throw new DiscordApiError('That is not a Discord message id.');
  return { channelId, messageId };
}

export const guildIcon = (guild: { id: string; icon?: string | null }) =>
  guild.icon ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=256` : undefined;
