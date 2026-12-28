import type { MetadataRoute } from 'next';

/** A self-hosted workspace is private: keep crawlers out entirely. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', disallow: '/' }] };
}
