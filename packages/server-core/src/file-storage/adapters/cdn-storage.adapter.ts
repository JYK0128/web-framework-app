import { Inject, Injectable } from '@nestjs/common';
import { type FileStorageAdapter, type SaveFileResult } from '@pkg/server-core/file-storage';
import { ApplicationError } from '@pkg/shared/common';

import { readStream } from '#file-storage/read-stream';
import { createStorageKey, encodeStorageKey } from '#file-storage/storage-key';

export const CDN_FILE_STORAGE_OPTIONS = Symbol('CDN_FILE_STORAGE_OPTIONS');
const CDN_READ_TIMEOUT_MILLISECONDS = 5_000;

export interface CdnFileStorageOptions { baseUrl?: string }

@Injectable()
export class CDNStorageAdapter implements FileStorageAdapter {
  readonly name = 'cdn';

  constructor(@Inject(CDN_FILE_STORAGE_OPTIONS) private readonly options: CdnFileStorageOptions) {}

  async saveFile(_subDir: string, _filename: string, _buffer: Buffer, _contentType?: string): Promise<SaveFileResult> {
    throw this.unsupportedOperation();
  }

  async deleteFile(_subDir: string, _filename: string): Promise<void> {
    throw this.unsupportedOperation();
  }

  async readFile(subDir: string, filename: string, maxBytes?: number): Promise<Buffer> {
    try {
      const response = await fetch(this.getPublicUrl(subDir, filename), {
        redirect: 'error',
        signal: AbortSignal.timeout(CDN_READ_TIMEOUT_MILLISECONDS),
      });
      if (response.status === 404) {
        throw new ApplicationError({ code: 'STORAGE_FILE_NOT_FOUND', status: 404 });
      }
      if (!response.ok) {
        throw new ApplicationError({ code: 'STORAGE_READ_ERROR', status: 502 });
      }

      if (maxBytes !== undefined && response.headers.get('content-length')) {
        const contentLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          await response.body?.cancel().catch(() => undefined);
          throw new ApplicationError({ code: 'STORAGE_READ_ERROR', status: 502 });
        }
      }
      return response.body ? await readStream(response.body, maxBytes) : Buffer.alloc(0);
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'STORAGE_READ_ERROR', status: 502 });
    }
  }

  getPublicUrl(subDir: string, filename: string): string {
    const baseUrl = this.getBaseUrl();
    return new URL(encodeStorageKey(createStorageKey(subDir, filename)), baseUrl).toString();
  }

  private getBaseUrl(): URL {
    if (!this.options.baseUrl) {
      throw new ApplicationError({ code: 'CDN_NOT_CONFIGURED', status: 503 });
    }

    return new URL(this.options.baseUrl.endsWith('/') ? this.options.baseUrl : `${this.options.baseUrl}/`);
  }

  private unsupportedOperation(): ApplicationError {
    return new ApplicationError({
      code: 'STORAGE_OPERATION_NOT_SUPPORTED',
      status: 501,
      params: { adapter: this.name },
    });
  }
}
