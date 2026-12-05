import { isIP } from 'node:net';

/** Resolve a client address only when the direct peer is a configured proxy. */
export function resolveTrustedClientAddress(
  peerAddress: string | undefined,
  forwardedFor: string | null,
  trustedProxyAddresses: readonly string[],
): string | undefined {
  const peer = normalizeIpAddress(peerAddress);
  if (!peer) return undefined;

  const trustedProxies = new Set(trustedProxyAddresses.map(normalizeIpAddress).filter((value): value is string => Boolean(value)));
  if (!trustedProxies.has(peer) || !forwardedFor) return peer;

  const forwardedAddresses = forwardedFor.split(',').map((address) => normalizeIpAddress(address.trim()));
  if (forwardedAddresses.length === 0 || forwardedAddresses.some((address) => !address)) return peer;

  let clientAddress = peer;
  for (let index = forwardedAddresses.length - 1; index >= 0; index -= 1) {
    if (!trustedProxies.has(clientAddress)) return clientAddress;
    clientAddress = forwardedAddresses[index]!;
  }

  return trustedProxies.has(clientAddress) ? peer : clientAddress;
}

function normalizeIpAddress(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const normalized = address.startsWith('::ffff:') && address.includes('.') ? address.slice(7) : address;
  return isIP(normalized) ? normalized : undefined;
}
