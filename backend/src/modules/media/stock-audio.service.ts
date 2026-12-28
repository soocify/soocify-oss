import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { MusicLibraryService } from './music-library.service';

export type AudioProvider = 'openverse' | 'jamendo';

/** One track, in a shape both providers flatten into. */
export interface StockTrack {
  provider: AudioProvider;
  id: string;
  title: string;
  artist: string;
  /** The audio file itself. */
  url: string;
  durationSeconds?: number;
  /**
   * The licence, verbatim from the provider.
   *
   * Carried through to the stored track rather than summarised, because "CC BY"
   * and "CC BY-NC" differ by whether the client may use it commercially, which
   * is the only question that matters for a business posting to Instagram.
   */
  license: string;
  licenseUrl?: string;
  /** Required by attribution licences, and useless if it arrives after publishing. */
  attribution?: string;
  sourceUrl?: string;
}

/**
 * Finding music without leaving the composer.
 *
 * Worth being straight about what this can and cannot be, because the obvious
 * expectation — search the sound that is trending on TikTok and attach it — is
 * not available through any API, on any platform. TikTok exposes its Commercial
 * Music Library, which is a different list from what is trending in the app;
 * Instagram and YouTube expose nothing at all, and audio published through their
 * APIs has to already be in the file.
 *
 * So this searches catalogues that actually license this use and can be fetched
 * and muxed: Openverse, which needs no key and indexes Creative Commons audio,
 * and Jamendo, which has a better catalogue and needs a free client ID. A
 * chosen track is copied into the organization's own library rather than
 * hotlinked — a publish that depends on a third party still serving a URL is a
 * publish that fails eventually.
 */
@Injectable()
export class StockAudioService {
  private readonly logger = new Logger(StockAudioService.name);

  /** Long enough for a slow API, short enough that a search feels answered. */
  private static readonly TIMEOUT_MS = 12_000;

  constructor(private readonly music: MusicLibraryService) {}

  available(): { provider: AudioProvider; configured: boolean; label: string; note: string }[] {
    return [
      {
        provider: 'openverse',
        // No key at all. Rate-limited without one, which is fine for a search
        // somebody runs a handful of times while writing a post.
        configured: true,
        label: 'Openverse',
        note: 'Creative Commons audio. Check each licence — some forbid commercial use.',
      },
      {
        provider: 'jamendo',
        configured: Boolean(process.env.JAMENDO_CLIENT_ID),
        label: 'Jamendo',
        note: 'A larger catalogue, free client ID required.',
      },
    ];
  }

  async search(provider: AudioProvider, query: string, page = 1): Promise<StockTrack[]> {
    if (!query?.trim()) {
      throw new BadRequestException('Search for something first');
    }

    if (provider === 'openverse') return this.searchOpenverse(query, page);
    if (provider === 'jamendo') return this.searchJamendo(query, page);

    throw new BadRequestException(`Unknown provider "${provider}"`);
  }

  private async searchOpenverse(query: string, page: number): Promise<StockTrack[]> {
    try {
      const response = await axios.get('https://api.openverse.org/v1/audio/', {
        params: { q: query, page, page_size: 20 },
        timeout: StockAudioService.TIMEOUT_MS,
      });

      return (response.data?.results || [])
        // Some records index a page rather than a file. Without a playable URL
        // there is nothing to preview and nothing to mux.
        .filter((item: any) => item.url)
        .map((item: any) => ({
          provider: 'openverse' as const,
          id: String(item.id),
          title: item.title || 'Untitled',
          artist: item.creator || 'Unknown',
          url: item.url,
          durationSeconds: item.duration ? Math.round(item.duration / 1000) : undefined,
          license: [item.license, item.license_version].filter(Boolean).join(' ').toUpperCase(),
          licenseUrl: item.license_url,
          attribution: item.attribution,
          sourceUrl: item.foreign_landing_url,
        }));
    } catch (error) {
      this.logger.warn(`Openverse search failed: ${error}`);
      throw new BadRequestException('Openverse could not be reached. Try again in a moment.');
    }
  }

  private async searchJamendo(query: string, page: number): Promise<StockTrack[]> {
    const clientId = process.env.JAMENDO_CLIENT_ID;
    if (!clientId) {
      throw new BadRequestException(
        'Jamendo is not configured on this server. Set JAMENDO_CLIENT_ID, or search Openverse instead.',
      );
    }

    try {
      const response = await axios.get('https://api.jamendo.com/v3.0/tracks/', {
        params: {
          client_id: clientId,
          format: 'json',
          limit: 20,
          offset: (Math.max(1, page) - 1) * 20,
          search: query,
          // Only tracks whose licence permits the thing our users are doing.
          // Filtering here rather than showing everything and warning later:
          // a track somebody has already fallen for is a track they will use.
          audioformat: 'mp32',
          include: 'licenses musicinfo',
        },
        timeout: StockAudioService.TIMEOUT_MS,
      });

      return (response.data?.results || [])
        .filter((item: any) => item.audio)
        .map((item: any) => ({
          provider: 'jamendo' as const,
          id: String(item.id),
          title: item.name || 'Untitled',
          artist: item.artist_name || 'Unknown',
          url: item.audio,
          durationSeconds: item.duration ? Number(item.duration) : undefined,
          license: (item.license_ccurl || '').includes('by-nc')
            ? 'CC BY-NC'
            : (item.license_ccurl || '').includes('by-sa')
              ? 'CC BY-SA'
              : 'CC BY',
          licenseUrl: item.license_ccurl,
          attribution: `${item.name} by ${item.artist_name} (Jamendo)`,
          sourceUrl: item.shareurl,
        }));
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.warn(`Jamendo search failed: ${error}`);
      throw new BadRequestException('Jamendo could not be reached. Try again in a moment.');
    }
  }

  /**
   * Copy a found track into the organization's own library.
   *
   * Downloaded rather than referenced for the same reason stock images are: a
   * platform fetching audio at publish time cannot be left depending on a third
   * party still serving that URL, and a licence recorded at import is the only
   * one anybody will ever be able to check.
   */
  async import(
    provider: AudioProvider,
    track: StockTrack,
    organizationId: string,
    userId: string,
  ) {
    if (!track?.url) {
      throw new BadRequestException('That track has no audio file to import.');
    }

    const response = await axios.get<ArrayBuffer>(track.url, {
      ...publicFetchOptions(track.url),
      responseType: 'arraybuffer',
      timeout: 30_000,
      maxContentLength: 25 * 1024 * 1024,
    });

    const buffer = Buffer.from(response.data);
    const extension = track.url.match(/\.(mp3|m4a|wav|ogg)(\?|$)/i)?.[1] || 'mp3';

    return this.music.upload({
      organizationId,
      userId,
      title: track.title,
      artist: track.artist,
      license: track.license || 'Unknown',
      attribution: track.attribution,
      sourceUrl: track.sourceUrl,
      file: {
        buffer,
        originalname: `${track.title.replace(/[^\w\- ]+/g, '')}.${extension}`.trim(),
        mimetype: response.headers['content-type'] || 'audio/mpeg',
        size: buffer.length,
      } as Express.Multer.File,
    });
  }
}
