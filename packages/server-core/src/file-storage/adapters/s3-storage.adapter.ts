import { existsSync } from 'node:fs';

import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromIni } from '@aws-sdk/credential-provider-ini';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { type FileStorageAdapter, type SaveFileResult } from '@pkg/server-core/file-storage';
import { ApplicationError } from '@pkg/shared/common';

import { readStream } from '#file-storage/read-stream';
import { createStorageKey, encodeStorageKey } from '#file-storage/storage-key';

export const S3_FILE_STORAGE_OPTIONS = Symbol('S3_FILE_STORAGE_OPTIONS');
const S3_CONNECTION_TIMEOUT_MILLISECONDS = 5_000;
const S3_REQUEST_TIMEOUT_MILLISECONDS = 15_000;

interface S3StorageOptions {
  bucket: string
  region: string
  endpoint?: string
  awsConfigFile?: string
  awsProfile?: string
}

export interface S3FileStorageOptions {
  bucket?: string
  region?: string
  endpoint?: string
  awsConfigFile?: string
  awsProfile?: string
}

/** S3 설정은 실제 접근 시점에 검증한다. */
@Injectable()
export class S3StorageAdapter implements FileStorageAdapter, OnModuleDestroy {
  readonly name = 's3';
  private client?: S3Client;

  constructor(@Inject(S3_FILE_STORAGE_OPTIONS) private readonly s3Config: S3FileStorageOptions) {}

  onModuleDestroy(): void {
    this.client?.destroy();
    this.client = undefined;
  }

  async saveFile(subDir: string, filename: string, buffer: Buffer, contentType?: string): Promise<SaveFileResult> {
    const config = this.ensureConfig();
    const key = createStorageKey(subDir, filename);

    try {
      await this.createClient(config).send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Body: buffer,
        ...(contentType ? { ContentType: contentType } : {}),
      }));

      return { filePath: key, url: this.getPublicUrl(subDir, filename) };
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'STORAGE_UPLOAD_ERROR', status: 502 });
    }
  }

  async deleteFile(subDir: string, filename: string): Promise<void> {
    const config = this.ensureConfig();
    const key = createStorageKey(subDir, filename);
    try {
      await this.createClient(config).send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'STORAGE_DELETE_ERROR', status: 502 });
    }
  }

  async readFile(subDir: string, filename: string, maxBytes?: number): Promise<Buffer> {
    const config = this.ensureConfig();
    const key = createStorageKey(subDir, filename);

    try {
      const response = await this.createClient(config).send(new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
      }));
      if (maxBytes !== undefined && response.ContentLength !== undefined && response.ContentLength > maxBytes) {
        await response.Body?.transformToWebStream().cancel().catch(() => undefined);
        throw new ApplicationError({ code: 'STORAGE_READ_ERROR', status: 502 });
      }
      if (!response.Body) return Buffer.alloc(0);
      return await readStream(response.Body as AsyncIterable<Uint8Array>, maxBytes);
    }
    catch (error) {
      if (this.isMissingObjectError(error)) {
        throw new ApplicationError({ code: 'STORAGE_FILE_NOT_FOUND', status: 404 });
      }
      throw ApplicationError.from(error, { code: 'STORAGE_READ_ERROR', status: 502 });
    }
  }

  getPublicUrl(subDir: string, filename: string): string {
    const config = this.ensureConfig();
    const key = createStorageKey(subDir, filename);
    if (config.endpoint) {
      const endpoint = new URL(config.endpoint);
      let basePath = endpoint.pathname;
      while (basePath.endsWith('/')) basePath = basePath.slice(0, -1);
      endpoint.pathname = `${basePath}/${encodeURIComponent(config.bucket)}/${encodeStorageKey(key)}`;
      endpoint.search = '';
      endpoint.hash = '';
      return endpoint.toString();
    }

    const region = config.region;
    let host: string;

    if (region === 'us-east-1') {
      host = `${config.bucket}.s3.amazonaws.com`;
    }
    else {
      host = `${config.bucket}.s3.${region}.amazonaws.com`;
    }

    return `https://${host}/${encodeStorageKey(key)}`;
  }

  private isMissingObjectError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;

    const candidate = error as { name?: unknown, Code?: unknown, code?: unknown };
    return candidate.name === 'NoSuchKey' || candidate.Code === 'NoSuchKey' || candidate.code === 'NoSuchKey';
  }

  private ensureConfig(): S3StorageOptions {
    const { bucket, region, awsConfigFile, awsProfile } = this.s3Config;
    if (!bucket || !region) {
      const missing = [
        !bucket && 'AWS_S3_BUCKET',
        !region && 'AWS_S3_REGION',
      ].filter(Boolean);
      throw new ApplicationError({
        code: 'S3_STORAGE_NOT_CONFIGURED',
        message: `S3 access requires: ${missing.join(', ')}`,
        status: 503,
      });
    }

    if (Boolean(awsConfigFile) !== Boolean(awsProfile)) {
      throw new ApplicationError({
        code: 'S3_STORAGE_NOT_CONFIGURED',
        message: 'AWS_CONFIG_FILE and AWS_PROFILE must be configured together.',
        status: 503,
      });
    }

    if (awsConfigFile && !existsSync(awsConfigFile)) {
      throw new ApplicationError({
        code: 'S3_STORAGE_NOT_CONFIGURED',
        message: 'AWS config file does not exist',
        status: 503,
      });
    }

    return { ...this.s3Config, bucket, region };
  }

  private createClient(config: S3StorageOptions): S3Client {
    if (this.client) return this.client;

    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: Boolean(config.endpoint),
      ...(config.awsConfigFile && config.awsProfile
        ? { credentials: fromIni({ profile: config.awsProfile, filepath: config.awsConfigFile }) }
        : {}),
      requestHandler: {
        connectionTimeout: S3_CONNECTION_TIMEOUT_MILLISECONDS,
        requestTimeout: S3_REQUEST_TIMEOUT_MILLISECONDS,
        socketTimeout: S3_REQUEST_TIMEOUT_MILLISECONDS,
      },
    });

    return this.client;
  }
}
