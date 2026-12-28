import React from 'react';

/**
 * The handful of interface glyphs the app actually uses.
 *
 * Drawn on a 20x20 grid with `currentColor` and a 1.6 stroke, so they sit at the same
 * weight as the text beside them and inherit its colour. Sized in `em` by default, which
 * means a button does not have to pass a size to get an icon that matches its label.
 *
 * Deliberately small in number: every icon added here is one more thing somebody has to
 * recognise, and the ones below are the actions this product actually has.
 */

type IconProps = React.SVGProps<SVGSVGElement> & { size?: number | string };

function Glyph({ size = '1em', children, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      width={size}
      height={size}
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const RefreshIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M16.5 8A6.5 6.5 0 0 0 5 5.4M3.5 12A6.5 6.5 0 0 0 15 14.6" />
    <path d="M16.5 3.5V8H12M3.5 16.5V12H8" />
  </Glyph>
);

export const TrashIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
    <path d="M5.5 5.5 6 16a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l.5-10.5" />
    <path d="M8.5 8.5v5M11.5 8.5v5" />
  </Glyph>
);

export const PlusIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M10 4.5v11M4.5 10h11" />
  </Glyph>
);

export const CheckIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="m4 10.5 4 4 8-9" strokeWidth={1.8} />
  </Glyph>
);

export const WarningIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M10 3.2 2.8 16h14.4L10 3.2Z" />
    <path d="M10 8v3.5M10 13.8v.2" />
  </Glyph>
);

export const UserCircleIcon = (props: IconProps) => (
  <Glyph {...props}>
    <circle cx="10" cy="10" r="7.25" />
    <circle cx="10" cy="8" r="2.5" />
    <path d="M5.2 16a5.2 5.2 0 0 1 9.6 0" />
  </Glyph>
);

/** Ads: a megaphone, the one glyph everybody reads as "promotion". */
export const MegaphoneIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M3 8.5v3a1.5 1.5 0 0 0 1.5 1.5H6l1 4h2l-1-4h.5L16 16V4L9.5 7H4.5A1.5 1.5 0 0 0 3 8.5Z" />
  </Glyph>
);

/** Pause: stop a campaign spending, without ending it. */
export const PauseIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M7.5 4.5v11M12.5 4.5v11" />
  </Glyph>
);

/** Resume: start it again. */
export const ResumeIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M6.5 4.5 15 10l-8.5 5.5V4.5Z" />
  </Glyph>
);

/** Leaves the app: shown on anything that opens elsewhere. */
export const ExternalLinkIcon = (props: IconProps) => (
  <Glyph {...props}>
    <path d="M11 4.5h4.5V9M15.5 4.5 9 11" />
    <path d="M15 12v3.5H4.5v-11H8" />
  </Glyph>
);
