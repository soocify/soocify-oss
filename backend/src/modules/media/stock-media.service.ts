import { Injectable, Logger, BadRequestException, BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { publicFetchOptions } from '../../common/utils/public-fetch';
import { v4 as uuidv4 } from 'uuid';
import { MediaOwner, MediaService } from './media.service';
import { StoredMedia } from './media-storage';
import { Post } from '@/modules/posts/entities/post.entity';
import { Organization } from '@/modules/organizations/entities/organization.entity';
import { Client } from '@/modules/clients/entities/client.entity';
import { AccountType } from '@/common/enums';

export type StockProvider = 'unsplash' | 'giphy';

export const UNASSIGNED_CLIENT_FILTER = '__unassigned__';

export interface UploadedVideoItem {
  id: string;
  url: string;
  thumbnailUrl?: string;
  title: string;
  contentType: string;
  postId: string;
  clientId: string | null;
  clientName?: string | null;
  createdAt: string;
}

export interface UploadedVideosResponse {
  accountType: string;
  isAgency: boolean;
  selectedClientId: string | null;
  clients: Array<{ id: string; name: string }>;
  items: UploadedVideoItem[];
}

/** One result, in a shape both providers can be flattened into. */
export interface StockAsset {
  provider: StockProvider;
  id: string;
  /** What the picker shows. */
  thumbnailUrl: string;
  /** What gets imported. */
  fullUrl: string;
  width?: number;
  height?: number;
  description?: string;
  /** Who made it, and where to credit them. Unsplash requires this be shown. */
  author?: { name: string; url?: string };
  /**
   * Unsplash asks that a download is registered when an image is actually used,
   * so photographers see their work being used. Kept here and called on import.
   */
  downloadTrackingUrl?: string;
}

/**
 * Stock images and GIFs, searched from inside the composer.
 *
 * Nothing is hotlinked: an asset that is chosen is downloaded into the
 * organization's own media storage. A social platform fetching an image at
 * publish time cannot be left depending on a third party still serving that URL
 * — and Unsplash's own terms ask for exactly this.
 */
@Injectable()
export class StockMediaService {
  private readonly logger = new Logger(StockMediaService.name);

  constructor(
    private readonly mediaService: MediaService,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    @InjectRepository(Client)
    private readonly clientRepository: Repository<Client>,
  ) {}

  /** Which providers this deployment has keys for. */
  available(): { provider: StockProvider; configured: boolean; label: string }[] {
    return [
      {
        provider: 'unsplash',
        configured: Boolean(process.env.UNSPLASH_ACCESS_KEY),
        label: 'Unsplash photos',
      },
      {
        provider: 'giphy',
        configured: Boolean(process.env.GIPHY_API_KEY),
        label: 'GIPHY',
      },
    ];
  }

  async search(provider: StockProvider, query: string, page = 1): Promise<StockAsset[]> {
    if (!query?.trim()) {
      throw new BadRequestException('Search for something first');
    }

    if (provider === 'unsplash') return this.searchUnsplash(query, page);
    if (provider === 'giphy') return this.searchGiphy(query, page);

    throw new BadRequestException(`Unknown provider "${provider}"`);
  }

  private async searchUnsplash(query: string, page: number): Promise<StockAsset[]> {
    const key = process.env.UNSPLASH_ACCESS_KEY;
    if (!key) {
      throw new ServiceUnavailableException(
        'Unsplash is not configured. Add UNSPLASH_ACCESS_KEY to enable it.',
      );
    }

    const response = await axios.get('https://api.unsplash.com/search/photos', {
      params: { query, page, per_page: 24 },
      headers: { Authorization: `Client-ID ${key}` },
      timeout: 10000,
    });

    return (response.data?.results || []).map((photo: any) => ({
      provider: 'unsplash' as const,
      id: photo.id,
      thumbnailUrl: photo.urls?.small,
      fullUrl: photo.urls?.regular,
      width: photo.width,
      height: photo.height,
      description: photo.alt_description || photo.description,
      author: { name: photo.user?.name, url: photo.user?.links?.html },
      downloadTrackingUrl: photo.links?.download_location,
    }));
  }

  private async searchGiphy(query: string, page: number): Promise<StockAsset[]> {
    const key = process.env.GIPHY_API_KEY;
    if (!key) {
      throw new ServiceUnavailableException(
        'GIPHY is not configured. Add GIPHY_API_KEY to enable it.',
      );
    }

    const response = await axios.get('https://api.giphy.com/v1/gifs/search', {
      params: { api_key: key, q: query, limit: 24, offset: (page - 1) * 24, rating: 'pg-13' },
      timeout: 10000,
    });

    return (response.data?.data || []).map((gif: any) => ({
      provider: 'giphy' as const,
      id: gif.id,
      thumbnailUrl: gif.images?.fixed_width_small?.url || gif.images?.preview_gif?.url,
      fullUrl: gif.images?.downsized_medium?.url || gif.images?.original?.url,
      width: Number(gif.images?.original?.width) || undefined,
      height: Number(gif.images?.original?.height) || undefined,
      description: gif.title,
      author: gif.username ? { name: gif.username, url: gif.user?.profile_url } : undefined,
    }));
  }

  /**
   * Copy a chosen asset into our own storage and return it as ordinary media.
   *
   * The size cap is not paranoia: an unbounded download from a URL a client
   * supplied is a way to fill the disk from outside.
   */
  async import(asset: {
    provider: StockProvider;
    url: string;
    downloadTrackingUrl?: string;
    description?: string;
  }, owner?: MediaOwner): Promise<StoredMedia> {
    if (!/^https:\/\//i.test(asset.url || '')) {
      throw new BadRequestException('That is not a URL we can fetch');
    }

    let response: { data: ArrayBuffer; headers: Record<string, any> };
    try {
      response = await axios.get<ArrayBuffer>(asset.url, {
        ...publicFetchOptions(asset.url),
        responseType: 'arraybuffer',
        timeout: 20000,
        maxContentLength: 25 * 1024 * 1024,
      });
    } catch (error: any) {
      // A private or malformed address is the caller's fault (and must not be a 500);
      // anything else is the remote host failing.
      if (error?.code === 'EPRIVATEADDR' || error?.name === 'PrivateAddressError') {
        throw new BadRequestException('That link points at a private network address and cannot be fetched.');
      }
      if (error?.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' || /maxContentLength/i.test(error?.message || '')) {
        throw new BadRequestException('That file is larger than the 25MB limit.');
      }
      throw new BadGatewayException('Could not download that file right now.');
    }

    const mimeType = String(response.headers['content-type'] || 'image/jpeg').split(';')[0].trim().toLowerCase();

    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'].includes(mimeType)) {
      throw new BadRequestException(`That link returned ${mimeType}, not a supported image`);
    }

    const buffer = Buffer.from(response.data);
    const extension = mimeType === 'image/gif' ? '.gif' : mimeType === 'image/png' ? '.png' : mimeType === 'image/webp' ? '.webp' : '.jpg';

    const stored = await this.mediaService.uploadFile({
      buffer,
      mimetype: mimeType,
      size: buffer.length,
      originalname: `${asset.provider}-${uuidv4()}${extension}`,
    } as Express.Multer.File, owner);

    // Unsplash asks that a use is registered so photographers can see it. Only
    // send the UNSPLASH_ACCESS_KEY to api.unsplash.com to prevent credential exfiltration.
    if (asset.provider === 'unsplash' && asset.downloadTrackingUrl) {
      let isUnsplashApi = false;
      try {
        const parsed = new URL(asset.downloadTrackingUrl);
        isUnsplashApi = parsed.protocol === 'https:' && parsed.hostname === 'api.unsplash.com';
      } catch {
        isUnsplashApi = false;
      }
      if (isUnsplashApi) {
        axios
          .get(asset.downloadTrackingUrl, {
            ...publicFetchOptions(asset.downloadTrackingUrl),
            maxRedirects: 0,
            headers: { Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` },
            timeout: 5000,
          })
          .catch(() => this.logger.debug('Unsplash download tracking failed; the import stands'));
      }
    }

    return stored;
  }

  /**
   * List videos previously uploaded by users in this organization.
   *
   * - Company / creator workspaces see all videos uploaded across their organization.
   * - Agency workspaces are scoped per client (matching either `post.clientId` or the
   *   `clientId` of a linked social account) so clients' footage is never mixed together.
   */
  async listUploadedVideos(params: {
    organizationId: string;
    clientId?: string;
    query?: string;
  }): Promise<UploadedVideosResponse> {
    const { organizationId } = params;
    const requestedClientId = params.clientId?.trim() || undefined;
    const search = params.query?.trim().toLowerCase() || '';

    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
      select: ['id', 'accountType', 'planType'],
    });

    const accountType = organization?.accountType || organization?.planType || AccountType.COMPANY;
    const isAgency =
      accountType === AccountType.AGENCY || organization?.planType === AccountType.AGENCY;

    let clients: Array<{ id: string; name: string }> = [];
    let selectedClientId: string | null = null;

    if (isAgency) {
      const activeClients = await this.clientRepository.find({
        where: { organizationId, isActive: true },
        select: ['id', 'name'],
        order: { name: 'ASC' },
      });
      clients = activeClients.map((client) => ({ id: client.id, name: client.name }));

      if (requestedClientId === UNASSIGNED_CLIENT_FILTER) {
        selectedClientId = UNASSIGNED_CLIENT_FILTER;
      } else if (requestedClientId) {
        const ownsClient =
          clients.some((c) => c.id === requestedClientId) ||
          Boolean(
            await this.clientRepository.findOne({
              where: { id: requestedClientId, organizationId },
              select: ['id'],
            }),
          );
        if (!ownsClient) {
          throw new BadRequestException('Selected client does not belong to this organization');
        }
        selectedClientId = requestedClientId;
      } else if (clients.length > 0) {
        // Default agencies to their first client rather than mixing videos across clients.
        selectedClientId = clients[0].id;
      }
    }

    const qb = this.postRepository
      .createQueryBuilder('post')
      .leftJoinAndSelect('post.client', 'client')
      .leftJoinAndSelect('post.platforms', 'pp')
      .leftJoinAndSelect('pp.socialAccount', 'sa')
      .leftJoinAndSelect('sa.client', 'saClient')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('post.mediaUrls IS NOT NULL')
      .andWhere('cardinality(post.mediaUrls) > 0')
      .orderBy('post.createdAt', 'DESC')
      .take(200);

    if (isAgency && selectedClientId) {
      if (selectedClientId === UNASSIGNED_CLIENT_FILTER) {
        qb.andWhere('post.clientId IS NULL');
      } else {
        qb.andWhere('(post.clientId = :clientId OR sa.clientId = :clientId)', {
          clientId: selectedClientId,
        });
      }
    }

    if (search) {
      qb.andWhere('(post.title ILIKE :q OR post.content ILIKE :q)', { q: `%${search}%` });
    }

    const posts = await qb.getMany();
    const seenUrls = new Set<string>();
    const items: UploadedVideoItem[] = [];

    for (const post of posts) {
      const linkedClient =
        post.client ||
        (post.platforms || [])
          .map((pp) => pp.socialAccount?.client)
          .find((c): c is Client => Boolean(c));
      const resolvedClientId =
        post.clientId ||
        (post.platforms || []).map((pp) => pp.socialAccount?.clientId).find(Boolean) ||
        null;

      if (isAgency && selectedClientId === UNASSIGNED_CLIENT_FILTER && resolvedClientId) {
        continue;
      }

      const rawThumbnail =
        typeof post.metadata?.thumbnailUrl === 'string' && post.metadata.thumbnailUrl.trim()
          ? post.metadata.thumbnailUrl.trim()
          : undefined;
      const firstLine = (post.content || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      const label = (post.title?.trim() || firstLine || 'Uploaded video').slice(0, 100);

      for (const rawUrl of post.mediaUrls || []) {
        const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
        if (!url || seenUrls.has(url) || !this.isUploadedVideoUrl(url)) {
          continue;
        }

        seenUrls.add(url);
        items.push({
          id: url,
          url,
          thumbnailUrl: rawThumbnail,
          title: label,
          contentType: post.contentType,
          postId: post.id,
          clientId: resolvedClientId,
          clientName: linkedClient?.name ?? null,
          createdAt: post.createdAt instanceof Date ? post.createdAt.toISOString() : String(post.createdAt),
        });
      }
    }

    return {
      accountType,
      isAgency,
      selectedClientId,
      clients,
      items,
    };
  }

  private isUploadedVideoUrl(url: string): boolean {
    if (!url || !this.mediaService.isOwnUrl(url)) {
      return false;
    }
    const cleanPath = url.split('?')[0].split('#')[0];
    return (
      /\/videos\//i.test(cleanPath) ||
      /\.(mp4|mov|m4v|webm|avi|mkv)$/i.test(cleanPath)
    );
  }
}
