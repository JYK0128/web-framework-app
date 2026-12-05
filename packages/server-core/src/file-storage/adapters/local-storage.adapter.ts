import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import { Inject, Injectable } from '@nestjs/common';
import { type FileStorageAdapter, type SaveFileResult } from '@pkg/server-core/file-storage';
import { ApplicationError } from '@pkg/shared/common';

import { readStream } from '#file-storage/read-stream';
import { createStorageKey, encodeStorageKey } from '#file-storage/storage-key';

export const LOCAL_FILE_STORAGE_OPTIONS = Symbol('LOCAL_FILE_STORAGE_OPTIONS');

export interface LocalFileStorageOptions { localDirectory: string, publicUrlPrefix: string }

@Injectable()
export class LocalStorageAdapter implements FileStorageAdapter {
  readonly name = 'local';
  private readonly baseDir: string;

  constructor(@Inject(LOCAL_FILE_STORAGE_OPTIONS) options: LocalFileStorageOptions) {
    this.baseDir = resolve(process.cwd(), options.localDirectory);
    this.publicUrlPrefix = options.publicUrlPrefix;
  }

  private readonly publicUrlPrefix: string;

  async saveFile(subDir: string, filename: string, buffer: Buffer, _contentType?: string): Promise<SaveFileResult> {
    const key = createStorageKey(subDir, filename);
    const filePath = this.resolveFilePath(key);
    const targetDir = dirname(filePath);
    try {
      await mkdir(targetDir, { recursive: true });
      await writeFile(filePath, buffer, { flag: 'w', mode: 0o644 });
    }
    catch (error) {
      throw ApplicationError.from(error, { code: 'STORAGE_UPLOAD_ERROR', status: 502 });
    }
    return { filePath, url: this.getPublicUrl(subDir, filename) };
  }

  async deleteFile(subDir: string, filename: string): Promise<void> {
    try {
      await unlink(this.resolveFilePath(createStorageKey(subDir, filename)));
    }
    catch (error) {
      if (isMissingFileError(error)) return;
      throw ApplicationError.from(error, { code: 'STORAGE_DELETE_ERROR', status: 502 });
    }
  }

  async readFile(subDir: string, filename: string, maxBytes?: number): Promise<Buffer> {
    try {
      return await readStream(createReadStream(this.resolveFilePath(createStorageKey(subDir, filename))), maxBytes);
    }
    catch (error) {
      if (isMissingFileError(error)) throw new ApplicationError({ code: 'STORAGE_FILE_NOT_FOUND', status: 404 });
      throw ApplicationError.from(error, { code: 'STORAGE_READ_ERROR', status: 502 });
    }
  }

  getPublicUrl(subDir: string, filename: string): string {
    const prefix = trimTrailingSlashes(this.publicUrlPrefix);
    return `${prefix}/${encodeStorageKey(createStorageKey(subDir, filename))}`;
  }

  private resolveFilePath(key: string): string {
    const filePath = resolve(this.baseDir, key);
    const relativePath = relative(this.baseDir, filePath);
    if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
      throw new ApplicationError({ code: 'BAD_REQUEST', status: 400 });
    }
    return filePath;
  }
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}
