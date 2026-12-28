import type { Metadata } from 'next';

/**
 * The public address of the site. Canonical URLs, the sitemap and structured data
 * all need absolute links, and they must name the production origin even when the
 * page is rendered somewhere else.
 */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://soocify.com').replace(/\/+$/, '');
export const SITE_NAME = 'Soocify';
export const SITE_TITLE = 'Soocify — Schedule and manage social media in one place';
export const SITE_DESCRIPTION =
  'Plan, schedule and publish to every channel from one calendar, answer comments ' +
  'and messages in a shared inbox, and see what is actually working.';
export const LOGO_URL = `${SITE_URL}/logo.svg`;

export function absoluteUrl(path = '/'): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

/** The generated share card (see app/og/route.tsx). Relative; metadataBase makes it absolute. */
export function ogImage(title?: string, eyebrow?: string) {
  const params = new URLSearchParams();
  if (title) params.set('title', title);
  if (eyebrow) params.set('eyebrow', eyebrow);
  const query = params.toString();
  return {
    url: `/og${query ? `?${query}` : ''}`,
    width: 1200,
    height: 630,
    alt: title || SITE_TITLE,
  };
}

/**
 * Metadata for one public page: title, description, canonical address and the
 * matching Open Graph and Twitter cards. Each page names its own canonical, so
 * none inherits another page's by accident.
 */
export function pageMetadata({
  title,
  description,
  path,
  noIndex = false,
  eyebrow,
}: {
  title: string;
  description: string;
  path: string;
  noIndex?: boolean;
  /** Small line above the title on the share card. */
  eyebrow?: string;
}): Metadata {
  // Open Graph is replaced, not merged, by a child segment, so the image is set
  // here every time rather than inherited from the root.
  const image = ogImage(title, eyebrow);
  return {
    // The root layout's template appends "· Soocify", so titles should not repeat it.
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      title,
      description,
      url: path,
      images: [image],
    },
    twitter: { card: 'summary_large_image', title, description, images: [image.url] },
    ...(noIndex ? { robots: { index: false, follow: true } } : {}),
  };
}

/** The site's organization, referenced by the other schemas as publisher. */
export const ORGANIZATION_SCHEMA = {
  '@type': 'Organization',
  '@id': `${SITE_URL}/#organization`,
  name: SITE_NAME,
  url: SITE_URL,
  logo: { '@type': 'ImageObject', url: LOGO_URL },
};

/** A breadcrumb trail; each item is [name, path]. */
export function breadcrumbSchema(items: [string, string][]) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: absoluteUrl(path),
    })),
  };
}
