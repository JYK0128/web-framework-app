import type { Type } from '@nestjs/common';

export interface SaveFileResult { filePath: string, url?: string }

export interface FileStorageAdapter {
  readonly name: string
  saveFile(subDir: string, filename: string, buffer: Buffer, contentType?: string): Promise<SaveFileResult>
  deleteFile(subDir: string, filename: string): Promise<void>
  readFile(subDir: string, filename: string, maxBytes?: number): Promise<Buffer>
  getPublicUrl(subDir: string, filename: string): string
}

export interface FileStorageModuleOptions {
  [name: string]: Type<FileStorageAdapter>
}
