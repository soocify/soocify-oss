import type { MetadataRoute } from 'next';

export const dynamic = 'force-static';

/** A self-hosted workspace is private: keep crawlers out entirely. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', disallow: '/' }] };
}
