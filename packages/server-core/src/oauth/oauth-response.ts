const MAX_OAUTH_RESPONSE_BYTES = 1_048_576;

export async function readOAuthResponseText(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_OAUTH_RESPONSE_BYTES) {
    await cancelBody(response);
    throw new Error('OAuth provider response exceeded the allowed size');
  }

  if (!response.body) return '';

  let totalBytes = 0;
  const boundedBody = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_OAUTH_RESPONSE_BYTES) {
        throw new Error('OAuth provider response exceeded the allowed size');
      }
      controller.enqueue(chunk);
    },
  }));
  return new Response(boundedBody).text();
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  }
  catch {
    // Preserve the size failure when the provider stream cannot be cancelled.
  }
}
