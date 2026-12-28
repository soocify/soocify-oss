/**
 * Where uploaded media lives.
 *
 * Social platforms do not accept file uploads for every post type — Facebook video,
 * Pinterest, TikTok and Google Business all take a URL and fetch the bytes themselves.
 * That makes the storage location a publishing concern, not just a hosting one: a URL on
 * localhost or behind auth fails with "Unable to fetch video file from URL".
 *
 * Cloudflare R2 is used when configured (S3-compatible, so the AWS SDK talks to it
 * directly), and the local disk otherwise so development needs no cloud account.
 */
export interface StoredMedia {
  url: string;
  key: string;
  type: 'image' | 'video' | 'document';
  size: number;
  mimeType: string;
  originalName: string;
}

export interface MediaObject {
  key: string;
  size?: number;
  lastModified?: Date;
}

/** A URL the client may PUT bytes to directly, and where they will land. */
export interface PresignedUpload {
  /** The URL to PUT to. Expires — see `expiresInSeconds`. */
  uploadUrl: string;
  /** The storage key the bytes will occupy, to be handed back on confirm. */
  key: string;
  /** Where the object will be readable once the PUT completes. */
  publicUrl: string;
  expiresInSeconds: number;
  /** Headers the client must send with the PUT for the signature to match. */
  headers: Record<string, string>;
}

export interface MediaStorage {
  readonly name: 'r2' | 'local';
  /** True when platforms can fetch from this storage over the public internet. */
  readonly isPubliclyReachable: boolean;
  save(key: string, body: Buffer, mimeType: string): Promise<string>;
  delete(key: string): Promise<void>;
  /** Every stored object, for the orphan sweep. */
  list(): Promise<MediaObject[]>;
  /** Recover the storage key from a URL this storage produced, or null. */
  keyFromUrl(url: string): string | null;
  /**
   * A URL the client can upload to directly, bypassing this server.
   *
   * Null when the backing store cannot offer one. Local disk cannot: there is no
   * signable endpoint in front of it, and inventing one would mean reimplementing
   * an upload endpoint with none of multer's protections.
   */
  presignUpload?(
    key: string,
    mimeType: string,
    expiresInSeconds: number,
    /** When given, the exact byte count is signed: R2 refuses a PUT of any other size. */
    contentLength?: number,
  ): Promise<PresignedUpload | null>;
  /** Whether an object actually exists, and how big it is. */
  head?(key: string): Promise<{ size: number; mimeType: string | null } | null>;
}
