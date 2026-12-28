import { publicFetchOptions } from '../../../common/utils/public-fetch';
import { Injectable } from '@nestjs/common';
import axios from 'axios';
import FormData from 'form-data';
import * as path from 'path';
import { BasePlatformAdapter } from './base-platform.adapter';
import { PlatformType } from '../../../common/enums';
import {
  PlatformOAuthData,
  PlatformPost,
  PlatformPostData,
  PlatformPostResult,
  TokenRefreshResult,
} from '../../../common/interfaces/platform.interface';
import { SocialAccount } from '../entities/social-account.entity';
import { POSTABLE_CHANNEL_TYPES, discord, guildIcon, messageUrl, splitPostId } from './discord-api';

/** Bots may attach files up to 10 MB in an unboosted server; larger media goes as a link. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_CONTENT = 2000;

/**
 * Discord servers, posted to by Soocify's bot.
 *
 * The account is the server (guild); posts go to its default channel, or to the
 * channel chosen for a post. Announcement channels are published to followers
 * ("crossposted") automatically.
 */
@Injectable()
export class DiscordAdapter extends BasePlatformAdapter {
  constructor() {
    super(PlatformType.DISCORD);
  }

  async connect(oauthData: PlatformOAuthData, organizationId: string, clientId?: string): Promise<Partial<SocialAccount>> {
    const guildId = oauthData.accountId!;
    const guild = await discord('GET', `/guilds/${guildId}?with_counts=true`);
    const channels = await this.listChannels(guildId);
    const preferred =
      channels.find((c) => c.id === oauthData.metadata?.channelId) ||
      channels.find((c) => c.id === guild.system_channel_id) ||
      channels.find((c) => /announce|news|general/i.test(c.name)) ||
      channels[0];
    return {
      platform: PlatformType.DISCORD,
      accountId: guild.id,
      accountName: guild.name,
      // The bot token lives in the environment; this marks the account as connected.
      accessToken: 'discord-bot',
      profileImageUrl: guildIcon(guild),
      followerCount: guild.approximate_member_count ?? 0,
      organizationId,
      clientId,
      metadata: {
        guildId: guild.id,
        channelId: preferred?.id || null,
        channelName: preferred?.name || null,
        permissions: oauthData.metadata?.permissions,
        manage: Boolean(oauthData.metadata?.manage),
      },
    };
  }

  /** Text and announcement channels, in the server's order. */
  async listChannels(guildId: string): Promise<{ id: string; name: string; type: number; parentId: string | null; position: number }[]> {
    const all: any[] = await discord('GET', `/guilds/${guildId}/channels`);
    return all
      .filter((c) => POSTABLE_CHANNEL_TYPES.includes(c.type))
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, name: c.name, type: c.type, parentId: c.parent_id ?? null, position: c.position }));
  }

  async post(account: SocialAccount, postData: PlatformPostData): Promise<PlatformPostResult> {
    const channelId = postData.discordChannelId || account.metadata?.channelId;
    if (!channelId) {
      return this.fail('Choose a channel for this Discord server first (Social accounts → Discord → Channel).');
    }
    try {
      const message = await this.sendMessage(channelId, postData.content || '', postData.mediaUrls || [], postData.linkUrl);
      // Announcement channels: publish to every server that follows the channel.
      const channel = await discord('GET', `/channels/${channelId}`).catch(() => null);
      if (channel?.type === 5) {
        await discord('POST', `/channels/${channelId}/messages/${message.id}/crosspost`).catch((e) =>
          this.logger.warn(`Crosspost failed for ${message.id}: ${e.message}`),
        );
      }
      const result = this.createSuccessResult(`${channelId}:${message.id}`, messageUrl(account.accountId, channelId, message.id), {
        channelId,
      });
      this.logSuccess(account, result);
      return result;
    } catch (error: any) {
      this.logError(account, error);
      return this.fail(error.message);
    }
  }

  /**
   * Send a message with media. Files up to 10 MB are attached (up to 10); bigger
   * ones are linked, which Discord previews inline for images and video.
   */
  async sendMessage(channelId: string, content: string, mediaUrls: string[] = [], linkUrl?: string, replyTo?: string) {
    const links: string[] = [];
    const files: { buffer: Buffer; name: string; type: string }[] = [];
    for (const url of mediaUrls.slice(0, 10)) {
      try {
        const head = await axios.head(url, { timeout: 15_000 }).catch(() => null);
        const size = Number(head?.headers?.['content-length'] || 0);
        if (size && size > MAX_ATTACHMENT_BYTES) {
          links.push(url);
          continue;
        }
        const res = await axios.get(url, { ...publicFetchOptions(url),  responseType: 'arraybuffer', timeout: 120_000, maxContentLength: MAX_ATTACHMENT_BYTES });
        const name = path.basename(new URL(url).pathname) || `file-${files.length + 1}`;
        files.push({ buffer: Buffer.from(res.data), name, type: String(res.headers['content-type'] || 'application/octet-stream') });
      } catch {
        links.push(url);
      }
    }
    const text = [content, linkUrl && !content.includes(linkUrl) ? linkUrl : '', ...links].filter(Boolean).join('\n');
    const payload: Record<string, any> = {
      content: text.length > MAX_CONTENT ? `${text.slice(0, MAX_CONTENT - 1)}…` : text,
      allowed_mentions: { parse: ['users', 'roles', 'everyone'] },
      ...(replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {}),
    };
    if (!files.length) return discord('POST', `/channels/${channelId}/messages`, payload);

    const form = new FormData();
    payload.attachments = files.map((f, i) => ({ id: i, filename: f.name }));
    form.append('payload_json', JSON.stringify(payload));
    files.forEach((f, i) => form.append(`files[${i}]`, f.buffer, { filename: f.name, contentType: f.type }));
    return discord('POST', `/channels/${channelId}/messages`, form, { headers: form.getHeaders() });
  }

  async editMessage(postId: string, content: string) {
    const { channelId, messageId } = splitPostId(postId);
    return discord('PATCH', `/channels/${channelId}/messages/${messageId}`, { content: content.slice(0, MAX_CONTENT) });
  }

  async deletePost(postId: string) {
    const { channelId, messageId } = splitPostId(postId);
    await discord('DELETE', `/channels/${channelId}/messages/${messageId}`);
  }

  async fetchPosts(_account: SocialAccount, _days: number): Promise<PlatformPost[]> {
    // Posting only: Discord has no per-message reach metrics to sync.
    return [];
  }

  async refreshToken(account: SocialAccount): Promise<TokenRefreshResult> {
    return { accessToken: account.accessToken, expiresAt: account.tokenExpiresAt };
  }

  async ensureValidToken(account: SocialAccount): Promise<string> {
    return account.accessToken;
  }

  /** Still connected if the bot can still see the server. */
  async validateToken(account: SocialAccount): Promise<boolean> {
    try {
      await discord('GET', `/guilds/${account.accountId}`);
      return true;
    } catch {
      return false;
    }
  }

  async getAccountInfo(account: SocialAccount): Promise<Record<string, any>> {
    try {
      const guild = await discord('GET', `/guilds/${account.accountId}?with_counts=true`);
      return {
        id: guild.id,
        name: guild.name,
        followers_count: guild.approximate_member_count,
        online: guild.approximate_presence_count,
        icon: guildIcon(guild),
      };
    } catch (error: any) {
      this.logger.warn(`Discord server info failed for ${account.accountId}: ${error.message}`);
      return {};
    }
  }

  getPostingLimits() {
    return {
      maxTextLength: MAX_CONTENT,
      maxMediaCount: 10,
      supportedMediaTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'],
    };
  }

  private fail(error: string): PlatformPostResult {
    return { success: false, error, platform: PlatformType.DISCORD, publishedAt: new Date() };
  }
}
