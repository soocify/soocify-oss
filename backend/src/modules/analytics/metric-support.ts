/**
 * Which metrics each platform actually reports.
 *
 * A tile reading 0 makes a claim: that the number was measured and came back as none.
 * For most of these it is not true — TikTok's Display API has no reach field at all,
 * Facebook retired impressions and reach for organic Page posts, and YouTube does not
 * publish share counts. Rendering those as 0 tells somebody their post reached nobody
 * when the truth is that nobody counted.
 *
 * Kept as "what is missing" rather than "what is present": the list is shorter, and a
 * metric a platform adds later shows up as a real number instead of silently staying
 * hidden behind a table nobody remembered to update.
 *
 * Lives here, beside the adapters that populate these fields, because that is the only
 * place the answer is verifiable — a copy in the frontend would drift the first time an
 * adapter changed.
 */

export type MetricKey =
  | 'impressions'
  | 'reach'
  | 'engagement'
  | 'engagementRate'
  | 'likes'
  | 'comments'
  | 'shares'
  | 'saves'
  | 'clicks'
  | 'videoViews';

/** Metrics the platform has no field for, with the reason where there is one worth giving. */
const NOT_REPORTED: Record<string, Partial<Record<MetricKey, string>>> = {
  facebook: {
    impressions: 'Meta retired impressions for organic Page posts.',
    reach: 'Meta retired reach for organic Page posts.',
    saves: 'Facebook does not expose saves for Page posts.',
  },
  instagram: {
    clicks: 'Instagram does not report clicks on organic posts.',
  },
  tiktok: {
    impressions: 'TikTok reports video views, not impressions.',
    reach: 'The TikTok Display API has no reach field.',
    clicks: 'TikTok does not report clicks.',
  },
  twitter: {
    reach: 'X reports impressions, not unique reach.',
    saves: 'X does not report bookmarks on other people’s behalf.',
    clicks: 'Link clicks need the paid analytics tier.',
  },
  linkedin: {
    reach: 'LinkedIn reports impressions, not unique reach.',
    saves: 'LinkedIn has no save metric.',
  },
  youtube: {
    reach: 'YouTube reports views, not reach.',
    shares: 'YouTube does not publish share counts.',
    saves: 'YouTube has no save metric for videos.',
    clicks: 'YouTube does not report clicks on organic videos.',
  },
  threads: {
    reach: 'Threads reports views, not reach.',
    saves: 'Threads has no save metric.',
    clicks: 'Threads does not report clicks.',
  },
  pinterest: {
    reach: 'Pinterest reports impressions, not reach.',
    comments: 'Pinterest does not report comment counts here.',
    shares: 'Pinterest counts saves rather than shares.',
    videoViews: 'Video views are not in the Pin analytics summary.',
  },
  bluesky: {
    impressions: 'Bluesky publishes no view or impression counts.',
    reach: 'Bluesky publishes no reach.',
    saves: 'Bluesky has no save metric.',
    clicks: 'Bluesky does not report clicks.',
    videoViews: 'Bluesky does not report video views.',
  },
  mastodon: {
    impressions: 'Mastodon publishes no view counts.',
    reach: 'Mastodon publishes no reach.',
    saves: 'Mastodon has no save metric.',
    clicks: 'Mastodon does not report clicks.',
    videoViews: 'Mastodon does not report video views.',
  },
  google_business: {
    likes: 'Business Profile posts have no likes.',
    comments: 'Business Profile posts have no comments.',
    shares: 'Business Profile posts have no shares.',
    saves: 'Business Profile posts have no saves.',
    videoViews: 'Business Profile does not report video views.',
  },
};

/**
 * Engagement rate is a derived number, so it is unreportable exactly when its
 * denominator is: no reach and no impressions means no honest percentage.
 */
export function metricSupportFor(platform: string): Partial<Record<MetricKey, string>> {
  const missing = { ...(NOT_REPORTED[platform] || {}) };

  if (missing.reach && missing.impressions) {
    missing.engagementRate = 'No reach or impressions to divide by.';
  }

  return missing;
}

/** Every platform's answer, for a client that renders more than one channel. */
export function allMetricSupport(): Record<string, Partial<Record<MetricKey, string>>> {
  return Object.fromEntries(
    Object.keys(NOT_REPORTED).map((platform) => [platform, metricSupportFor(platform)]),
  );
}
