import axios from 'axios';

/**
 * Instagram API with Instagram Login.
 *
 * This is the API the OAuth flow in `social-accounts.service.ts` actually uses
 * (instagram.com/oauth/authorize + instagram_business_* scopes). Tokens issued by
 * that flow are Instagram-scoped and are NOT valid against graph.facebook.com, so
 * every Instagram call has to go through graph.instagram.com.
 *
 * Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
 */
export const INSTAGRAM_API_VERSION = process.env.INSTAGRAM_API_VERSION || 'v23.0';
export const INSTAGRAM_GRAPH_URL = `https://graph.instagram.com/${INSTAGRAM_API_VERSION}`;

/** The Facebook graph, which is where a Page-connected Instagram account is served. */
export const INSTAGRAM_VIA_PAGE_URL = `https://graph.facebook.com/${INSTAGRAM_API_VERSION}`;

/**
 * Which host to call for a given account.
 *
 * An account connected through Instagram Login is served by graph.instagram.com;
 * one connected through its Facebook Page is served by graph.facebook.com with the
 * Page's token. Calling the wrong one answers with an empty list rather than an
 * error, which is the hardest kind of wrong to notice.
 */
export function instagramGraphUrlFor(account: { metadata?: Record<string, any> | null }): string {
  return account?.metadata?.connectedVia === 'facebook_page'
    ? INSTAGRAM_VIA_PAGE_URL
    : INSTAGRAM_GRAPH_URL;
}

/** Unversioned host — used by the token endpoints, which are not versioned. */
export const INSTAGRAM_OAUTH_URL = 'https://graph.instagram.com';

/** Media insight metrics valid on the current API. `impressions` and `engagement` were removed by Meta. */
export const INSTAGRAM_MEDIA_METRICS = 'reach,likes,comments,saved,shares,total_interactions,views';

export const INSTAGRAM_ACCOUNT_FIELDS =
  'id,username,name,account_type,media_count,followers_count,follows_count,biography,profile_picture_url';

/** Facebook Graph's IGUser node does not expose `account_type`. */
export const INSTAGRAM_PAGE_ACCOUNT_FIELDS =
  'id,username,name,media_count,followers_count,follows_count,biography,profile_picture_url';

export function instagramAccountFieldsFor(account: { metadata?: Record<string, any> | null }): string {
  return account?.metadata?.connectedVia === 'facebook_page'
    ? INSTAGRAM_PAGE_ACCOUNT_FIELDS
    : INSTAGRAM_ACCOUNT_FIELDS;
}

export type InstagramMediaType = 'IMAGE' | 'REELS' | 'STORIES' | 'CAROUSEL';

const VIDEO_EXTENSION_RE = /\.(mp4|mov|m4v|avi)(\?|#|$)/i;

export function isVideoUrl(url: string): boolean {
  return VIDEO_EXTENSION_RE.test(url);
}

/**
 * Build the body for a single media container.
 *
 * The previous implementation used computed keys (`[isVideo ? 'video_url' : '']`)
 * which produced an empty-string key for images and never set `media_type: 'REELS'`
 * for videos — Instagram removed plain `VIDEO` feed posts, so those always failed.
 */
function buildContainerBody(
  mediaUrl: string,
  caption: string | undefined,
  accessToken: string,
  options: { isCarouselItem?: boolean; isStory?: boolean; coverUrl?: string } = {},
): Record<string, any> {
  const video = isVideoUrl(mediaUrl);
  const body: Record<string, any> = { access_token: accessToken };

  if (video) {
    body.video_url = mediaUrl;
    // Carousel children take VIDEO; standalone videos must be published as REELS.
    body.media_type = options.isCarouselItem ? 'VIDEO' : options.isStory ? 'STORIES' : 'REELS';
    // The cover chosen in the editor; Reels only. Instagram otherwise picks its own frame.
    if (options.coverUrl && body.media_type === 'REELS') body.cover_url = options.coverUrl;
  } else {
    body.image_url = mediaUrl;
    if (options.isStory) {
      body.media_type = 'STORIES';
    }
  }

  if (options.isCarouselItem) {
    body.is_carousel_item = true;
  } else if (caption) {
    // Carousel children must not carry a caption; it belongs on the parent.
    body.caption = caption;
  }

  return body;
}

export async function createMediaContainer(
  igUserId: string,
  mediaUrl: string,
  caption: string | undefined,
  accessToken: string,
  options: { isCarouselItem?: boolean; isStory?: boolean; coverUrl?: string } = {},
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<string> {
  const response = await axios.post(
    `${baseUrl}/${igUserId}/media`,
    buildContainerBody(mediaUrl, caption, accessToken, options),
  );
  return response.data.id;
}

export async function createCarouselContainer(
  igUserId: string,
  mediaUrls: string[],
  caption: string | undefined,
  accessToken: string,
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<string> {
  const childIds: string[] = [];

  // Sequential: Instagram rate-limits concurrent container creation per account.
  for (const url of mediaUrls) {
    const childId = await createMediaContainer(igUserId, url, undefined, accessToken, {
      isCarouselItem: true,
    }, baseUrl);
    await waitForContainerReady(childId, accessToken, {}, baseUrl);
    childIds.push(childId);
  }

  const response = await axios.post(`${baseUrl}/${igUserId}/media`, {
    media_type: 'CAROUSEL',
    children: childIds.join(','),
    caption,
    access_token: accessToken,
  });

  return response.data.id;
}

/**
 * Poll a container until Instagram finishes transcoding it.
 *
 * Publishing a container that is still IN_PROGRESS fails with "Media ID is not
 * available". Images are usually instant; video/reels take seconds to minutes.
 */
export async function waitForContainerReady(
  containerId: string,
  accessToken: string,
  { timeoutMs = 5 * 60 * 1000, intervalMs = 3000 }: { timeoutMs?: number; intervalMs?: number } = {},
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const response = await axios.get(`${baseUrl}/${containerId}`, {
      params: { fields: 'status_code,status', access_token: accessToken },
    });

    const statusCode = response.data.status_code;

    if (statusCode === 'FINISHED' || statusCode === 'PUBLISHED') {
      return;
    }

    if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
      throw new Error(
        `Instagram failed to process the media (${statusCode}): ${response.data.status || 'no detail provided'}`,
      );
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }

  throw new Error('Timed out waiting for Instagram to process the media container');
}

export async function publishContainer(
  igUserId: string,
  containerId: string,
  accessToken: string,
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<string> {
  const response = await axios.post(`${baseUrl}/${igUserId}/media_publish`, {
    creation_id: containerId,
    access_token: accessToken,
  });
  return response.data.id;
}

/**
 * Resolve the real permalink for a published media item.
 *
 * The media ID is not the shortcode, so `instagram.com/p/{mediaId}` — what the old
 * code returned — is always a dead link.
 */
export async function getPermalink(
  mediaId: string,
  accessToken: string,
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<string | undefined> {
  try {
    const response = await axios.get(`${baseUrl}/${mediaId}`, {
      params: { fields: 'permalink', access_token: accessToken },
    });
    return response.data.permalink;
  } catch {
    return undefined;
  }
}

/**
 * Full create -> wait -> publish -> permalink cycle for a post.
 */
export async function publishToInstagram(
  igUserId: string,
  mediaUrls: string[],
  caption: string | undefined,
  accessToken: string,
  options: { isStory?: boolean; coverUrl?: string } = {},
  baseUrl: string = INSTAGRAM_GRAPH_URL,
): Promise<{ mediaId: string; permalink?: string }> {
  if (!mediaUrls || mediaUrls.length === 0) {
    throw new Error('Instagram requires at least one image or video');
  }

  const containerId =
    mediaUrls.length === 1
      ? await createMediaContainer(igUserId, mediaUrls[0], caption, accessToken, options, baseUrl)
      : await createCarouselContainer(igUserId, mediaUrls, caption, accessToken, baseUrl);

  await waitForContainerReady(containerId, accessToken, {}, baseUrl);

  const mediaId = await publishContainer(igUserId, containerId, accessToken, baseUrl);
  const permalink = await getPermalink(mediaId, accessToken, baseUrl);

  return { mediaId, permalink };
}
