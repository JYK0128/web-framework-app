import { ApplicationError } from '@pkg/shared/common';

export async function readStream(stream: AsyncIterable<Uint8Array>, maxBytes?: number): Promise<Buffer> {
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
    throw new RangeError('maxBytes must be a non-negative safe integer');
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of stream) {
    totalBytes += chunk.byteLength;
    if (maxBytes !== undefined && totalBytes > maxBytes) {
      throw new ApplicationError({ code: 'STORAGE_READ_ERROR', status: 502 });
    }
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks, totalBytes);
}
