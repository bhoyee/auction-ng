import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { imageRules } from '@auction-ng/shared';
import { LocalImageStore } from './local-image-store';
import { publicKey } from './public-image-key';

export interface ImageStore {
  writePrivate?(key: string, body: Buffer): Promise<void>;
  /** Removes a private file; a missing file is not an error. */
  deletePrivate?(key: string): Promise<void>;
  /** Streams a large private file from disk (report exports). */
  writePrivateFile?(key: string, filePath: string): Promise<void>;
  /** Opens a private file of any size for streaming (report exports). */
  openPrivate?(key: string): Promise<{ body: Readable; size: number }>;
  presign(
    key: string,
    contentType: string,
    size: number,
    sha256: string,
    expiresIn: number,
  ): Promise<string>;
  read(key: string): Promise<Buffer>;
  /**
   * Reads back a public photo this store wrote, by its public address, so the
   * API can make a link-preview picture. Null when the address is not ours.
   */
  readPublic?(url: string): Promise<Buffer | null>;
  write(key: string, body: Buffer): Promise<string>;
}
export interface R2Options {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  uploadBucket: string;
  publicBucket: string;
  publicUrl: string;
}
export class R2ImageStore implements ImageStore {
  private readonly client: S3Client;
  private readonly origin: string;
  constructor(private readonly options: R2Options) {
    const url = new URL(options.publicUrl);
    if (
      !/^[a-f0-9]{32}$/.test(options.accountId) ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/' ||
      options.uploadBucket === options.publicBucket ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(options.uploadBucket) ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(options.publicBucket)
    )
      throw new Error(
        'Configure separate private/public R2 buckets and an HTTPS CDN origin.',
      );
    this.origin = url.origin;
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${options.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  async presign(
    key: string,
    contentType: string,
    size: number,
    sha256: string,
    expiresIn: number,
  ) {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.options.uploadBucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
        // R2 does not support full-object SHA256 checksum mode. Bind the
        // accepted digest as signed metadata; completion hashes the bytes.
        Metadata: { sha256 },
      }),
      {
        expiresIn,
        signableHeaders: new Set(['content-type', 'content-length']),
        unhoistableHeaders: new Set(['x-amz-meta-sha256']),
      },
    );
  }
  async readPublic(url: string) {
    const key = publicKey(url, this.origin);
    if (!key) return null;
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.publicBucket, Key: key }),
      { abortSignal: AbortSignal.timeout(15000) },
    );
    if (
      !object.Body ||
      !object.ContentLength ||
      object.ContentLength > imageRules.maxUploadBytes
    )
      return null;
    const bytes = await object.Body.transformToByteArray();
    return bytes.length > imageRules.maxUploadBytes ? null : Buffer.from(bytes);
  }
  async read(key: string) {
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.uploadBucket, Key: key }),
      { abortSignal: AbortSignal.timeout(15000) },
    );
    if (
      !object.Body ||
      !object.ContentLength ||
      object.ContentLength > imageRules.maxUploadBytes
    )
      throw new Error('Invalid upload size.');
    const bytes = await object.Body.transformToByteArray();
    if (bytes.length > imageRules.maxUploadBytes)
      throw new Error('Invalid upload size.');
    return Buffer.from(bytes);
  }
  async writePrivate(key: string, body: Buffer) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.uploadBucket,
        Key: key,
        Body: body,
        ContentType: 'application/octet-stream',
        CacheControl: 'no-store',
      }),
      { abortSignal: AbortSignal.timeout(10000) },
    );
  }
  async writePrivateFile(key: string, filePath: string) {
    const { size } = await stat(filePath);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.uploadBucket,
        Key: key,
        Body: createReadStream(filePath),
        ContentLength: size,
        ContentType: 'application/octet-stream',
        CacheControl: 'no-store',
      }),
      // A million-row export is a few hundred megabytes.
      { abortSignal: AbortSignal.timeout(600000) },
    );
  }
  async openPrivate(key: string) {
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.uploadBucket, Key: key }),
      { abortSignal: AbortSignal.timeout(600000) },
    );
    if (!object.Body || object.ContentLength === undefined)
      throw new Error('Missing file.');
    const body = object.Body;
    return {
      body:
        body instanceof Readable
          ? body
          : Readable.fromWeb(
              body.transformToWebStream() as Parameters<
                typeof Readable.fromWeb
              >[0],
            ),
      size: object.ContentLength,
    };
  }
  async deletePrivate(key: string) {
    // S3 and R2 answer a missing key with success too.
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.options.uploadBucket, Key: key }),
      { abortSignal: AbortSignal.timeout(10000) },
    );
  }
  async write(key: string, body: Buffer) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.publicBucket,
        Key: key,
        Body: body,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      }),
      { abortSignal: AbortSignal.timeout(15000) },
    );
    return `${this.origin}/${key}`;
  }
}
export function configuredImageStore(): ImageStore | undefined {
  if (!process.env.R2_ACCOUNT_ID) {
    // Development without R2: photos go to a folder on this computer.
    const dir = process.env.LOCAL_IMAGE_DIR;
    if (!dir) return undefined;
    if (process.env.NODE_ENV === 'production')
      throw new Error('LOCAL_IMAGE_DIR is for development only; set R2.');
    return new LocalImageStore(
      dir,
      (
        process.env.LOCAL_IMAGE_PUBLIC_URL ||
        process.env.NEXT_PUBLIC_API_URL ||
        'http://localhost:4000'
      ).replace(/\/+$/, ''),
    );
  }
  const names = [
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_UPLOAD_BUCKET',
    'R2_PUBLIC_BUCKET',
    'R2_PUBLIC_URL',
  ] as const;
  if (names.some((name) => !process.env[name]))
    throw new Error('Complete all R2 image settings.');
  return new R2ImageStore({
    accountId: process.env.R2_ACCOUNT_ID,
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
    uploadBucket: process.env.R2_UPLOAD_BUCKET ?? '',
    publicBucket: process.env.R2_PUBLIC_BUCKET ?? '',
    publicUrl: process.env.R2_PUBLIC_URL ?? '',
  });
}
