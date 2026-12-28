'use client';

import React from 'react';
import {
  BlueskyIcon,
  FacebookIcon,
  GoogleBusinessIcon,
  InstagramIcon,
  LinkedInIcon,
  MastodonIcon,
  PinterestIcon,
  ThreadsIcon,
  TikTokIcon,
  TwitterIcon,
  WhatsAppIcon,
  DiscordIcon,
  YouTubeIcon,
  type PlatformIconProps,
} from '@/components/icons/PlatformIcons';
import { PlatformType } from '@/types/post';
import { Email as EmailIcon } from '@/components/icons';

/**
 * How an account for this channel is connected.
 *
 * - `oauth`       the user is redirected to the provider and comes back with a code
 * - `credentials` the user supplies their own credentials (e.g. WhatsApp Business)
 */
export type ConnectMethod = 'oauth' | 'credentials';

export interface PlatformDefinition {
  id: PlatformType;
  /** Label shown to users. */
  name: string;
  /** Brand colour, used for icons, chips and channel accents. */
  color: string;
  /** Text-only fallback for dense lists and notification payloads. */
  emoji: string;
  description: string;
  connectMethod: ConnectMethod;
  /** OAuth scopes requested, shown in the connect dialog so the ask is not a surprise. */
  scopes: string[];
  /** Per-post text budget, mirroring each adapter's getPostingLimits(). */
  maxTextLength: number;
  /** How many images or videos a single post may carry. */
  maxMediaCount: number;
  /** True when the platform rejects a post that carries no image or video. */
  requiresMedia: boolean;
  /**
   * Longest video a single post may carry, in seconds. null where the platform
   * has no practical limit for our purposes. Checked before publishing, because
   * an over-length upload fails at the API after the whole file has gone up.
   */
  maxVideoSeconds: number | null;
}

/**
 * The channel catalogue — the single source of truth the whole app reads.
 *
 * Kept deliberately in step with the backend's PlatformAdapterFactory: every entry here
 * has an adapter that can connect, publish, sync posts and report analytics.
 */
export const PLATFORMS: PlatformDefinition[] = [
  {
    id: PlatformType.FACEBOOK,
    name: 'Facebook',
    color: '#1877F2',
    emoji: '📘',
    description: 'Connect your Facebook Pages (personal profiles are not postable via the API)',
    connectMethod: 'oauth',
    scopes: ['pages_manage_posts', 'pages_read_engagement'],
    maxTextLength: 63206,
    maxMediaCount: 10,
    // Up to 4 hours on a Page
    maxVideoSeconds: 14400,
    requiresMedia: false,
  },
  {
    id: PlatformType.INSTAGRAM,
    name: 'Instagram',
    color: '#E4405F',
    emoji: '📷',
    description: 'Connect your Instagram Business or Creator accounts',
    connectMethod: 'oauth',
    scopes: [
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_messages',
      'instagram_business_manage_comments',
    ],
    maxTextLength: 2200,
    maxMediaCount: 10,
    // Reels cap at 15 minutes
    maxVideoSeconds: 900,
    requiresMedia: true,
  },
  {
    id: PlatformType.TWITTER,
    name: 'Twitter/X',
    color: '#1DA1F2',
    emoji: '🐦',
    description: 'Connect your X (Twitter) accounts',
    connectMethod: 'oauth',
    scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    maxTextLength: 280,
    maxMediaCount: 4,
    // 2 minutes 20 on a standard account
    maxVideoSeconds: 140,
    requiresMedia: false,
  },
  {
    id: PlatformType.LINKEDIN,
    name: 'LinkedIn',
    color: '#0077B5',
    emoji: '💼',
    description: 'Connect your LinkedIn profiles and Pages',
    connectMethod: 'oauth',
    scopes: ['openid', 'profile', 'w_member_social'],
    maxTextLength: 3000,
    maxMediaCount: 9,
    // 10 minutes
    maxVideoSeconds: 600,
    requiresMedia: false,
  },
  {
    id: PlatformType.TIKTOK,
    name: 'TikTok',
    color: '#000000',
    emoji: '🎵',
    description: 'Connect your TikTok Business accounts',
    connectMethod: 'oauth',
    scopes: ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.list', 'video.upload', 'video.publish'],
    maxTextLength: 2200,
    maxMediaCount: 35,
    // 10 minutes for most accounts
    maxVideoSeconds: 600,
    requiresMedia: true,
  },
  {
    id: PlatformType.YOUTUBE,
    name: 'YouTube',
    color: '#FF0000',
    emoji: '▶️',
    description: 'Connect your YouTube channels for videos and Shorts',
    connectMethod: 'oauth',
    scopes: ['youtube.upload', 'youtube.readonly'],
    maxTextLength: 5000,
    maxMediaCount: 1,
    // 12 hours once the account is verified
    maxVideoSeconds: 43200,
    requiresMedia: true,
  },
  {
    id: PlatformType.THREADS,
    name: 'Threads',
    color: '#000000',
    emoji: '🧵',
    description: 'Connect your Threads profile',
    connectMethod: 'oauth',
    scopes: ['threads_basic', 'threads_content_publish', 'threads_manage_insights'],
    maxTextLength: 500,
    maxMediaCount: 20,
    // 5 minutes
    maxVideoSeconds: 300,
    requiresMedia: false,
  },
  {
    id: PlatformType.PINTEREST,
    name: 'Pinterest',
    color: '#E60023',
    emoji: '📌',
    description: 'Connect your Pinterest boards and publish Pins',
    connectMethod: 'oauth',
    scopes: ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'],
    maxTextLength: 800,
    maxMediaCount: 1,
    // 15 minutes
    maxVideoSeconds: 900,
    requiresMedia: true,
  },
  {
    id: PlatformType.BLUESKY,
    name: 'Bluesky',
    color: '#0085FF',
    emoji: '🦋',
    description: 'Connect your Bluesky account to publish posts and track engagement',
    connectMethod: 'oauth',
    scopes: ['atproto', 'transition:generic'],
    maxTextLength: 300,
    maxMediaCount: 4,
    // Up to 10 minutes (300 MB) on Bluesky
    maxVideoSeconds: 600,
    requiresMedia: false,
  },
  {
    id: PlatformType.MASTODON,
    name: 'Mastodon',
    color: '#6364FF',
    emoji: '🐘',
    description: 'Connect an account on any Mastodon instance',
    connectMethod: 'oauth',
    scopes: ['read', 'write'],
    maxTextLength: 500,
    maxMediaCount: 4,
    // Instance-dependent; 5 minutes is typical
    maxVideoSeconds: 300,
    requiresMedia: false,
  },
  {
    id: PlatformType.WHATSAPP,
    name: 'WhatsApp Business',
    color: '#25D366',
    emoji: '💬',
    description: 'Answer customer messages from the shared inbox',
    connectMethod: 'credentials',
    scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'],
    maxTextLength: 4096,
    maxMediaCount: 1,
    // WhatsApp accepts video up to 16 MB; length is bounded by size, not seconds.
    maxVideoSeconds: 90,
    requiresMedia: false,
  },
  {
    id: PlatformType.DISCORD,
    name: 'Discord',
    color: '#5865F2',
    emoji: '🎮',
    description: 'Post announcements to your server and manage it from Soocify',
    connectMethod: 'oauth',
    scopes: ['bot', 'applications.commands'],
    maxTextLength: 2000,
    maxMediaCount: 10,
    maxVideoSeconds: null,
    requiresMedia: false,
  },
  {
    id: PlatformType.GOOGLE_BUSINESS,
    name: 'Google Business Profile',
    color: '#4285F4',
    emoji: '🏪',
    description: 'Post updates and offers to your business locations',
    connectMethod: 'oauth',
    scopes: ['business.manage'],
    maxTextLength: 1500,
    maxMediaCount: 10,
    // 30 seconds
    maxVideoSeconds: 30,
    requiresMedia: false,
  },
];

const ICONS: Record<PlatformType, React.ComponentType<PlatformIconProps>> = {
  [PlatformType.FACEBOOK]: FacebookIcon,
  [PlatformType.INSTAGRAM]: InstagramIcon,
  [PlatformType.TWITTER]: TwitterIcon,
  [PlatformType.LINKEDIN]: LinkedInIcon,
  [PlatformType.TIKTOK]: TikTokIcon,
  [PlatformType.YOUTUBE]: YouTubeIcon,
  [PlatformType.THREADS]: ThreadsIcon,
  [PlatformType.PINTEREST]: PinterestIcon,
  [PlatformType.BLUESKY]: BlueskyIcon,
  [PlatformType.MASTODON]: MastodonIcon,
  [PlatformType.GOOGLE_BUSINESS]: GoogleBusinessIcon,
  [PlatformType.WHATSAPP]: WhatsAppIcon,
  [PlatformType.DISCORD]: DiscordIcon,
};

const BY_ID = new Map(PLATFORMS.map(platform => [platform.id as string, platform]));

/**
 * Inbox-only channels: they show up in the inbox and on leads but are not social
 * platforms (no posting, not in the composer or the connect page). Email is
 * connected under Inbox → Email.
 */
const INBOX_ONLY: Record<string, { name: string; color: string; emoji: string; icon: React.ComponentType<PlatformIconProps> }> = {
  email: { name: 'Email', color: '#0EA5E9', emoji: '✉️', icon: EmailPlatformIcon },
};

function EmailPlatformIcon({ sx, style, className }: PlatformIconProps) {
  const s = (sx || {}) as Record<string, any>;
  return <EmailIcon className={className} style={style} sx={{ fontSize: s.fontSize ?? 20, color: s.color ?? '#0EA5E9' }} />;
}

/** Channel metadata, or undefined for an id this build does not know about. */
export function getPlatform(id?: string | null): PlatformDefinition | undefined {
  return id ? BY_ID.get(id) : undefined;
}

/** Display name, falling back to the raw id so unknown channels still render. */
export function getPlatformName(id?: string | null): string {
  return getPlatform(id)?.name ?? (id ? INBOX_ONLY[id]?.name : undefined) ?? (id || 'Unknown');
}

export function getPlatformColor(id?: string | null): string {
  return getPlatform(id)?.color ?? (id ? INBOX_ONLY[id]?.color : undefined) ?? '#607D8B';
}

export function getPlatformEmoji(id?: string | null): string {
  return getPlatform(id)?.emoji ?? (id ? INBOX_ONLY[id]?.emoji : undefined) ?? '🔗';
}

/**
 * Icon component for a channel. Falls back to the Facebook-agnostic link glyph shape by
 * returning undefined, so callers can decide between an icon and an avatar letter.
 */
export function getPlatformIcon(
  id?: string | null,
): React.ComponentType<PlatformIconProps> | undefined {
  return id ? ICONS[id as PlatformType] ?? INBOX_ONLY[id]?.icon : undefined;
}

/** Rendered icon with the brand colour already applied. */
export function PlatformIcon({
  platform,
  ...props
}: { platform?: string | null } & PlatformIconProps) {
  const Icon = getPlatformIcon(platform);
  if (!Icon) {
    return null;
  }
  return <Icon {...props} />;
}
