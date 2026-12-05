import { lookup } from 'node:dns';

/* eslint-disable sonarjs/no-hardcoded-ip -- These are the reserved address ranges the OAuth DNS guard must reject. */

interface LookupOptions {
  all?: boolean
  family?: number
  hints?: number
  verbatim?: boolean
}

interface LookupAddress {
  address: string
  family: 4 | 6
}

interface DnsLookupAddress {
  address: string
  family: number
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: LookupAddress | LookupAddress[]) => void;

const NON_PUBLIC_IPV4_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const;

export function lookupPublicHost(hostname: string, options: object, callback: LookupCallback): void {
  const lookupOptions = options as LookupOptions;
  lookup(hostname, { ...lookupOptions, all: true }, (error, result: string | DnsLookupAddress[], family?: number) => {
    if (error) {
      callback(error, []);
      return;
    }
    const addresses: LookupAddress[] = (typeof result === 'string' ? [{ address: result, family: family ?? 0 }] : result)
      .map(({ address, family: addressFamily }) => ({ address, family: addressFamily === 6 ? 6 : 4 }));
    if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
      const blocked = Object.assign(new Error('OAuth provider resolved to a non-public address'), { code: 'EACCES' });
      callback(blocked, []);
      return;
    }
    if (lookupOptions.all) {
      callback(null, addresses);
      return;
    }
    const preferredFamily = lookupOptions.family;
    const address = (preferredFamily ? addresses.find((entry) => entry.family === preferredFamily) : undefined) ?? addresses[0];
    if (!address) {
      callback(Object.assign(new Error('OAuth provider did not resolve to a public address'), { code: 'EACCES' }), []);
      return;
    }
    callback(null, address);
  });
}

export function isPublicAddress(address: string): boolean {
  const ipv4 = parseIPv4(address);
  if (ipv4 !== undefined) {
    return !NON_PUBLIC_IPV4_RANGES.some(([range, prefix]) => isWithinIPv4Range(ipv4, range, prefix));
  }

  const ipv6 = parseIPv6(address);
  if (ipv6 === undefined) return false;
  // Global unicast is 2000::/3. Exclude special-use, documentation, and transition ranges.
  return ipv6 >= 0x20000000000000000000000000000000n
    && ipv6 <= 0x3fffffffffffffffffffffffffffffffn
    // NAT64 can translate an apparently public IPv6 destination into a private IPv4 address.
    && !isWithinIPv6Range(ipv6, '64:ff9b::', 96)
    && !isWithinIPv6Range(ipv6, '64:ff9b:1::', 48)
    // Discard-only, dummy, and segment-routing address blocks are not public OAuth targets.
    && !isWithinIPv6Range(ipv6, '100::', 64)
    && !isWithinIPv6Range(ipv6, '100:0:0:1::', 64)
    && !isWithinIPv6Range(ipv6, '5f00::', 16)
    && !isWithinIPv6Range(ipv6, '2001:0000::', 23)
    && !isWithinIPv6Range(ipv6, '2001:0020::', 28)
    && !isWithinIPv6Range(ipv6, '2001:db8::', 32)
    && !isWithinIPv6Range(ipv6, '2002::', 16)
    && !isWithinIPv6Range(ipv6, '3fff::', 20);
}

function parseIPv4(address: string): number | undefined {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/u.test(part) || Number(part) > 255)) return undefined;
  return parts.reduce((result, part) => (result * 256) + Number(part), 0);
}

function isWithinIPv4Range(address: number, range: string, prefix: number): boolean {
  const start = parseIPv4(range);
  if (start === undefined) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (address & mask) === (start & mask);
}

function parseIPv6(address: string): bigint | undefined {
  const normalized = address.toLowerCase().split('%')[0];
  if (!normalized || normalized.includes('.')) return undefined;
  const halves = normalized.split('::');
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  if (halves.length === 2 && left.length + right.length >= 8) return undefined;
  const groups: string[] = halves.length === 1
    ? left
    : [...left, ...Array.from({ length: 8 - left.length - right.length }, () => '0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[\da-f]{1,4}$/u.test(group))) return undefined;
  return groups.reduce((result, group) => (result << 16n) | BigInt(`0x${group}`), 0n);
}

function isWithinIPv6Range(address: bigint, range: string, prefix: number): boolean {
  const start = parseIPv6(range);
  if (start === undefined) return false;
  const mask = ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
  return (address & mask) === (start & mask);
}
