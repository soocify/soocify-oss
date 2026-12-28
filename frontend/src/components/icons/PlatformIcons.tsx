'use client';

import React from 'react';
import type { IconType } from 'react-icons';
import {
  SiBluesky,
  SiFacebook,
  SiGoogle,
  SiInstagram,
  SiMastodon,
  SiPinterest,
  SiThreads,
  SiTiktok,
  SiWhatsapp,
  SiDiscord,
  SiX,
  SiYoutube,
} from 'react-icons/si';
import { FaLinkedin } from 'react-icons/fa6';

/**
 * Brand marks for the channels no general icon set ships.
 *
 * Plain SVG rather than a wrapper around a component library: an icon is a path and a
 * viewBox, and depending on a UI framework for that is what made these impossible to use
 * outside it.
 *
 * Each path is the official single-colour logo on a 24x24 grid, drawn with
 * `fill="currentColor"` so the surrounding `color` decides how it renders.
 */

export interface PlatformIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'width' | 'height'> {
  /** Pixel size, square. Defaults to the surrounding text size. */
  size?: number | string;
  /**
   * Accepted only so the call sites that still pass MUI's props keep working while the
   * interface is migrated. Size, colour and the margin shorthands are honoured, because
   * those are what the app actually passes. Remove once nothing sets it.
   *
   * @deprecated Use `size` and `className`.
   */
  sx?: {
    fontSize?: number | string;
    color?: string;
    mr?: number | string;
    ml?: number | string;
    mt?: number | string;
    mb?: number | string;
  };
  /** MUI's own size prop, same reason. @deprecated Use `size`. */
  fontSize?: 'inherit' | 'small' | 'medium' | 'large' | number;
}

const NAMED_SIZES: Record<string, number> = { small: 20, medium: 24, large: 35 };

/** Reconcile the three ways a size may arrive, newest winning. */
function resolve(props: PlatformIconProps) {
  const { size, sx, fontSize, style, ...rest } = props;

  const fromLegacy =
    sx?.fontSize ??
    (typeof fontSize === 'number' ? fontSize : fontSize ? NAMED_SIZES[fontSize] : undefined);

  // `width`/`height` on an SVG take a length, not a CSS keyword. `fontSize: 'inherit'`
  // — which is how MUI icons are told to take their size from a parent — would land
  // there as width="inherit", which is invalid: the browser ignores it and the icon
  // renders at the viewport-filling default. `1em` is the same instruction expressed
  // in something an SVG attribute accepts.
  const requested = size ?? fromLegacy ?? '1em';
  const dimension =
    typeof requested === 'string' && !/^[\d.]/.test(requested.trim()) ? '1em' : requested;

  // MUI's spacing shorthands are multiples of 8px; a string is taken as written.
  const spacing = (value: number | string | undefined) =>
    value === undefined ? undefined : typeof value === 'number' ? `${value * 8}px` : value;

  const legacyStyle: React.CSSProperties = {
    color: sx?.color,
    marginRight: spacing(sx?.mr),
    marginLeft: spacing(sx?.ml),
    marginTop: spacing(sx?.mt),
    marginBottom: spacing(sx?.mb),
  };

  // Drop the keys that were not set, so they do not override a className.
  for (const key of Object.keys(legacyStyle) as (keyof React.CSSProperties)[]) {
    if (legacyStyle[key] === undefined) delete legacyStyle[key];
  }

  return {
    rest,
    dimension,
    style: Object.keys(legacyStyle).length ? { ...legacyStyle, ...style } : style,
  };
}

/**
 * Wrap an icon from the icon pack so it accepts the same props as the hand-drawn ones.
 *
 * Without this, half the platform icons would take `size` and half `fontSize`, and every
 * call site would have to know which. The shim also absorbs the MUI props still passed
 * around the app, so the swap needed no changes at the call sites at all.
 */
function fromPack(Icon: IconType) {
  return function PackIcon(props: PlatformIconProps) {
    const { rest, dimension, style } = resolve(props);

    return (
      <Icon
        size={dimension}
        style={style}
        aria-hidden={props['aria-label'] ? undefined : true}
        {...(rest as Record<string, unknown>)}
      />
    );
  };
}

/**
 * The channels an icon pack already draws well.
 *
 * Taken from the pack rather than pasted in as paths: a brand that redesigns its mark —
 * as Twitter did — is then a dependency bump instead of somebody noticing months later
 * that the logo is wrong.
 */
export const FacebookIcon = fromPack(SiFacebook);
export const InstagramIcon = fromPack(SiInstagram);
/** X, still called Twitter throughout the data model. */
export const TwitterIcon = fromPack(SiX);
export const LinkedInIcon = fromPack(FaLinkedin);
export const YouTubeIcon = fromPack(SiYoutube);
export const PinterestIcon = fromPack(SiPinterest);
export const WhatsAppIcon = fromPack(SiWhatsapp);
export const DiscordIcon = fromPack(SiDiscord);

function Glyph({ path, viewBox, ...props }: PlatformIconProps & { path: string; viewBox: string }) {
  const { rest, dimension, style } = resolve(props);

  return (
    <svg
      viewBox={viewBox}
      width={dimension}
      height={dimension}
      fill="currentColor"
      // Decorative by default: the label beside an icon is what conveys meaning, and a
      // duplicate reading of it is noise. Pass aria-label to override.
      aria-hidden={props['aria-label'] ? undefined : true}
      focusable="false"
      style={style}
      {...rest}
    >
      <path d={path} />
    </svg>
  );
}

export function TikTokIcon(props: PlatformIconProps) {
  const { dimension, style, rest } = resolve(props);
  // TikTok's Design Guidelines require high-contrast official branding on dark and light
  // surfaces; render the official black badge with cyan (#25F4EE), red (#FE2C55), and white
  // mark so it never disappears against dark UI backgrounds.
  return (
    <svg
      width={dimension}
      height={dimension}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden={rest['aria-label'] ? undefined : true}
      style={{ display: 'inline-block', flexShrink: 0, ...style }}
      {...rest}
    >
      <rect width="24" height="24" rx="6" fill="#000000" />
      <path
        d="M15.85 6.32A3.75 3.75 0 0 1 14.92 4h-2.54v10.87a2.26 2.26 0 1 1-1.6-2.16v-2.6a4.84 4.84 0 1 0 4.14 4.78V9.2a6.25 6.25 0 0 0 3.66 1.18V7.85a3.77 3.77 0 0 1-2.73-1.53Z"
        transform="translate(-0.7 -0.5)"
        fill="#25F4EE"
      />
      <path
        d="M15.85 6.32A3.75 3.75 0 0 1 14.92 4h-2.54v10.87a2.26 2.26 0 1 1-1.6-2.16v-2.6a4.84 4.84 0 1 0 4.14 4.78V9.2a6.25 6.25 0 0 0 3.66 1.18V7.85a3.77 3.77 0 0 1-2.73-1.53Z"
        transform="translate(0.7 0.5)"
        fill="#FE2C55"
      />
      <path
        d="M15.85 6.32A3.75 3.75 0 0 1 14.92 4h-2.54v10.87a2.26 2.26 0 1 1-1.6-2.16v-2.6a4.84 4.84 0 1 0 4.14 4.78V9.2a6.25 6.25 0 0 0 3.66 1.18V7.85a3.77 3.77 0 0 1-2.73-1.53Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export function ThreadsIcon(props: PlatformIconProps) {
  return <Glyph {...props} viewBox="0 0 24 24" path="M17.1 11.14c-.11-.05-.22-.1-.33-.15-.2-3.6-2.17-5.67-5.47-5.69h-.05c-1.98 0-3.62.84-4.64 2.37l1.82 1.25c.76-1.14 1.95-1.39 2.82-1.39h.03c1.09.01 1.91.32 2.44.93.39.44.65 1.06.78 1.84a13.8 13.8 0 0 0-3.1-.15c-3.11.18-5.11 1.99-4.98 4.51.07 1.28.71 2.38 1.79 3.1.92.61 2.1.9 3.33.84 1.62-.09 2.89-.71 3.78-1.83.67-.85 1.1-1.96 1.28-3.35.76.46 1.32 1.06 1.63 1.78.53 1.23.56 3.24-1.08 4.88-1.44 1.44-3.17 2.06-5.78 2.08-2.9-.02-5.09-.95-6.52-2.76C3.55 17.71 2.86 15.35 2.83 12c.03-3.35.72-5.71 2.02-7.4C6.28 2.79 8.47 1.86 11.37 1.84c2.92.02 5.15.95 6.63 2.77.72.89 1.27 2.01 1.63 3.32l2.13-.57c-.44-1.61-1.13-3-2.07-4.15C17.8 1 14.95-.19 11.38-.21h-.01C7.8-.19 4.99 1 3.32 3.22 1.83 5.19 1.07 7.93 1.04 11.99v.02c.03 4.06.79 6.8 2.28 8.77 1.67 2.21 4.48 3.41 8.05 3.43h.01c3.17-.02 5.41-.85 7.25-2.7 2.41-2.41 2.34-5.43 1.55-7.29-.57-1.33-1.66-2.41-3.08-3.08zm-5.4 5.5c-1.36.08-2.77-.53-2.84-1.86-.05-.98.7-2.08 2.92-2.21.25-.01.5-.02.74-.02.81 0 1.56.08 2.25.23-.26 3.2-1.76 3.79-3.07 3.86z" />;
}

export function BlueskyIcon(props: PlatformIconProps) {
  return <Glyph {...props} viewBox="0 0 24 24" path="M5.77 3.61C8.32 5.52 11.05 9.4 12 11.48c.95-2.08 3.68-5.96 6.23-7.87 1.84-1.38 4.82-2.45 4.82.95 0 .68-.39 5.71-.62 6.53-.79 2.84-3.69 3.57-6.27 3.13 4.51.77 5.66 3.31 3.18 5.85-4.7 4.83-6.76-1.21-7.28-2.76-.1-.28-.14-.41-.15-.3-.01-.11-.05.02-.15.3-.52 1.55-2.58 7.59-7.28 2.76-2.48-2.54-1.33-5.08 3.18-5.85-2.58.44-5.48-.29-6.27-3.13C.72 10.27.33 5.24.33 4.56c0-3.4 2.98-2.33 4.82-.95z" />;
}

export function MastodonIcon(props: PlatformIconProps) {
  return <Glyph {...props} viewBox="0 0 24 24" path="M21.33 8.24c0-4.66-3.05-6.03-3.05-6.03C16.74 1.5 14.1 1.2 11.36 1.18h-.07c-2.74.02-5.37.32-6.91 1.03 0 0-3.05 1.37-3.05 6.03 0 1.07-.02 2.35.01 3.7.11 4.57.83 9.07 5.05 10.19 1.94.51 3.61.62 4.95.55 2.44-.14 3.81-.87 3.81-.87l-.08-1.77s-1.74.55-3.7.48c-1.94-.07-3.99-.21-4.3-2.6a4.86 4.86 0 0 1-.04-.67s1.9.47 4.32.58c1.47.07 2.86-.09 4.26-.26 2.7-.32 5.05-1.99 5.35-3.51.47-2.4.43-5.86.43-5.86zm-3.4 5.67h-2.11V8.75c0-1.09-.46-1.64-1.37-1.64-1.01 0-1.52.65-1.52 1.94v2.81h-2.1V9.05c0-1.29-.51-1.94-1.52-1.94-.91 0-1.37.55-1.37 1.64v5.16H5.83V8.6c0-1.09.28-1.95.83-2.59.58-.64 1.33-.97 2.27-.97 1.08 0 1.9.42 2.45 1.25l.53.88.53-.88c.55-.83 1.37-1.25 2.45-1.25.94 0 1.69.33 2.27.97.55.64.83 1.5.83 2.59v5.31z" />;
}

export function GoogleBusinessIcon(props: PlatformIconProps) {
  return <Glyph {...props} viewBox="0 0 24 24" path="M4 3h16l1.6 5.2A2.8 2.8 0 0 1 19 11.6a2.8 2.8 0 0 1-2.33-1.24A2.8 2.8 0 0 1 14.33 11.6 2.8 2.8 0 0 1 12 10.36 2.8 2.8 0 0 1 9.67 11.6a2.8 2.8 0 0 1-2.34-1.24A2.8 2.8 0 0 1 5 11.6a2.8 2.8 0 0 1-2.6-3.4L4 3zm.5 9.9c.16.02.33.03.5.03.86 0 1.67-.26 2.33-.71a4.1 4.1 0 0 0 4.67 0 4.1 4.1 0 0 0 4.67 0c.66.45 1.47.71 2.33.71.17 0 .34-.01.5-.03V20a1 1 0 0 1-1 1h-5v-5H10.5v5h-5a1 1 0 0 1-1-1v-7.1z" />;
}
