export function isSensitiveField(key: string): boolean {
  return /(?:password|secret|token|key)$/iu.test(key);
}
