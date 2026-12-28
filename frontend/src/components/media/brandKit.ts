/**
 * A client's look, as the editor needs it.
 *
 * Mirrors the video fields on organization_branding. Read at render time rather
 * than copied onto a draft: change a client's colour and the next render is
 * correct, where baking it into the file at upload means re-cutting everything
 * when a logo changes.
 */

export interface BrandKit {
  videoLogoUrl: string | null;
  logoUrl: string | null;
  videoLogoPosition: LogoPosition;
  videoLogoOpacity: number;
  videoFont: string | null;
  videoTextColor: string | null;
  videoCaptionBackground: string | null;
  videoCta: string | null;
  videoOutroEnabled: boolean;
  videoOutroSeconds: number;
  primaryColor: string | null;
  accentColor: string | null;
  productName: string | null;
}

export type LogoPosition = 'none' | 'tl' | 'tr' | 'bl' | 'br';

export const LOGO_POSITIONS: { key: LogoPosition; label: string }[] = [
  { key: 'none', label: 'No logo' },
  { key: 'tl', label: 'Top left' },
  { key: 'tr', label: 'Top right' },
  { key: 'bl', label: 'Bottom left' },
  { key: 'br', label: 'Bottom right' },
];

/**
 * Where the bug sits, as an ffmpeg overlay expression.
 *
 * The inset is a fraction of the frame rather than a pixel count, so the bug
 * sits the same distance in on a 1080-wide export and a 720-wide one. Bottom
 * corners are lifted further: that is where TikTok's caption block and the
 * action rail live, and a logo tucked into the true corner disappears under
 * them.
 */
export function overlayPosition(position: LogoPosition): string {
  const inset = 'W*0.04';
  const insetY = 'H*0.04';
  const lifted = 'H*0.10';

  switch (position) {
    case 'tl':
      return `${inset}:${insetY}`;
    case 'tr':
      return `W-w-${inset}:${insetY}`;
    case 'bl':
      return `${inset}:H-h-${lifted}`;
    case 'br':
      return `W-w-${inset}:H-h-${lifted}`;
    default:
      return '0:0';
  }
}

/** The logo to use on video, falling back to the white-label one. */
export function brandLogo(kit: BrandKit | null): string | null {
  if (!kit) return null;
  return kit.videoLogoUrl || kit.logoUrl || null;
}

/** True when the kit has anything worth applying. */
export function hasBrandKit(kit: BrandKit | null): boolean {
  if (!kit) return false;
  return Boolean(
    brandLogo(kit) ||
      kit.videoFont ||
      kit.videoTextColor ||
      kit.videoCta ||
      kit.videoOutroEnabled,
  );
}
