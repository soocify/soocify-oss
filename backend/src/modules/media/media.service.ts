import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Post } from '@/modules/posts/entities/post.entity';
import { getErrorMessage } from '@/common/utils';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { MediaObject, MediaStorage, PresignedUpload, StoredMedia } from './media-storage';
import { R2Storage } from './r2-storage';
import { LocalStorage } from './local-storage';
import { MediaAsset, MediaAssetSource } from './entities/media-asset.entity';
import { createHash } from 'crypto';
import { fromUrl } from '@/modules/mcp/mcp-media';
import { isJpegOrWebpUrl, toJpeg } from './image-convert';
import { renderSlideshow } from './slideshow';

/** Who a stored file belongs to. Given, the file counts against their storage at once. */
export interface MediaOwner {
  organizationId: string;
  userId?: string | null;
  source?: MediaAssetSource;
  /** File it straight into a collection. */
  collection?: string | null;
}

export interface LibraryFilter {
  collection?: string;
  tag?: string;
  q?: string;
  kind?: 'image' | 'video' | 'audio' | 'font';
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private readonly uploadDir: string;
  private readonly baseUrl: string;
  private readonly storage: MediaStorage;

  constructor(
    private configService: ConfigService,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(MediaAsset)
    private readonly assetRepository: Repository<MediaAsset>,
  ) {
    this.uploadDir = this.setting('UPLOAD_DIR') || path.join(process.cwd(), 'uploads');
    this.baseUrl = this.setting('API_URL') || 'http://localhost:3000';
    this.storage = this.createStorage();

    if (this.storage.name === 'local') {
      this.ensureUploadDir();
      this.logger.warn(
        'Media is stored on local disk. Platforms fetch media by URL from their own ' +
          'servers, so publishing images and video will fail unless this API is publicly ' +
          'reachable. Configure R2_* to store media on Cloudflare R2.',
      );
    } else {
      this.logger.log('Media is stored on Cloudflare R2');
    }
  }

  /**
   * Read a setting, treating blank as unset.
   *
   * ConfigService.get(key, default) returns the default only when the key is absent, so a
   * declared-but-empty line in .env — the normal way to leave a value to be filled in —
   * yields an empty string that then flows into paths and URLs.
   */
  private setting(key: string): string | undefined {
    const value = this.configService.get<string>(key);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  /**
   * R2 when it is fully configured, local disk otherwise — except in production,
   * where there is no otherwise.
   *
   * All five values are required together: a half-configured bucket would fail at upload
   * time — after the user has already waited for the file — instead of at boot.
   *
   * The local fallback is a development convenience and a production data-loss bug. A
   * container writing uploads to its own filesystem accepts them, returns working URLs,
   * and loses every one at the next deploy, with nothing but a startup warning to say so.
   * Refusing to boot turns that into a failure somebody sees immediately, while the
   * previous container is still serving.
   */
  private createStorage(): MediaStorage {
    const accountId = this.setting('R2_ACCOUNT_ID');
    const accessKeyId = this.setting('R2_ACCESS_KEY_ID');
    const secretAccessKey = this.setting('R2_SECRET_ACCESS_KEY');
    const bucket = this.setting('R2_BUCKET');
    const publicUrl = this.setting('R2_PUBLIC_URL');

    if (accountId && accessKeyId && secretAccessKey && bucket && publicUrl) {
      return new R2Storage(accountId, accessKeyId, secretAccessKey, bucket, publicUrl);
    }

    const missing = [
      ['R2_ACCOUNT_ID', accountId],
      ['R2_ACCESS_KEY_ID', accessKeyId],
      ['R2_SECRET_ACCESS_KEY', secretAccessKey],
      ['R2_BUCKET', bucket],
      ['R2_PUBLIC_URL', publicUrl],
    ]
      .filter(([, value]) => !value)
      .map(([key]) => key);

    if (this.configService.get<string>('NODE_ENV') === 'production') {
      throw new Error(
        `Media storage is not configured: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. ` +
          'Falling back to local disk in production would accept uploads and lose them at ' +
          'the next deploy, so this refuses to start instead.',
      );
    }

    if (missing.length < 5) {
      this.logger.warn(
        `R2 is partially configured and will not be used — missing ${missing.join(', ')}.`,
      );
    }

    return new LocalStorage(this.uploadDir, this.baseUrl);
  }

  private ensureUploadDir() {
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
    }

    ['images', 'videos', 'documents'].forEach(subdir => {
      const subdirPath = path.join(this.uploadDir, subdir);
      if (!fs.existsSync(subdirPath)) {
        fs.mkdirSync(subdirPath, { recursive: true });
      }
    });
  }

  /** Whether publishing can rely on platforms fetching these URLs. */
  get isStoragePubliclyReachable(): boolean {
    return this.storage.isPubliclyReachable;
  }

  /** How long a presigned upload URL stays valid. Long enough for a slow phone. */
  private static readonly PRESIGN_TTL_SECONDS = 15 * 60;

  /** Ceilings on a direct upload, mirroring the multipart limits. */
  private static readonly MAX_PRESIGNED_IMAGE_BYTES = 25 * 1024 * 1024;
  private static readonly MAX_PRESIGNED_VIDEO_BYTES = 500 * 1024 * 1024;

  private static presignLimit(kind: 'image' | 'video'): number {
    return kind === 'video' ? MediaService.MAX_PRESIGNED_VIDEO_BYTES : MediaService.MAX_PRESIGNED_IMAGE_BYTES;
  }

  get storageName(): 'r2' | 'local' {
    return this.storage.name;
  }

  /** Whether the browser can upload straight to storage (R2) rather than through this server. */
  get supportsDirectUpload(): boolean {
    return Boolean(this.storage.presignUpload && this.storage.head);
  }

  /** The largest video a direct upload may carry. */
  static get maxDirectVideoBytes(): number {
    return MediaService.MAX_PRESIGNED_VIDEO_BYTES;
  }

  private static readonly ALLOWED_UPLOAD_MIMES: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/avif': '.avif',
    'video/mp4': '.mp4',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
    'video/mpeg': '.mpeg',
    'video/x-m4v': '.m4v',
    'audio/mpeg': '.mp3',
    'audio/mp3': '.mp3',
    'audio/mp4': '.m4a',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/ogg': '.ogg',
    'audio/webm': '.webm',
    'audio/aac': '.aac',
    'application/pdf': '.pdf',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  };

  async uploadFile(file: Express.Multer.File, owner?: MediaOwner): Promise<StoredMedia> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    const mimeType = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    const safeExt = MediaService.ALLOWED_UPLOAD_MIMES[mimeType];
    if (!safeExt) {
      throw new BadRequestException(
        `Unsupported or disallowed file type: ${mimeType || 'unknown'}`,
      );
    }

    let subdir = 'documents';
    let type: 'image' | 'video' | 'document' = 'document';

    if (mimeType.startsWith('image/')) {
      subdir = 'images';
      type = 'image';
    } else if (mimeType.startsWith('video/')) {
      subdir = 'videos';
      type = 'video';
    }

    // A random name and allowlisted extension prevent stored XSS (.html/.svg) and collisions.
    const key = `${subdir}/${uuidv4()}${safeExt}`;

    try {
      const url = await this.storage.save(key, file.buffer, mimeType);
      this.logger.log(`Uploaded ${key} (${file.size} bytes) to ${this.storage.name}`);

      const stored: StoredMedia = {
        url,
        key,
        type,
        size: file.size,
        mimeType,
        originalName: file.originalname,
      };
      await this.record(stored, owner);
      return stored;
    } catch (error) {
      this.logger.error(`Failed to store ${file.originalname}: ${getErrorMessage(error)}`);
      throw new BadRequestException(`Failed to save file: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Hand the client a URL it can upload to directly.
   *
   * The counterpart to `uploadFile`, for large media from a phone. That path
   * streams the whole file through this process; on a cellular connection a
   * 100MB video usually does not survive the round trip, and when it does the
   * bytes are paid for twice.
   *
   * Whitelisting the declared type here rather than after the fact is the point:
   * once a presigned URL is issued, this server never sees the bytes again, so
   * the signature is the only place a restriction can be enforced.
   */
  async createUploadUrl(input: {
    fileName: string;
    mimeType: string;
    sizeBytes?: number;
  }): Promise<PresignedUpload> {
    const mimeType = input.mimeType?.trim().toLowerCase();
    if (!mimeType) throw new BadRequestException('A mimeType is required.');

    const safeExt = MediaService.ALLOWED_UPLOAD_MIMES[mimeType];
    const kind = mimeType.startsWith('image/') && safeExt
      ? 'image'
      : mimeType.startsWith('video/') && safeExt
        ? 'video'
        : null;
    if (!kind || !safeExt) {
      throw new BadRequestException('Only safe raster images (JPEG, PNG, WebP, GIF, AVIF) and videos can be uploaded this way.');
    }

    if (input.sizeBytes !== undefined && input.sizeBytes !== null) {
      if (typeof input.sizeBytes !== 'number' || !Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1) {
        throw new BadRequestException('sizeBytes must be a positive whole number of bytes.');
      }
      const limit = MediaService.presignLimit(kind);
      if (input.sizeBytes > limit) {
        throw new BadRequestException(
          `That file is larger than the ${Math.round(limit / 1024 / 1024)}MB limit.`,
        );
      }
    }

    if (!this.storage.presignUpload) {
      throw new BadRequestException(
        'Direct upload is not available on this deployment. Configure R2_* to enable it.',
      );
    }

    const subdir = kind === 'image' ? 'images' : 'videos';
    // Same convention as uploadFile: a random name with allowlisted extension prevents XSS and collisions.
    const key = `${subdir}/${uuidv4()}${safeExt}`;

    const presigned = await this.storage.presignUpload(
      key,
      mimeType,
      MediaService.PRESIGN_TTL_SECONDS,
      input.sizeBytes ?? undefined,
    );
    if (!presigned) {
      throw new BadRequestException('Direct upload is not available on this deployment.');
    }

    this.logger.log(`Presigned ${key} for direct upload (${mimeType})`);
    return presigned;
  }

  /**
   * Confirm a direct upload landed.
   *
   * Necessary because this server never sees the bytes: without a HEAD against
   * the store, a client could ask for a URL, never upload, and still have a media
   * record pointing at nothing.
   */
  async confirmUpload(key: string, owner?: MediaOwner, name?: string | null): Promise<StoredMedia> {
    if (!key || key.includes('..') || key.includes('\\')) throw new BadRequestException('Invalid key.');

    // Prevent cross-tenant ownership hijacking: never let another org claim an already-recorded key.
    if (owner?.organizationId) {
      const existing = await this.assetRepository.findOne({
        where: { storageKey: key },
        select: ['id', 'organizationId'],
      });
      if (existing && existing.organizationId !== owner.organizationId) {
        throw new BadRequestException('This media key is already owned by another workspace.');
      }
    }

    if (!this.storage.head) {
      throw new BadRequestException('Direct upload is not available on this deployment.');
    }

    const found = await this.storage.head(key);
    if (!found) {
      throw new BadRequestException(
        'That upload has not arrived. Complete the PUT before confirming.',
      );
    }

    const mimeType = (found.mimeType ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
    if (!MediaService.ALLOWED_UPLOAD_MIMES[mimeType]) {
      await this.storage.delete(key).catch(() => undefined);
      throw new BadRequestException(`Disallowed uploaded file type: ${mimeType}`);
    }
    // The presigned URL signs the declared size when there was one, but a URL issued
    // without it (or by an older client) could carry anything: enforce the ceiling here.
    const sizeLimit = MediaService.presignLimit(mimeType.startsWith('video/') ? 'video' : 'image');
    if (!Number.isFinite(found.size) || found.size > sizeLimit) {
      await this.storage.delete(key).catch(() => undefined);
      throw new BadRequestException(`That file is larger than the ${Math.round(sizeLimit / 1024 / 1024)}MB limit.`);
    }
    const type: 'image' | 'video' | 'document' = mimeType.startsWith('image/')
      ? 'image'
      : mimeType.startsWith('video/')
        ? 'video'
        : 'document';

    const stored: StoredMedia = {
      url: this.publicUrlFor(key),
      key,
      type,
      size: found.size,
      mimeType,
      originalName: (typeof name === 'string' && name.trim()) ? name.trim().slice(0, 255) : path.basename(key),
    };
    await this.record(stored, owner && { source: 'direct_upload', ...owner });
    return stored;
  }

  /**
   * Put a stored file on its organization's books.
   *
   * Best-effort on purpose: the bytes are already saved, and failing the upload
   * because the ledger write failed would lose the user's file to protect a
   * number. Logged loudly instead.
   */
  private async record(stored: StoredMedia, owner?: MediaOwner): Promise<void> {
    if (!owner?.organizationId) return;
    try {
      const existing = await this.assetRepository.findOne({
        where: { storageKey: stored.key },
        select: ['id', 'organizationId'],
      });
      if (existing && existing.organizationId !== owner.organizationId) {
        this.logger.warn(`Refused overwriting ownership of ${stored.key} from org ${existing.organizationId} to ${owner.organizationId}`);
        return;
      }
      await this.assetRepository.upsert(
        {
          organizationId: owner.organizationId,
          storageKey: stored.key,
          url: stored.url,
          sizeBytes: stored.size ?? 0,
          mimeType: stored.mimeType ?? null,
          source: owner.source ?? 'upload',
          createdById: owner.userId ?? null,
          name: stored.originalName ? String(stored.originalName).slice(0, 255) : null,
          ...(owner.collection ? { collection: owner.collection.slice(0, 80) } : {}),
        },
        ['storageKey'],
      );
    } catch (error) {
      this.logger.error(
        `Stored ${stored.key} but could not record it for org ${owner.organizationId}: ${getErrorMessage(error)}`,
      );
    }
  }

  /** The media library: every file this organization has stored, newest first. */
  async listAssets(organizationId: string, limit = 100, filter: LibraryFilter = {}): Promise<MediaAsset[]> {
    const qb = this.assetRepository
      .createQueryBuilder('a')
      .where('a.organizationId = :organizationId', { organizationId })
      .orderBy('a.createdAt', 'DESC')
      .take(Math.min(500, Math.max(1, limit)));

    if (filter.collection === '__none__') qb.andWhere('a.collection IS NULL');
    else if (filter.collection) qb.andWhere('a.collection = :collection', { collection: filter.collection });
    if (filter.tag) qb.andWhere(':tag = ANY(a.tags)', { tag: filter.tag });
    if (filter.q) {
      qb.andWhere(
        "(a.name ILIKE :q OR a.collection ILIKE :q OR array_to_string(a.tags, ' ') ILIKE :q)",
        { q: `%${filter.q.replace(/[%_]/g, '')}%` },
      );
    }
    switch (filter.kind) {
      case 'image':
        qb.andWhere("a.mimeType LIKE 'image/%'");
        break;
      case 'video':
        qb.andWhere("a.mimeType LIKE 'video/%'");
        break;
      case 'audio':
        qb.andWhere("a.mimeType LIKE 'audio/%'");
        break;
      case 'font':
        qb.andWhere(
          "(a.mimeType LIKE 'font/%' OR a.mimeType IN ('application/x-font-ttf','application/x-font-otf','application/font-woff','application/vnd.ms-fontobject') OR a.storageKey ~* '\\.(ttf|otf|woff2?)$')",
        );
        break;
    }
    return qb.getMany();
  }

  /** Collections and tags in use, with how many files each holds, for the library sidebar. */
  async librarySummary(organizationId: string): Promise<{
    collections: { name: string; count: number }[];
    tags: { name: string; count: number }[];
    total: number;
    unsorted: number;
  }> {
    const collections = await this.assetRepository.query(
      `SELECT collection AS name, COUNT(*)::int AS count FROM media_assets
       WHERE organization_id = $1 AND collection IS NOT NULL GROUP BY collection ORDER BY collection`,
      [organizationId],
    );
    const tags = await this.assetRepository.query(
      `SELECT t AS name, COUNT(*)::int AS count FROM media_assets, unnest(tags) t
       WHERE organization_id = $1 GROUP BY t ORDER BY count DESC, t LIMIT 100`,
      [organizationId],
    );
    const [{ total, unsorted }] = await this.assetRepository.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE collection IS NULL)::int AS unsorted
       FROM media_assets WHERE organization_id = $1`,
      [organizationId],
    );
    return { collections, tags, total, unsorted };
  }

  /** Rename, move to a collection, or retag files. Only this workspace's files are touched. */
  async updateAssets(
    organizationId: string,
    ids: string[],
    patch: { name?: string; collection?: string | null; tags?: string[]; addTags?: string[] },
  ): Promise<MediaAsset[]> {
    if (!ids?.length) return [];
    const assets = await this.assetRepository.find({ where: { organizationId, id: In(ids) } });
    const clean = (tags: string[]) =>
      Array.from(new Set(tags.map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean))).slice(0, 30);

    for (const asset of assets) {
      if (patch.name !== undefined && ids.length === 1) asset.name = String(patch.name).trim().slice(0, 255) || null;
      if (patch.collection !== undefined) {
        asset.collection = patch.collection ? String(patch.collection).trim().slice(0, 80) || null : null;
      }
      if (patch.tags) asset.tags = clean(patch.tags);
      if (patch.addTags?.length) asset.tags = clean([...(asset.tags || []), ...patch.addTags]);
    }
    return this.assetRepository.save(assets);
  }

  /** Rename a collection everywhere, or dissolve it (files go back to unsorted). */
  async renameCollection(organizationId: string, from: string, to: string | null): Promise<void> {
    await this.assetRepository.update(
      { organizationId, collection: from },
      { collection: to ? to.trim().slice(0, 80) : null },
    );
  }

  /** Every key on some organization's books, for the orphan sweep. */
  async trackedKeys(): Promise<Set<string>> {
    const rows = await this.assetRepository.find({ select: ['storageKey'] });
    return new Set(rows.map((row) => row.storageKey));
  }

  /**
   * Whether this organization may delete the object behind a URL: it is on its
   * books, or on nobody's (files from before the ledger, which have no owner to
   * check against).
   */
  async mayDelete(organizationId: string, url: string): Promise<boolean> {
    const key = this.storage.keyFromUrl(url);
    return key ? this.mayDeleteKey(organizationId, key) : true;
  }

  async mayDeleteKey(organizationId: string, key: string): Promise<boolean> {
    const owner = await this.assetRepository.findOne({ where: { storageKey: key }, select: ['id', 'organizationId'] });
    return !owner || owner.organizationId === organizationId;
  }

  /** Where an object with this key is readable. */
  private publicUrlFor(key: string): string {
    const base = this.setting('R2_PUBLIC_URL');
    if (base) {
      const trimmed = base.trim().replace(/\/+$/, '');
      const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      return `${withScheme}/${key}`;
    }
    return `/api/v1/media/files/${key}`;
  }

  /**
   * A JPEG copy of an image, for platforms that refuse PNG and other formats
   * (TikTok photo posts take only JPEG and WebP). JPEG and WebP URLs come back
   * unchanged. The copy's name is derived from the source URL, so publishing the
   * same post again reuses the name instead of piling up files.
   */
  async jpegCopy(url: string): Promise<string> {
    if (isJpegOrWebpUrl(url)) return url;
    const source = await fromUrl(url);
    if (source.mimeType === 'image/jpeg' || source.mimeType === 'image/webp') return url;
    const jpeg = await toJpeg(source.buffer);
    const key = `images/converted/${createHash('sha256').update(url).digest('hex').slice(0, 32)}.jpg`;
    const stored = await this.storage.save(key, jpeg, 'image/jpeg');
    this.logger.log(`Converted ${source.mimeType || 'image'} to JPEG for publishing: ${key} (${jpeg.length} bytes)`);
    return stored;
  }

  /**
   * The images as a 9:16 slideshow video, stored, returning its URL. For features
   * that only work on video, such as a chosen TikTok Commercial Music track. Named
   * from the image URLs, so publishing the same post again reuses the name.
   */
  async slideshowVideo(urls: string[]): Promise<string> {
    const images = await Promise.all(urls.map(async (url) => (await fromUrl(url)).buffer));
    const video = await renderSlideshow(images);
    const key = `videos/slideshows/${createHash('sha256').update(urls.join('\n')).digest('hex').slice(0, 32)}.mp4`;
    const stored = await this.storage.save(key, video, 'video/mp4');
    this.logger.log(`Rendered a ${urls.length}-image slideshow: ${key} (${video.length} bytes)`);
    return stored;
  }

  async uploadMultipleFiles(files: Express.Multer.File[], owner?: MediaOwner): Promise<StoredMedia[]> {
    if (!files || files.length === 0) {
      throw new BadRequestException('No files provided');
    }

    const results: StoredMedia[] = [];
    for (const file of files) {
      results.push(await this.uploadFile(file, owner));
    }
    return results;
  }

  /**
   * Delete by the URL the upload returned.
   *
   * Callers hold URLs, not storage keys, and a URL from another origin (a media library,
   * a platform's own CDN) must not be treated as ours to delete.
   */
  async deleteByUrl(url: string): Promise<boolean> {
    const key = this.storage.keyFromUrl(url);
    if (!key) {
      return false;
    }

    await this.deleteByKey(key);
    return true;
  }

  /** True when this URL was produced by our own storage, rather than someone else's host. */
  isOwnUrl(url: string): boolean {
    return this.storage.keyFromUrl(url) !== null;
  }

  async listStoredMedia(): Promise<MediaObject[]> {
    return this.storage.list();
  }

  /**
   * Bytes this organization is using.
   *
   * Everything on its books (uploads, generated media, files an assistant
   * saved), whether or not a post uses it, plus files its posts point at that
   * predate the books — counted the old way, by looking them up in storage, so
   * nobody's usage drops just because the ledger is new.
   */
  async getOrganizationStorageUsedBytes(organizationId: string): Promise<number> {
    try {
      const tracked = await this.assetRepository
        .createQueryBuilder('asset')
        .select('COALESCE(SUM(asset.size_bytes), 0)', 'total')
        .where('asset.organization_id = :organizationId', { organizationId })
        .getRawOne<{ total: string }>();
      let total = Number(tracked?.total ?? 0);

      const posts = await this.postRepository.find({
        where: { organizationId },
        select: ['mediaUrls'],
      });
      const postKeys = new Set<string>();
      for (const post of posts) {
        for (const url of post.mediaUrls || []) {
          const key = this.storage.keyFromUrl(url);
          if (key) postKeys.add(key);
        }
      }
      if (postKeys.size === 0) return total;

      // Keys on anyone's books are already counted (or belong to someone else).
      const known = await this.assetRepository.find({
        where: { storageKey: In([...postKeys]) },
        select: ['storageKey'],
      });
      for (const row of known) postKeys.delete(row.storageKey);
      if (postKeys.size === 0) return total;

      const objects = await this.storage.list();
      for (const obj of objects) {
        if (postKeys.has(obj.key)) total += obj.size ?? 0;
      }
      return total;
    } catch (error) {
      this.logger.warn(`Failed to compute storage usage for org ${organizationId}: ${getErrorMessage(error)}`);
      return 0;
    }
  }

  async deleteByKey(key: string): Promise<void> {
    await this.storage.delete(key);
    // Off the books with the bytes, so the space is given back.
    await this.assetRepository.delete({ storageKey: key }).catch((error) =>
      this.logger.warn(`Deleted ${key} but could not remove its record: ${getErrorMessage(error)}`),
    );
  }

  getFilePath(subdir: string, filename: string): string {
    // Public route: Express decodes %2e%2e and %2F inside params, so "../" can arrive
    // in either part. Each must be one plain segment and the result inside uploads.
    const plain = (part: string) =>
      typeof part === 'string' && part.length > 0 && part !== '.' && part !== '..' && !/[\\/\0]/.test(part);
    if (!plain(subdir) || !plain(filename)) {
      throw new BadRequestException('File not found');
    }
    const root = path.resolve(this.uploadDir);
    const filePath = path.resolve(root, subdir, filename);
    if (!filePath.startsWith(root + path.sep)) {
      throw new BadRequestException('File not found');
    }
    if (!fs.existsSync(filePath)) {
      throw new BadRequestException('File not found');
    }
    return filePath;
  }

  deleteFile(subdir: string, filename: string): void {
    void this.storage.delete(`${subdir}/${filename}`);
  }
}
