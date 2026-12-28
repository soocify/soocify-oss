import axios from 'axios';
import * as fs from 'fs';

const API_VERSION = 'v18.0';
const BASE_URL = `https://graph.facebook.com/${API_VERSION}`;

export interface FacebookStoryResult {
  /** The story's post id, when Facebook returns one. */
  postId?: string;
  /** The underlying photo/video id, useful for follow-up reads. */
  mediaId?: string;
}

export function isVideoMedia(url: string): boolean {
  return /\.(mp4|mov|m4v|webm|avi|wmv|flv|mkv)(\?|$)/i.test(url);
}

/**
 * Publish a photo story to a Page.
 *
 * Stories are not a variant of a feed post: the photo has to be uploaded
 * unpublished first, and only its id is handed to /photo_stories.
 */
async function publishPhotoStory(
  pageId: string,
  accessToken: string,
  mediaUrl: string,
  localFilePath?: string | null,
): Promise<FacebookStoryResult> {
  let photoId: string;

  if (localFilePath) {
    // Facebook cannot fetch a localhost/LAN URL, so the bytes go up directly.
    const FormData = require('form-data');
    const form = new FormData();
    form.append('access_token', accessToken);
    form.append('published', 'false');
    form.append('source', fs.createReadStream(localFilePath));

    const upload = await axios.post(`${BASE_URL}/${pageId}/photos`, form, {
      headers: form.getHeaders(),
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });
    photoId = upload.data.id;
  } else {
    const upload = await axios.post(`${BASE_URL}/${pageId}/photos`, {
      url: mediaUrl,
      published: false,
      access_token: accessToken,
    });
    photoId = upload.data.id;
  }

  const story = await axios.post(`${BASE_URL}/${pageId}/photo_stories`, {
    photo_id: photoId,
    access_token: accessToken,
  });

  return { postId: story.data.post_id || story.data.id, mediaId: photoId };
}

/**
 * Publish a video story to a Page.
 *
 * Video stories use the three-phase resumable upload (start / transfer / finish)
 * rather than a single call — there is no URL-only shortcut on the graph edge.
 */
async function publishVideoStory(
  pageId: string,
  accessToken: string,
  mediaUrl: string,
  localFilePath?: string | null,
): Promise<FacebookStoryResult> {
  const start = await axios.post(`${BASE_URL}/${pageId}/video_stories`, {
    upload_phase: 'start',
    access_token: accessToken,
  });

  const videoId: string = start.data.video_id;
  const uploadUrl: string = start.data.upload_url;

  if (localFilePath) {
    const fileSize = fs.statSync(localFilePath).size;
    await axios.post(uploadUrl, fs.createReadStream(localFilePath), {
      headers: {
        Authorization: `OAuth ${accessToken}`,
        offset: '0',
        file_size: String(fileSize),
        'Content-Type': 'application/octet-stream',
      },
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });
  } else {
    // The hosted variant: Facebook pulls the file itself from the header URL.
    await axios.post(uploadUrl, null, {
      headers: {
        Authorization: `OAuth ${accessToken}`,
        file_url: mediaUrl,
      },
    });
  }

  const finish = await axios.post(`${BASE_URL}/${pageId}/video_stories`, {
    upload_phase: 'finish',
    video_id: videoId,
    access_token: accessToken,
  });

  return { postId: finish.data.post_id || videoId, mediaId: videoId };
}

/** Publish a Facebook Page story, choosing the photo or video flow by media type. */
export async function publishFacebookStory(
  pageId: string,
  accessToken: string,
  mediaUrl: string,
  localFilePath?: string | null,
): Promise<FacebookStoryResult> {
  if (!mediaUrl) {
    throw new Error('A Facebook story needs an image or a video');
  }

  return isVideoMedia(mediaUrl)
    ? publishVideoStory(pageId, accessToken, mediaUrl, localFilePath)
    : publishPhotoStory(pageId, accessToken, mediaUrl, localFilePath);
}
