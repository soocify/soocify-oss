'use client';

import React from 'react';
import { Add, Check, DeleteOutline, Public } from '@/components/icons';
import { PlatformIcon, getPlatformColor } from '@/config/platforms';
import { Button, IconButton, Input, Select } from '@/components/ui';

export type SignatureSocialPlatform =
  | 'website'
  | 'instagram'
  | 'facebook'
  | 'linkedin'
  | 'twitter'
  | 'whatsapp'
  | 'youtube'
  | 'tiktok'
  | 'threads'
  | 'pinterest'
  | 'bluesky'
  | 'mastodon'
  | 'google_business'
  | 'discord';

export interface SignatureLink {
  platform: SignatureSocialPlatform;
  url: string;
  label?: string;
}

export interface ConnectedSocialAccountOption {
  id: string;
  platform: string;
  accountName: string;
  accountId?: string;
  isActive?: boolean;
  metadata?: {
    username?: string;
    profileWebLink?: string;
    profileDeepLink?: string;
    profileUrl?: string;
    phoneNumber?: string;
    displayPhoneNumber?: string;
    [key: string]: unknown;
  };
}

export interface SignaturePlatformOption {
  id: SignatureSocialPlatform;
  label: string;
  color: string;
  placeholder: string;
}

export const MAX_SIGNATURE_LINKS = 10;

export const SIGNATURE_SOCIAL_PLATFORMS: SignaturePlatformOption[] = [
  { id: 'website', label: 'Website', color: '#64748B', placeholder: 'https://yourbusiness.com' },
  { id: 'instagram', label: 'Instagram', color: getPlatformColor('instagram'), placeholder: 'https://instagram.com/yourhandle' },
  { id: 'facebook', label: 'Facebook', color: getPlatformColor('facebook'), placeholder: 'https://facebook.com/yourpage' },
  { id: 'linkedin', label: 'LinkedIn', color: getPlatformColor('linkedin'), placeholder: 'https://linkedin.com/company/yourcompany' },
  { id: 'twitter', label: 'X (Twitter)', color: getPlatformColor('twitter'), placeholder: 'https://x.com/yourhandle' },
  { id: 'whatsapp', label: 'WhatsApp', color: getPlatformColor('whatsapp'), placeholder: 'https://wa.me/9779800000000' },
  { id: 'youtube', label: 'YouTube', color: getPlatformColor('youtube'), placeholder: 'https://youtube.com/@yourchannel' },
  { id: 'tiktok', label: 'TikTok', color: '#111827', placeholder: 'https://tiktok.com/@yourhandle' },
  { id: 'threads', label: 'Threads', color: '#111827', placeholder: 'https://threads.net/@yourhandle' },
  { id: 'pinterest', label: 'Pinterest', color: getPlatformColor('pinterest'), placeholder: 'https://pinterest.com/yourhandle' },
  { id: 'bluesky', label: 'Bluesky', color: getPlatformColor('bluesky'), placeholder: 'https://bsky.app/profile/yourhandle.bsky.social' },
  { id: 'mastodon', label: 'Mastodon', color: getPlatformColor('mastodon'), placeholder: 'https://mastodon.social/@yourhandle' },
  { id: 'google_business', label: 'Google Business', color: getPlatformColor('google_business'), placeholder: 'https://g.page/r/yourbusiness' },
  { id: 'discord', label: 'Discord', color: getPlatformColor('discord'), placeholder: 'https://discord.gg/yourinvite' },
];

const PLATFORM_BY_ID = new Map(SIGNATURE_SOCIAL_PLATFORMS.map((p) => [p.id, p]));

export function getSignaturePlatform(id: string): SignaturePlatformOption {
  return PLATFORM_BY_ID.get(id as SignatureSocialPlatform) ?? SIGNATURE_SOCIAL_PLATFORMS[0];
}

export function isSupportedSignaturePlatform(platform: string): platform is SignatureSocialPlatform {
  return PLATFORM_BY_ID.has(platform as SignatureSocialPlatform);
}

/** Ensures a user-typed link has an explicit safe http(s) URL before saving or opening. */
export function normalizeSignatureUrl(raw: string, platform?: SignatureSocialPlatform): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (platform === 'whatsapp' && /^\+?[\d\s()-]{7,20}$/.test(trimmed)) {
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length >= 7) return `https://wa.me/${digits}`;
  }
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    // Block unsafe schemes like javascript:, data:, mailto:, etc.
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) return '';
    candidate = `https://${candidate.replace(/^\/+/, '')}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname || !parsed.hostname.includes('.') || /\s/.test(candidate)) return '';
    return candidate;
  } catch {
    return '';
  }
}

export function isValidSignatureUrl(raw: string, platform?: SignatureSocialPlatform): boolean {
  return Boolean(normalizeSignatureUrl(raw, platform));
}

export function sanitizeSignatureLinks(links: SignatureLink[]): SignatureLink[] {
  const out: SignatureLink[] = [];
  for (const link of links) {
    if (!isSupportedSignaturePlatform(link.platform)) continue;
    const url = normalizeSignatureUrl(link.url, link.platform);
    if (!url) continue;
    out.push({
      platform: link.platform,
      url,
      ...(link.label?.trim() ? { label: link.label.trim() } : {}),
    });
    if (out.length >= MAX_SIGNATURE_LINKS) break;
  }
  return out;
}

/** Best-effort public profile URL from a connected Soocify social account. */
export function deriveAccountProfileUrl(account: ConnectedSocialAccountOption): string {
  const meta = account.metadata || {};
  const direct = meta.profileWebLink || meta.profileUrl;
  if (typeof direct === 'string' && direct.trim()) {
    return normalizeSignatureUrl(direct);
  }

  const rawHandle = typeof meta.username === 'string' && meta.username.trim()
    ? meta.username.trim().replace(/^@/, '')
    : '';

  switch (account.platform) {
    case 'instagram':
      return rawHandle ? `https://instagram.com/${rawHandle}` : '';
    case 'twitter':
      return rawHandle ? `https://x.com/${rawHandle}` : '';
    case 'tiktok':
      return rawHandle ? `https://tiktok.com/@${rawHandle}` : '';
    case 'threads':
      return rawHandle ? `https://threads.net/@${rawHandle}` : '';
    case 'youtube':
      return rawHandle
        ? `https://youtube.com/${rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`}`
        : '';
    case 'pinterest':
      return rawHandle ? `https://pinterest.com/${rawHandle}` : '';
    case 'bluesky':
      return rawHandle ? `https://bsky.app/profile/${rawHandle}` : '';
    case 'facebook':
      return rawHandle ? `https://facebook.com/${rawHandle}` : '';
    case 'linkedin':
      return rawHandle ? `https://linkedin.com/in/${rawHandle}` : '';
    case 'whatsapp': {
      const phone =
        (typeof meta.displayPhoneNumber === 'string' && meta.displayPhoneNumber) ||
        (typeof meta.phoneNumber === 'string' && meta.phoneNumber) ||
        account.accountName;
      const digits = phone.replace(/\D/g, '');
      return digits.length >= 7 ? `https://wa.me/${digits}` : '';
    }
    default:
      return '';
  }
}

export function SignatureSocialIcon({
  platform,
  size = 15,
  className,
  style,
}: {
  platform: SignatureSocialPlatform;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  if (platform === 'website') {
    return <Public size={size} className={className} style={style} />;
  }
  return <PlatformIcon platform={platform} size={size} className={className} style={style} />;
}

/**
 * Brand-tinted clickable icon badge used in previews and mailbox cards.
 */
export function SignatureIconBadges({
  links,
  size = 'md',
}: {
  links: SignatureLink[];
  size?: 'sm' | 'md';
}) {
  const valid = sanitizeSignatureLinks(links);
  if (valid.length === 0) return null;

  const boxClass = size === 'sm' ? 'h-6 w-6 rounded-md' : 'h-8 w-8 rounded-full';
  const iconSize = size === 'sm' ? 13 : 15;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {valid.map((link, index) => {
        const meta = getSignaturePlatform(link.platform);
        const title = link.label || meta.label;
        return (
          <a
            key={`${link.platform}-${link.url}-${index}`}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`${title}: ${link.url}`}
            aria-label={title}
            className={`inline-flex ${boxClass} items-center justify-center border border-border/60 transition-transform hover:scale-105`}
            style={{ backgroundColor: meta.color, color: '#FFFFFF' }}
          >
            <SignatureSocialIcon platform={link.platform} size={iconSize} style={{ color: '#FFFFFF' }} />
          </a>
        );
      })}
    </div>
  );
}

/**
 * Live preview of how the mailbox signature and social icons will appear at the
 * bottom of outgoing emails.
 */
export function SignaturePreview({
  signature,
  links,
  compact = false,
}: {
  signature: string;
  links: SignatureLink[];
  compact?: boolean;
}) {
  const text = signature.trim();
  const validLinks = sanitizeSignatureLinks(links);
  if (!text && validLinks.length === 0) return null;

  return (
    <div className="rounded-lg border border-border bg-surface-muted/40 px-3 py-2.5">
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle">
        Signature preview
      </div>
      {text && (
        <div
          className={`whitespace-pre-line text-text ${compact ? 'text-[12px] leading-snug' : 'text-[13px] leading-relaxed'}`}
        >
          {text}
        </div>
      )}
      {validLinks.length > 0 && (
        <div className={text ? 'mt-2.5' : ''}>
          <SignatureIconBadges links={validLinks} size={compact ? 'sm' : 'md'} />
        </div>
      )}
    </div>
  );
}

/**
 * Lets users attach social account links and icons to an email mailbox signature,
 * either by picking from their already-connected Soocify accounts or adding custom links.
 */
export function SignatureLinksEditor({
  links,
  onChange,
  connectedAccounts = [],
}: {
  links: SignatureLink[];
  onChange: (next: SignatureLink[]) => void;
  connectedAccounts?: ConnectedSocialAccountOption[];
}) {
  const usableAccounts = connectedAccounts.filter(
    (account) => account.isActive !== false && isSupportedSignaturePlatform(account.platform),
  );

  const atMax = links.length >= MAX_SIGNATURE_LINKS;

  const isAccountSelected = (account: ConnectedSocialAccountOption) => {
    const derived = deriveAccountProfileUrl(account);
    return links.some(
      (link) =>
        link.platform === account.platform &&
        ((derived && normalizeSignatureUrl(link.url) === derived) ||
          (link.label && link.label === account.accountName)),
    );
  };

  const toggleConnectedAccount = (account: ConnectedSocialAccountOption) => {
    if (!isSupportedSignaturePlatform(account.platform)) return;
    const derived = deriveAccountProfileUrl(account);
    const existingIndex = links.findIndex(
      (link) =>
        link.platform === account.platform &&
        ((derived && normalizeSignatureUrl(link.url) === derived) ||
          (link.label && link.label === account.accountName)),
    );

    if (existingIndex !== -1) {
      onChange(links.filter((_, i) => i !== existingIndex));
      return;
    }
    if (atMax) return;
    onChange([
      ...links,
      {
        platform: account.platform,
        url: derived,
        label: account.accountName,
      },
    ]);
  };

  const addEmpty = (platform?: SignatureSocialPlatform) => {
    if (atMax) return;
    const used = new Set(links.map((l) => l.platform));
    const nextPlatform =
      platform ??
      SIGNATURE_SOCIAL_PLATFORMS.find((p) => !used.has(p.id))?.id ??
      'website';
    onChange([...links, { platform: nextPlatform, url: '' }]);
  };

  const updateRow = (index: number, patch: Partial<SignatureLink>) => {
    onChange(links.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const removeRow = (index: number) => {
    onChange(links.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[13px] font-medium text-text">Social accounts &amp; icons</div>
          <p className="text-[12px] text-muted">
            Add clickable social icons under your signature. Pick connected accounts or enter any profile URL.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => addEmpty()} disabled={atMax}>
          <Add fontSize="small" />
          Add link
        </Button>
      </div>

      {usableAccounts.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-subtle">
            Your connected Soocify accounts
          </div>
          <div className="flex flex-wrap gap-1.5">
            {usableAccounts.map((account) => {
              const platform = account.platform as SignatureSocialPlatform;
              const meta = getSignaturePlatform(platform);
              const active = isAccountSelected(account);
              return (
                <button
                  key={account.id}
                  type="button"
                  disabled={!active && atMax}
                  onClick={() => toggleConnectedAccount(account)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    active
                      ? 'border-brand bg-brand/10 text-text'
                      : 'border-border bg-surface text-muted hover:border-border-strong hover:text-text'
                  }`}
                >
                  <span
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full"
                    style={{ backgroundColor: meta.color, color: '#FFFFFF' }}
                  >
                    <SignatureSocialIcon platform={platform} size={10} style={{ color: '#FFFFFF' }} />
                  </span>
                  <span className="max-w-[140px] truncate">{account.accountName}</span>
                  {active && <Check size={12} className="text-brand" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {links.length === 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[12px] text-subtle">Quick add:</span>
          {(['instagram', 'facebook', 'linkedin', 'whatsapp', 'twitter', 'youtube', 'website'] as SignatureSocialPlatform[]).map(
            (id) => {
              const meta = getSignaturePlatform(id);
              return (
                <button
                  key={id}
                  type="button"
                  title={`Add ${meta.label}`}
                  onClick={() => addEmpty(id)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-[12px] text-muted transition-colors hover:border-border-strong hover:text-text"
                >
                  <SignatureSocialIcon platform={id} size={13} style={{ color: meta.color }} />
                  <span>{meta.label}</span>
                </button>
              );
            },
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {links.map((link, index) => {
            const meta = getSignaturePlatform(link.platform);
            const normalized = normalizeSignatureUrl(link.url, link.platform);
            const hasInvalidUrl = Boolean(link.url.trim()) && !normalized;

            return (
              <div
                key={index}
                className="grid grid-cols-[auto_136px_1fr_auto] items-start gap-2"
              >
                <span
                  className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                  style={{ backgroundColor: meta.color, color: '#FFFFFF' }}
                  title={meta.label}
                >
                  <SignatureSocialIcon platform={link.platform} size={15} style={{ color: '#FFFFFF' }} />
                </span>

                <Select
                  aria-label="Social platform"
                  value={link.platform}
                  onChange={(e) =>
                    updateRow(index, {
                      platform: e.target.value as SignatureSocialPlatform,
                    })
                  }
                >
                  {SIGNATURE_SOCIAL_PLATFORMS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </Select>

                <Input
                  aria-label={`${meta.label} URL`}
                  type="url"
                  value={link.url}
                  error={hasInvalidUrl ? `Enter a valid URL (e.g. ${meta.placeholder})` : null}
                  onChange={(e) => updateRow(index, { url: e.target.value })}
                  onBlur={() => {
                    const clean = normalizeSignatureUrl(link.url, link.platform);
                    if (clean && clean !== link.url) updateRow(index, { url: clean });
                  }}
                  placeholder={meta.placeholder}
                />

                <IconButton
                  label={`Remove ${meta.label}`}
                  className="mt-1"
                  onClick={() => removeRow(index)}
                >
                  <DeleteOutline fontSize="small" />
                </IconButton>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
