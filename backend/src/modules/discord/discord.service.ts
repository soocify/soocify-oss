import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PlatformType } from '../../common/enums';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { SocialAccountsService } from '../social-accounts/social-accounts.service';
import { PlatformAdapterFactory } from '../social-accounts/adapters/platform-adapter.factory';
import { DiscordAdapter } from '../social-accounts/adapters/discord.adapter';
import { DISCORD_API, DiscordApiError, assertDiscordSnowflake, discord, discordConfigured, messageUrl } from '../social-accounts/adapters/discord-api';
import { publicFetchOptions } from '../../common/utils/public-fetch';

const P = (bit: number) => 1n << BigInt(bit);
/** Post, attach, mention, react, pin (Pin Messages is its own bit, 51), manage messages, and create events. */
const PUBLISH_PERMISSIONS =
  P(6) | P(10) | P(11) | P(13) | P(14) | P(15) | P(16) | P(17) | P(33) | P(35) | P(38) | P(44) | P(51);
/**
 * Plus running the server: kick, ban, time out, manage channels, server settings,
 * roles and AutoMod (Manage Server), and view the audit log.
 */
const MANAGE_PERMISSIONS = PUBLISH_PERMISSIONS | P(1) | P(2) | P(4) | P(5) | P(7) | P(28) | P(40);

/** Discord permission names people and agents can use, mapped to their bits. */
export const PERMISSION_BITS: Record<string, bigint> = {
  view_channel: P(10),
  send_messages: P(11),
  send_messages_in_threads: P(38),
  create_public_threads: P(35),
  embed_links: P(14),
  attach_files: P(15),
  add_reactions: P(6),
  mention_everyone: P(17),
  read_message_history: P(16),
  manage_messages: P(13),
  pin_messages: P(51),
  manage_channels: P(4),
  manage_roles: P(28),
  manage_threads: P(34),
  kick_members: P(1),
  ban_members: P(2),
  moderate_members: P(40),
  connect: P(20),
  speak: P(21),
  stream: P(9),
  use_application_commands: P(31),
  create_events: P(44),
  manage_events: P(33),
  change_nickname: P(26),
  create_instant_invite: P(0),
};

const CHANNEL_TYPES: Record<string, number> = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15 };
const CHANNEL_KIND = Object.fromEntries(Object.entries(CHANNEL_TYPES).map(([k, v]) => [v, k])) as Record<number, string>;

function toBits(names: string[] | undefined): string {
  let bits = 0n;
  for (const raw of names || []) {
    const bit = PERMISSION_BITS[String(raw).toLowerCase().replace(/[\s-]+/g, '_')];
    if (bit === undefined) {
      throw new BadRequestException(`Unknown permission "${raw}". Use: ${Object.keys(PERMISSION_BITS).join(', ')}.`);
    }
    bits |= bit;
  }
  return bits.toString();
}

function colourInt(colour?: string | number | null): number | undefined {
  if (colour === undefined || colour === null || colour === '') return undefined;
  if (typeof colour === 'number') return colour;
  const hex = colour.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new BadRequestException('Colour must be a hex value like #5865F2.');
  return parseInt(hex, 16);
}

export interface ChannelInput {
  name?: string;
  type?: 'text' | 'voice' | 'category' | 'announcement' | 'stage' | 'forum';
  categoryId?: string | null;
  topic?: string;
  slowmodeSeconds?: number;
  nsfw?: boolean;
  position?: number;
  /** Only these roles (and admins) can see it. */
  privateToRoleIds?: string[];
  /** Everyone can read, only these roles (or nobody but admins) can post. */
  readOnly?: boolean;
  postingRoleIds?: string[];
}

export interface RoleInput {
  name?: string;
  colour?: string;
  showSeparately?: boolean;
  mentionable?: boolean;
  permissions?: string[];
}

export type AutoModPreset = 'block_words' | 'block_spam' | 'block_mention_spam' | 'block_profanity' | 'block_links';

interface StatePayload {
  o: string; // organization
  u: string; // user
  c?: string; // client
  m?: boolean; // moderation requested
  n: string; // nonce
  t: number; // issued at
}

export type ModerationAction = 'timeout' | 'remove_timeout' | 'kick' | 'ban' | 'unban' | 'add_role' | 'remove_role';

@Injectable()
export class DiscordService {
  private readonly logger = new Logger(DiscordService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly socialAccounts: SocialAccountsService,
    private readonly adapters: PlatformAdapterFactory,
    @InjectRepository(SocialAccount) private readonly accounts: Repository<SocialAccount>,
  ) {}

  get configured(): boolean {
    return discordConfigured() && Boolean(process.env.DISCORD_CLIENT_SECRET);
  }

  get redirectUri(): string {
    const override = (process.env.DISCORD_REDIRECT_URI || '').trim();
    if (override) return override;
    return `${(this.config.get<string>('API_URL') || '').replace(/\/+$/, '')}/api/v1/discord/callback`;
  }

  private get adapter(): DiscordAdapter {
    return this.adapters.getAdapter(PlatformType.DISCORD) as DiscordAdapter;
  }

  /* ---------- Connecting a server ---------- */

  private secret(): string {
    return this.config.get<string>('auth.jwt.secret') || process.env.JWT_SECRET || process.env.DISCORD_CLIENT_SECRET || '';
  }

  private sign(payload: StatePayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = createHmac('sha256', this.secret()).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  private verify(state: string): StatePayload {
    const [body, mac] = String(state || '').split('.');
    if (!body || !mac) throw new BadRequestException('The connection link is invalid. Start again from Soocify.');
    const expected = createHmac('sha256', this.secret()).update(body).digest('base64url');
    if (expected.length !== mac.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) {
      throw new BadRequestException('The connection link is invalid. Start again from Soocify.');
    }
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as StatePayload;
    if (Date.now() - payload.t > 30 * 60 * 1000) throw new BadRequestException('The connection link expired. Start again from Soocify.');
    return payload;
  }

  installUrl(organizationId: string, userId: string, clientId?: string, manage = false): string {
    if (!this.configured) {
      throw new BadRequestException(
        'Discord is not set up on this server yet. Add DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET and DISCORD_BOT_TOKEN to the backend .env.',
      );
    }
    const state = this.sign({ o: organizationId, u: userId, c: clientId || undefined, m: manage || undefined, n: randomBytes(8).toString('hex'), t: Date.now() });
    const params = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID!,
      scope: 'bot applications.commands',
      permissions: String(manage ? MANAGE_PERMISSIONS : PUBLISH_PERMISSIONS),
      response_type: 'code',
      redirect_uri: this.redirectUri,
      state,
      prompt: 'consent',
    });
    return `https://discord.com/oauth2/authorize?${params.toString()}`;
  }

  /**
   * Finish an install. The code is exchanged with Discord, which answers with the
   * server the bot was just added to: that is what proves this person installed it
   * there, rather than trusting the guild_id in the URL.
   */
  async completeInstall(code: string, state: string, permissions?: string): Promise<SocialAccount> {
    const payload = this.verify(state);
    if (!code) throw new BadRequestException('Discord did not return an authorization code.');
    let guildId: string | undefined;
    try {
      const res = await axios.post(
        `${DISCORD_API}/oauth2/token`,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: this.redirectUri,
          client_id: process.env.DISCORD_CLIENT_ID!,
          client_secret: process.env.DISCORD_CLIENT_SECRET!,
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20_000 },
      );
      guildId = res.data?.guild?.id;
    } catch (error: any) {
      const detail = error?.response?.data?.error_description || error?.message;
      throw new BadRequestException(`Discord refused the connection: ${detail}`);
    }
    if (!guildId) throw new BadRequestException('Discord did not say which server the bot was added to.');

    const account = await this.socialAccounts.connectDiscord(guildId, payload.o, payload.c, {
      permissions,
      manage: Boolean(payload.m),
    });
    this.logger.log(`Connected Discord server ${guildId} to org ${payload.o}`);
    return account;
  }

  /* ---------- Account helpers ---------- */

  async account(organizationId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.accounts.findOne({ where: { id: accountId, organizationId, platform: PlatformType.DISCORD } });
    if (!account) throw new NotFoundException('That Discord server is not connected to this workspace.');
    return account;
  }

  /** Discord servers connected to this workspace. */
  async servers(organizationId: string) {
    const list = await this.accounts.find({ where: { organizationId, platform: PlatformType.DISCORD } });
    return list.map((a) => ({
      id: a.id,
      name: a.accountName,
      guildId: a.accountId,
      icon: a.profileImageUrl,
      members: a.followerCount,
      defaultChannelId: a.metadata?.channelId || null,
      defaultChannelName: a.metadata?.channelName || null,
      moderation: Boolean(a.metadata?.manage),
    }));
  }

  private wrap<T>(promise: Promise<T>): Promise<T> {
    return promise.catch((error) => {
      if (error instanceof DiscordApiError) {
        if (error.status === 403) throw new ForbiddenException(error.message);
        if (error.status === 404) throw new NotFoundException(error.message);
        throw new BadRequestException(error.message);
      }
      throw error;
    });
  }

  /** Channels must belong to this server. */
  private async assertChannel(account: SocialAccount, channelId: string) {
    const channel = await this.wrap(discord('GET', `/channels/${channelId}`));
    if (channel.guild_id !== account.accountId) throw new BadRequestException('That channel is not in this server.');
    return channel;
  }

  async channels(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const list = await this.wrap(this.adapter.listChannels(account.accountId));
    return list.map((c) => ({ ...c, kind: c.type === 5 ? 'announcement' : 'text', isDefault: c.id === account.metadata?.channelId }));
  }

  async setDefaultChannel(organizationId: string, accountId: string, channelId: string) {
    const account = await this.account(organizationId, accountId);
    const channel = await this.assertChannel(account, channelId);
    account.metadata = { ...(account.metadata || {}), channelId: channel.id, channelName: channel.name };
    await this.accounts.save(account);
    return { channelId: channel.id, channelName: channel.name };
  }

  /* ---------- Messages ---------- */

  async sendMessage(
    organizationId: string,
    accountId: string,
    input: { channelId?: string; content: string; mediaUrls?: string[]; replyTo?: string },
  ) {
    const account = await this.account(organizationId, accountId);
    const channelId = input.channelId || account.metadata?.channelId;
    if (!channelId) throw new BadRequestException('Choose a channel.');
    await this.assertChannel(account, channelId);
    if (!input.content?.trim() && !input.mediaUrls?.length) throw new BadRequestException('Write something or attach media.');
    const message = await this.wrap(this.adapter.sendMessage(channelId, input.content || '', input.mediaUrls || [], undefined, input.replyTo));
    return { channelId, messageId: message.id, url: messageUrl(account.accountId, channelId, message.id) };
  }

  async recentMessages(organizationId: string, accountId: string, channelId: string, limit = 25) {
    const account = await this.account(organizationId, accountId);
    await this.assertChannel(account, channelId);
    const list: any[] = await this.wrap(discord('GET', `/channels/${channelId}/messages?limit=${Math.min(100, Math.max(1, limit))}`));
    return list.map((m) => ({
      id: m.id,
      author: m.author?.global_name || m.author?.username,
      authorId: m.author?.id,
      bot: Boolean(m.author?.bot),
      // Without the Message Content intent, Discord hides other people's text from bots.
      content: m.content,
      attachments: (m.attachments || []).map((a: any) => a.url),
      pinned: m.pinned,
      createdAt: m.timestamp,
      url: messageUrl(account.accountId, channelId, m.id),
    }));
  }

  async editMessage(organizationId: string, accountId: string, channelId: string, messageId: string, content: string) {
    const account = await this.account(organizationId, accountId);
    const safeChannelId = assertDiscordSnowflake(channelId, 'channel ID');
    const safeMessageId = assertDiscordSnowflake(messageId, 'message ID');
    await this.assertChannel(account, safeChannelId);
    await this.wrap(this.adapter.editMessage(`${safeChannelId}:${safeMessageId}`, content));
    return { ok: true };
  }

  async deleteMessage(organizationId: string, accountId: string, channelId: string, messageId: string, reason?: string) {
    const account = await this.account(organizationId, accountId);
    const safeChannelId = assertDiscordSnowflake(channelId, 'channel ID');
    const safeMessageId = assertDiscordSnowflake(messageId, 'message ID');
    await this.assertChannel(account, safeChannelId);
    await this.wrap(discord('DELETE', `/channels/${safeChannelId}/messages/${safeMessageId}`, undefined, { reason }));
    return { ok: true };
  }

  async pin(organizationId: string, accountId: string, channelId: string, messageId: string, pinned: boolean) {
    const account = await this.account(organizationId, accountId);
    const safeChannelId = assertDiscordSnowflake(channelId, 'channel ID');
    const safeMessageId = assertDiscordSnowflake(messageId, 'message ID');
    await this.assertChannel(account, safeChannelId);
    await this.wrap(discord(pinned ? 'PUT' : 'DELETE', `/channels/${safeChannelId}/pins/${safeMessageId}`));
    return { ok: true, pinned };
  }

  /* ---------- Events ---------- */

  async events(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const list: any[] = await this.wrap(discord('GET', `/guilds/${account.accountId}/scheduled-events?with_user_count=true`));
    return list.map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description,
      start: e.scheduled_start_time,
      end: e.scheduled_end_time,
      location: e.entity_metadata?.location || null,
      channelId: e.channel_id,
      interested: e.user_count,
      status: ['', 'scheduled', 'active', 'completed', 'cancelled'][e.status] || e.status,
      url: `https://discord.com/events/${account.accountId}/${e.id}`,
    }));
  }

  /** An event in a voice/stage channel, or somewhere else (a link or a place) with an end time. */
  async createEvent(
    organizationId: string,
    accountId: string,
    input: { name: string; start: string; end?: string; description?: string; location?: string; channelId?: string },
  ) {
    const account = await this.account(organizationId, accountId);
    const start = new Date(input.start);
    if (Number.isNaN(start.getTime()) || start.getTime() < Date.now()) throw new BadRequestException('Give a start time in the future.');
    let body: Record<string, any>;
    if (input.channelId) {
      const channel = await this.assertChannel(account, input.channelId);
      body = { channel_id: channel.id, entity_type: channel.type === 13 ? 1 : 2 };
    } else {
      const end = input.end ? new Date(input.end) : new Date(start.getTime() + 60 * 60 * 1000);
      body = { entity_type: 3, entity_metadata: { location: (input.location || 'Online').slice(0, 100) }, scheduled_end_time: end.toISOString() };
    }
    const event = await this.wrap(
      discord('POST', `/guilds/${account.accountId}/scheduled-events`, {
        ...body,
        name: input.name.slice(0, 100),
        description: input.description?.slice(0, 1000),
        scheduled_start_time: start.toISOString(),
        privacy_level: 2,
      }),
    );
    return { id: event.id, url: `https://discord.com/events/${account.accountId}/${event.id}` };
  }

  async deleteEvent(organizationId: string, accountId: string, eventId: string) {
    const account = await this.account(organizationId, accountId);
    const safeEventId = assertDiscordSnowflake(eventId, 'event ID');
    await this.wrap(discord('DELETE', `/guilds/${account.accountId}/scheduled-events/${safeEventId}`));
    return { ok: true };
  }

  /* ---------- Server ---------- */

  async stats(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const [guild, channels] = await Promise.all([
      this.wrap(discord('GET', `/guilds/${account.accountId}?with_counts=true`)),
      this.wrap(discord('GET', `/guilds/${account.accountId}/channels`)),
    ]);
    if (guild.approximate_member_count !== undefined && guild.approximate_member_count !== account.followerCount) {
      account.followerCount = guild.approximate_member_count;
      await this.accounts.save(account);
    }
    return {
      name: guild.name,
      members: guild.approximate_member_count,
      online: guild.approximate_presence_count,
      boosts: guild.premium_subscription_count,
      boostTier: guild.premium_tier,
      channels: (channels as any[]).length,
      roles: (guild.roles || []).length,
      createdAt: new Date(Number((BigInt(guild.id) >> 22n) + 1420070400000n)).toISOString(),
    };
  }

  async roles(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const list: any[] = await this.wrap(discord('GET', `/guilds/${account.accountId}/roles`));
    return list
      .filter((r) => r.name !== '@everyone' && !r.managed)
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name, color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : null }));
  }

  async findMembers(organizationId: string, accountId: string, query: string) {
    const account = await this.account(organizationId, accountId);
    if (!query?.trim()) throw new BadRequestException('Search for a name.');
    const list: any[] = await this.wrap(
      discord('GET', `/guilds/${account.accountId}/members/search?query=${encodeURIComponent(query.trim())}&limit=20`),
    );
    return list.map((m) => ({
      userId: m.user?.id,
      username: m.user?.username,
      displayName: m.nick || m.user?.global_name || m.user?.username,
      roles: m.roles,
      joinedAt: m.joined_at,
      timedOutUntil: m.communication_disabled_until,
    }));
  }

  /** Moderation, only on servers connected with moderation allowed. */
  async moderate(
    organizationId: string,
    accountId: string,
    input: { action: ModerationAction; userId: string; minutes?: number; roleId?: string; reason?: string; deleteMessageHours?: number },
  ) {
    const account = await this.account(organizationId, accountId);
    if (!account.metadata?.manage) {
      throw new ForbiddenException('Server management is off for this server. Reconnect it in Soocify with "Allow server management" switched on.');
    }
    if (!/^\d{5,25}$/.test(String(input.userId || ''))) throw new BadRequestException('Give the member\'s Discord user id.');
    const g = account.accountId;
    const u = input.userId;
    const reason = input.reason ? `${input.reason} (via Soocify)` : 'Via Soocify';
    switch (input.action) {
      case 'timeout': {
        const minutes = Math.min(28 * 24 * 60, Math.max(1, Number(input.minutes) || 10));
        await this.wrap(discord('PATCH', `/guilds/${g}/members/${u}`, { communication_disabled_until: new Date(Date.now() + minutes * 60000).toISOString() }, { reason }));
        return { ok: true, action: 'timeout', minutes };
      }
      case 'remove_timeout':
        await this.wrap(discord('PATCH', `/guilds/${g}/members/${u}`, { communication_disabled_until: null }, { reason }));
        return { ok: true, action: 'remove_timeout' };
      case 'kick':
        await this.wrap(discord('DELETE', `/guilds/${g}/members/${u}`, undefined, { reason }));
        return { ok: true, action: 'kick' };
      case 'ban': {
        const hours = Math.min(168, Math.max(0, Number(input.deleteMessageHours) || 0));
        await this.wrap(discord('PUT', `/guilds/${g}/bans/${u}`, { delete_message_seconds: hours * 3600 }, { reason }));
        return { ok: true, action: 'ban' };
      }
      case 'unban':
        await this.wrap(discord('DELETE', `/guilds/${g}/bans/${u}`, undefined, { reason }));
        return { ok: true, action: 'unban' };
      case 'add_role':
      case 'remove_role': {
        if (!input.roleId) throw new BadRequestException('Choose a role.');
        const safeRoleId = assertDiscordSnowflake(input.roleId, 'role ID');
        await this.wrap(discord(input.action === 'add_role' ? 'PUT' : 'DELETE', `/guilds/${g}/members/${u}/roles/${safeRoleId}`, undefined, { reason }));
        return { ok: true, action: input.action };
      }
      default:
        throw new BadRequestException('Unknown moderation action.');
    }
  }

  /* ---------- Building the server (needs "Allow server management") ---------- */

  private async managed(organizationId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.account(organizationId, accountId);
    if (!account.metadata?.manage) {
      throw new ForbiddenException(
        'Server management is off for this Discord server. Reconnect it in Soocify with "Allow server management" switched on.',
      );
    }
    return account;
  }

  /** Every channel and category, grouped the way Discord shows them. */
  async structure(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const all: any[] = await this.wrap(discord('GET', `/guilds/${account.accountId}/channels`));
    const sorted = all.sort((a, b) => a.position - b.position);
    const view = (c: any) => ({
      id: c.id,
      name: c.name,
      kind: CHANNEL_KIND[c.type] || `type ${c.type}`,
      topic: c.topic || undefined,
      slowmodeSeconds: c.rate_limit_per_user || undefined,
      private: (c.permission_overwrites || []).some((o: any) => o.id === account.accountId && (BigInt(o.deny) & P(10)) !== 0n),
    });
    const categories = sorted.filter((c) => c.type === 4).map((c) => ({ ...view(c), channels: sorted.filter((x) => x.parent_id === c.id).map(view) }));
    return { uncategorised: sorted.filter((c) => c.type !== 4 && !c.parent_id).map(view), categories };
  }

  private overwritesFor(guildId: string, botId: string, input: ChannelInput) {
    const VIEW = P(10);
    const SEND = P(11) | P(38) | P(35);
    const overwrites: any[] = [];
    if (input.privateToRoleIds?.length) {
      overwrites.push({ id: guildId, type: 0, allow: '0', deny: VIEW.toString() });
      for (const id of input.privateToRoleIds) overwrites.push({ id, type: 0, allow: VIEW.toString(), deny: '0' });
    }
    if (input.readOnly) {
      const everyone = overwrites.find((o) => o.id === guildId);
      if (everyone) everyone.deny = (BigInt(everyone.deny) | SEND).toString();
      else overwrites.push({ id: guildId, type: 0, allow: '0', deny: SEND.toString() });
      for (const id of input.postingRoleIds || []) {
        const existing = overwrites.find((o) => o.id === id);
        if (existing) existing.allow = (BigInt(existing.allow) | SEND).toString();
        else overwrites.push({ id, type: 0, allow: SEND.toString(), deny: '0' });
      }
    }
    // Keep the bot able to see and post wherever it locks others out.
    if (overwrites.length) overwrites.push({ id: botId, type: 1, allow: (VIEW | SEND | P(13) | P(51)).toString(), deny: '0' });
    return overwrites;
  }

  private botUserId(): string {
    return process.env.DISCORD_CLIENT_ID!;
  }

  async createChannel(organizationId: string, accountId: string, input: ChannelInput) {
    const account = await this.managed(organizationId, accountId);
    if (!input.name?.trim()) throw new BadRequestException('Give the channel a name.');
    const type = CHANNEL_TYPES[input.type || 'text'];
    if (type === undefined) throw new BadRequestException(`type must be one of ${Object.keys(CHANNEL_TYPES).join(', ')}.`);
    if (type === 5) {
      const guild = await this.wrap(discord('GET', `/guilds/${account.accountId}`));
      if (!(guild.features || []).includes('COMMUNITY')) {
        throw new BadRequestException('Announcement channels need Community turned on: Server Settings → Enable Community.');
      }
    }
    const overwrites = this.overwritesFor(account.accountId, this.botUserId(), input);
    const channel = await this.wrap(
      discord(
        'POST',
        `/guilds/${account.accountId}/channels`,
        {
          name: input.name.trim().slice(0, 100),
          type,
          ...(input.categoryId && type !== 4 ? { parent_id: input.categoryId } : {}),
          ...(input.topic && [0, 5, 15].includes(type) ? { topic: input.topic.slice(0, 1024) } : {}),
          ...(input.slowmodeSeconds ? { rate_limit_per_user: Math.min(21600, Math.max(0, input.slowmodeSeconds)) } : {}),
          ...(input.nsfw ? { nsfw: true } : {}),
          ...(input.position !== undefined ? { position: input.position } : {}),
          ...(overwrites.length ? { permission_overwrites: overwrites } : {}),
        },
        { reason: 'Created via Soocify' },
      ),
    );
    return { id: channel.id, name: channel.name, kind: CHANNEL_KIND[channel.type], url: `https://discord.com/channels/${account.accountId}/${channel.id}` };
  }

  async updateChannel(organizationId: string, accountId: string, channelId: string, input: ChannelInput) {
    const account = await this.managed(organizationId, accountId);
    await this.assertChannel(account, channelId);
    const body: Record<string, any> = {};
    if (input.name) body.name = input.name.trim().slice(0, 100);
    if (input.topic !== undefined) body.topic = input.topic.slice(0, 1024);
    if (input.slowmodeSeconds !== undefined) body.rate_limit_per_user = Math.min(21600, Math.max(0, input.slowmodeSeconds));
    if (input.nsfw !== undefined) body.nsfw = input.nsfw;
    if (input.categoryId !== undefined) body.parent_id = input.categoryId;
    if (input.position !== undefined) body.position = input.position;
    if (input.privateToRoleIds || input.readOnly !== undefined) {
      body.permission_overwrites = this.overwritesFor(account.accountId, this.botUserId(), input);
    }
    if (!Object.keys(body).length) throw new BadRequestException('Nothing to change.');
    const channel = await this.wrap(discord('PATCH', `/channels/${channelId}`, body, { reason: 'Updated via Soocify' }));
    return { id: channel.id, name: channel.name, kind: CHANNEL_KIND[channel.type] };
  }

  async deleteChannel(organizationId: string, accountId: string, channelId: string) {
    const account = await this.managed(organizationId, accountId);
    const channel = await this.assertChannel(account, channelId);
    await this.wrap(discord('DELETE', `/channels/${channelId}`, undefined, { reason: 'Deleted via Soocify' }));
    if (account.metadata?.channelId === channelId) {
      account.metadata = { ...account.metadata, channelId: null, channelName: null };
      await this.accounts.save(account);
    }
    return { ok: true, deleted: channel.name };
  }

  /** Allow or deny named permissions for one role (or @everyone) in one channel. */
  async setChannelAccess(
    organizationId: string,
    accountId: string,
    channelId: string,
    input: { roleId?: string; allow?: string[]; deny?: string[]; reset?: boolean },
  ) {
    const account = await this.managed(organizationId, accountId);
    const safeChannelId = assertDiscordSnowflake(channelId, 'channel ID');
    await this.assertChannel(account, safeChannelId);
    const target = input.roleId ? assertDiscordSnowflake(input.roleId, 'role ID') : account.accountId; // the guild id is @everyone
    if (input.reset) {
      await this.wrap(discord('DELETE', `/channels/${safeChannelId}/permissions/${target}`, undefined, { reason: 'Via Soocify' }));
      return { ok: true, reset: true };
    }
    await this.wrap(
      discord('PUT', `/channels/${safeChannelId}/permissions/${target}`, { type: 0, allow: toBits(input.allow), deny: toBits(input.deny) }, { reason: 'Via Soocify' }),
    );
    return { ok: true };
  }

  async createRole(organizationId: string, accountId: string, input: RoleInput) {
    const account = await this.managed(organizationId, accountId);
    if (!input.name?.trim()) throw new BadRequestException('Give the role a name.');
    const role = await this.wrap(
      discord(
        'POST',
        `/guilds/${account.accountId}/roles`,
        {
          name: input.name.trim().slice(0, 100),
          ...(input.colour ? { color: colourInt(input.colour) } : {}),
          hoist: Boolean(input.showSeparately),
          mentionable: Boolean(input.mentionable),
          permissions: toBits(input.permissions),
        },
        { reason: 'Created via Soocify' },
      ),
    );
    return { id: role.id, name: role.name };
  }

  async updateRole(organizationId: string, accountId: string, roleId: string, input: RoleInput) {
    const account = await this.managed(organizationId, accountId);
    const safeRoleId = assertDiscordSnowflake(roleId, 'role ID');
    const body: Record<string, any> = {};
    if (input.name) body.name = input.name.trim().slice(0, 100);
    if (input.colour !== undefined) body.color = colourInt(input.colour) ?? 0;
    if (input.showSeparately !== undefined) body.hoist = input.showSeparately;
    if (input.mentionable !== undefined) body.mentionable = input.mentionable;
    if (input.permissions) body.permissions = toBits(input.permissions);
    if (!Object.keys(body).length) throw new BadRequestException('Nothing to change.');
    const role = await this.wrap(discord('PATCH', `/guilds/${account.accountId}/roles/${safeRoleId}`, body, { reason: 'Updated via Soocify' }));
    return { id: role.id, name: role.name };
  }

  async deleteRole(organizationId: string, accountId: string, roleId: string) {
    const account = await this.managed(organizationId, accountId);
    const safeRoleId = assertDiscordSnowflake(roleId, 'role ID');
    await this.wrap(discord('DELETE', `/guilds/${account.accountId}/roles/${safeRoleId}`, undefined, { reason: 'Deleted via Soocify' }));
    return { ok: true };
  }

  /**
   * A #rules channel everyone can read and nobody but staff can post in, with the
   * rules as one pinned message. Run again to replace the rules.
   */
  async postRules(organizationId: string, accountId: string, input: { rules: string[]; title?: string; channelId?: string }) {
    const account = await this.managed(organizationId, accountId);
    const rules = (input.rules || []).map((r) => String(r).trim()).filter(Boolean);
    if (!rules.length) throw new BadRequestException('Give at least one rule.');
    let channelId: string | undefined = input.channelId;
    if (!channelId) {
      const all: any[] = await this.wrap(discord('GET', `/guilds/${account.accountId}/channels`));
      channelId = all.find((c) => c.type === 0 && /^(📜-?)?rules$/i.test(c.name))?.id;
    }
    if (!channelId) {
      channelId = (await this.createChannel(organizationId, accountId, { name: 'rules', type: 'text', readOnly: true, position: 0, topic: 'Read these before posting.' })).id;
    } else {
      await this.assertChannel(account, channelId);
    }
    const target: string = channelId!;
    const body = [`**${(input.title || 'Server rules').slice(0, 200)}**`, '', ...rules.map((r, i) => `**${i + 1}.** ${r}`)].join('\n');
    if (body.length > 2000) throw new BadRequestException('The rules are longer than one Discord message (2000 characters). Shorten them.');

    // Replace the rules message we pinned last time, if it is still there.
    const pins: any[] = await this.wrap(discord('GET', `/channels/${target}/pins`)).catch(() => []);
    const previous = pins.find((m) => m.author?.id === this.botUserId());
    let messageId: string;
    if (previous) {
      await this.wrap(discord('PATCH', `/channels/${target}/messages/${previous.id}`, { content: body }));
      messageId = previous.id;
    } else {
      const message = await this.wrap(discord('POST', `/channels/${target}/messages`, { content: body, allowed_mentions: { parse: [] } }));
      messageId = message.id;
      await discord('PUT', `/channels/${target}/pins/${messageId}`).catch(() => undefined);
    }
    // Community servers have an official rules channel; point it here when we can.
    await discord('PATCH', `/guilds/${account.accountId}`, { rules_channel_id: target }).catch(() => undefined);
    return { channelId: target, messageId, url: messageUrl(account.accountId, target, messageId), replaced: Boolean(previous) };
  }

  async autoModRules(organizationId: string, accountId: string) {
    const account = await this.account(organizationId, accountId);
    const list: any[] = await this.wrap(discord('GET', `/guilds/${account.accountId}/auto-moderation/rules`));
    return list.map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      trigger: ['', 'keyword', '', 'spam', 'keyword_preset', 'mention_spam', 'member_profile'][r.trigger_type] || r.trigger_type,
      keywords: r.trigger_metadata?.keyword_filter,
      mentionLimit: r.trigger_metadata?.mention_total_limit,
      actions: (r.actions || []).map((a: any) => ['', 'block', 'alert', 'timeout', 'block_interactions'][a.type] || a.type),
    }));
  }

  /** Discord's own AutoMod: it acts on every message instantly, even while Soocify is offline. */
  async createAutoModRule(
    organizationId: string,
    accountId: string,
    input: { preset: AutoModPreset; name?: string; keywords?: string[]; allow?: string[]; mentionLimit?: number; alertChannelId?: string; timeoutMinutes?: number },
  ) {
    const account = await this.managed(organizationId, accountId);
    let trigger_type: number;
    let trigger_metadata: Record<string, any> = {};
    let name = input.name;
    switch (input.preset) {
      case 'block_words':
        if (!input.keywords?.length) throw new BadRequestException('Give the words or phrases to block (use *word* to match inside words).');
        trigger_type = 1;
        trigger_metadata = { keyword_filter: input.keywords.slice(0, 1000).map((k) => k.slice(0, 60)), allow_list: (input.allow || []).slice(0, 100) };
        name ||= 'Blocked words';
        break;
      case 'block_links':
        trigger_type = 1;
        trigger_metadata = { regex_patterns: ['https?://\\S+', 'discord\\.gg/\\S+'], allow_list: (input.allow || []).slice(0, 100) };
        name ||= 'No links';
        break;
      case 'block_spam':
        trigger_type = 3;
        name ||= 'Spam';
        break;
      case 'block_profanity':
        trigger_type = 4;
        trigger_metadata = { presets: [1, 2, 3], allow_list: (input.allow || []).slice(0, 1000) };
        name ||= 'Profanity, sexual content and slurs';
        break;
      case 'block_mention_spam':
        trigger_type = 5;
        trigger_metadata = { mention_total_limit: Math.min(50, Math.max(1, Number(input.mentionLimit) || 5)), mention_raid_protection_enabled: true };
        name ||= 'Mention spam';
        break;
      default:
        throw new BadRequestException('preset must be block_words, block_links, block_spam, block_profanity or block_mention_spam.');
    }
    const actions: any[] = [{ type: 1, metadata: { custom_message: 'Blocked by this server\'s rules.' } }];
    if (input.alertChannelId) {
      await this.assertChannel(account, input.alertChannelId);
      actions.push({ type: 2, metadata: { channel_id: input.alertChannelId } });
    }
    if (input.timeoutMinutes && [1, 5].includes(trigger_type)) {
      actions.push({ type: 3, metadata: { duration_seconds: Math.min(2419200, Math.max(60, input.timeoutMinutes * 60)) } });
    }
    const rule = await this.wrap(
      discord(
        'POST',
        `/guilds/${account.accountId}/auto-moderation/rules`,
        { name: (name || 'Soocify rule').slice(0, 100), event_type: 1, trigger_type, trigger_metadata, actions, enabled: true },
        { reason: 'Created via Soocify' },
      ),
    );
    return { id: rule.id, name: rule.name };
  }

  async deleteAutoModRule(organizationId: string, accountId: string, ruleId: string) {
    const account = await this.managed(organizationId, accountId);
    const safeRuleId = assertDiscordSnowflake(ruleId, 'AutoMod rule ID');
    await this.wrap(discord('DELETE', `/guilds/${account.accountId}/auto-moderation/rules/${safeRuleId}`, undefined, { reason: 'Via Soocify' }));
    return { ok: true };
  }

  /** Name, description, verification level, welcome (system) channel and AFK settings. */
  async updateServer(
    organizationId: string,
    accountId: string,
    input: { name?: string; description?: string; verificationLevel?: 'none' | 'low' | 'medium' | 'high' | 'highest'; welcomeChannelId?: string | null; iconUrl?: string },
  ) {
    const account = await this.managed(organizationId, accountId);
    const body: Record<string, any> = {};
    if (input.name) body.name = input.name.trim().slice(0, 100);
    if (input.description !== undefined) body.description = input.description.slice(0, 120);
    if (input.verificationLevel) {
      const level = ['none', 'low', 'medium', 'high', 'highest'].indexOf(input.verificationLevel);
      if (level < 0) throw new BadRequestException('verificationLevel must be none, low, medium, high or highest.');
      body.verification_level = level;
    }
    if (input.welcomeChannelId !== undefined) body.system_channel_id = input.welcomeChannelId;
    if (input.iconUrl) {
      const res = await axios.get(input.iconUrl, {
        ...publicFetchOptions(input.iconUrl),
        responseType: 'arraybuffer',
        timeout: 30_000,
        maxContentLength: 8 * 1024 * 1024,
      });
      const type = String(res.headers['content-type'] || 'image/png').split(';')[0];
      if (!/^image\/(png|jpe?g|gif|webp)$/.test(type)) throw new BadRequestException('The icon must be a PNG, JPG, GIF or WEBP image.');
      body.icon = `data:${type};base64,${Buffer.from(res.data).toString('base64')}`;
    }
    if (!Object.keys(body).length) throw new BadRequestException('Nothing to change.');
    const guild = await this.wrap(discord('PATCH', `/guilds/${account.accountId}`, body, { reason: 'Updated via Soocify' }));
    if (guild.name && guild.name !== account.accountName) {
      account.accountName = guild.name;
      await this.accounts.save(account);
    }
    return { name: guild.name, description: guild.description, verificationLevel: ['none', 'low', 'medium', 'high', 'highest'][guild.verification_level] };
  }

  /** A link people can use to join, default 7 days; maxAgeHours 0 never expires. */
  async createInvite(organizationId: string, accountId: string, input: { channelId?: string; maxAgeHours?: number; maxUses?: number }) {
    const account = await this.account(organizationId, accountId);
    const channelId = input.channelId || account.metadata?.channelId;
    if (!channelId) throw new BadRequestException('Choose a channel for the invite.');
    await this.assertChannel(account, channelId);
    const hours = input.maxAgeHours === undefined ? 168 : Math.max(0, Math.min(168, input.maxAgeHours));
    const invite = await this.wrap(
      discord('POST', `/channels/${channelId}/invites`, { max_age: hours * 3600, max_uses: Math.max(0, input.maxUses || 0), unique: true }),
    );
    return { url: `https://discord.gg/${invite.code}`, expiresInHours: hours || 'never', maxUses: invite.max_uses || 'unlimited' };
  }
}
