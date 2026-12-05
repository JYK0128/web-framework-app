import { ApplicationError } from '@pkg/shared/common';

export function createStorageKey(subDir: string, filename: string): string {
  let normalizedSubDir = subDir;
  while (normalizedSubDir.startsWith('/')) normalizedSubDir = normalizedSubDir.slice(1);
  while (normalizedSubDir.endsWith('/')) normalizedSubDir = normalizedSubDir.slice(0, -1);
  const segments = [...(normalizedSubDir ? normalizedSubDir.split('/') : []), filename];
  if (filename.includes('/') || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0'))) {
    throw new ApplicationError({ code: 'BAD_REQUEST', status: 400 });
  }
  return segments.join('/');
}

export function encodeStorageKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}
