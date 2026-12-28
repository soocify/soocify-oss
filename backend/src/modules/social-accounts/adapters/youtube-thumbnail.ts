import axios from 'axios';

/**
 * Set a custom thumbnail on an uploaded video.
 *
 * Never throws: YouTube only allows custom thumbnails on verified channels, and a refused
 * cover is not worth failing a video that has already been published.
 */
export async function setYoutubeThumbnail(
  videoId: string,
  coverUrl: string | undefined,
  accessToken: string,
): Promise<boolean> {
  if (!videoId || !coverUrl) return false;

  try {
    const image = await axios.get(coverUrl, { responseType: 'arraybuffer' });
    await axios.post('https://www.googleapis.com/upload/youtube/v3/thumbnails/set', image.data, {
      params: { videoId, uploadType: 'media' },
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': image.headers['content-type'] || 'image/jpeg',
      },
      maxBodyLength: Infinity,
    });
    return true;
  } catch (error: any) {
    console.warn('[YouTube] Could not set the thumbnail:', error?.response?.data?.error?.message || error?.message);
    return false;
  }
}
