import { Logger } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { MediaObject, MediaStorage, PresignedUpload } from './media-storage';

/**
 * Cloudflare R2, addressed through its S3-compatible API.
 *
 * Objects are written without an ACL — R2 has no per-object ACLs. Public reads come from
 * the bucket's r2.dev domain or a custom domain, which is what R2_PUBLIC_URL points at.
 * Without that public binding the platforms cannot fetch the file, so the value is
 * required rather than derived.
 */
export class R2Storage implements MediaStorage {
  readonly name = 'r2' as const;
  readonly isPubliclyReachable = true;

  private readonly logger = new Logger(R2Storage.name);
  private readonly client: S3Client;

  constructor(
    accountId: string,
    accessKeyId: string,
    secretAccessKey: string,
    private readonly bucket: string,
    private readonly publicUrl: string,
  ) {
    // A custom domain is easy to paste without a scheme, and the result is a URL the
    // platforms cannot fetch — so normalise rather than hand out a broken address.
    // R2 public buckets are HTTPS-only, which makes the scheme unambiguous.
    const trimmed = publicUrl.trim().replace(/\/+$/, '');
    this.publicUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  async save(key: string, body: Buffer, mimeType: string): Promise<string> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: mimeType,
        // Platforms stream the file when they fetch it; without this they receive an
        // attachment disposition from some CDN configurations.
        ContentDisposition: 'inline',
      }),
    );

    return `${this.publicUrl}/${key}`;
  }

  /**
   * A URL the client PUTs the bytes to directly.
   *
   * This is what makes a large upload from a phone survivable. Routing a 100MB
   * video through this server means holding the whole request open across a
   * cellular connection that will drop, and paying for the bytes twice — once
   * inbound, once out to R2.
   *
   * ContentType is part of the signature, so the client must send exactly the
   * type it declared here. That is deliberate: it stops a caller presigning for
   * an image and then storing an executable at the same key.
   */
  async presignUpload(
    key: string,
    mimeType: string,
    expiresInSeconds: number,
    contentLength?: number,
  ): Promise<PresignedUpload> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mimeType,
      ContentDisposition: 'inline',
      // Signed, so the declared size is the only size R2 will accept: a client cannot
      // ask for a URL for a 1MB file and then PUT 5GB to it. The browser sets the
      // Content-Length header itself from the body.
      ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
    });

    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds,
      ...(contentLength !== undefined ? { signableHeaders: new Set(['content-length']) } : {}),
    });

    return {
      uploadUrl,
      key,
      publicUrl: `${this.publicUrl}/${key}`,
      expiresInSeconds,
      // Both are signed, so both must be sent back verbatim or R2 rejects the PUT.
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': 'inline',
      },
    };
  }

  /**
   * Confirm an object landed, and how big it is.
   *
   * The server never sees the bytes of a presigned upload, so this is the only
   * way to know the client actually completed it rather than just asking for a
   * URL. A media row written without this check can point at nothing.
   */
  async head(key: string): Promise<{ size: number; mimeType: string | null } | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: result.ContentLength ?? 0,
        mimeType: result.ContentType ?? null,
      };
    } catch {
      // A missing object is the expected answer here, not an error worth raising.
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    this.logger.log(`Deleted ${key}`);
  }

  async list(): Promise<MediaObject[]> {
    const objects: MediaObject[] = [];
    let continuationToken: string | undefined;

    // R2 pages at 1000 keys; the sweep needs all of them to tell orphans from the rest.
    do {
      const response = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          ContinuationToken: continuationToken,
        }),
      );

      for (const object of response.Contents || []) {
        if (object.Key) {
          objects.push({ key: object.Key, size: object.Size ?? 0, lastModified: object.LastModified });
        }
      }

      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken);

    return objects;
  }

  keyFromUrl(url: string): string | null {
    if (!url.startsWith(`${this.publicUrl}/`)) {
      return null;
    }
    // Strip any query string a CDN may have appended.
    return decodeURIComponent(url.slice(this.publicUrl.length + 1).split('?')[0]);
  }
}
