import { Injectable, type PipeTransform } from '@nestjs/common';

import { isSensitiveField } from './sensitive-field';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function trimValue<T>(value: T, preserveWhitespace = false): T {
  if (typeof value === 'string') {
    return (preserveWhitespace ? value : value.trim()) as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => trimValue(item, preserveWhitespace)) as unknown as T;
  }

  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      result[key] = trimValue(val, preserveWhitespace || isSensitiveField(key));
    }
    return result as T;
  }

  return value;
}

@Injectable()
export class TrimStringPipe implements PipeTransform {
  transform<T>(value: T): T {
    return trimValue(value);
  }
}
