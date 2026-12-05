export function splitWebhookText(value: string, maxLength: number): string[] {
  const characters = Array.from(value);
  const chunks: string[] = [];
  for (let offset = 0; offset < characters.length; offset += maxLength) {
    chunks.push(characters.slice(offset, offset + maxLength).join(''));
  }
  return chunks;
}

export function truncateWebhookText(value: string, maxLength: number): string {
  const characters = Array.from(value);
  if (characters.length <= maxLength) return value;
  return `${characters.slice(0, Math.max(0, maxLength - 1)).join('')}…`;
}
