import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";
import type { LookupFunction } from "node:net";

const ipv4Blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10],
  ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) ipv4Blocked.addSubnet(address, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const ipv6Blocked = new BlockList();
for (const [address, bits] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) ipv6Blocked.addSubnet(address, bits, "ipv6");

export function isPublicIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !ipv4Blocked.check(address, "ipv4");
  // Only global unicast. In particular, mapped IPv4, local, multicast,
  // translation prefixes and zone-qualified addresses cannot pass.
  return family === 6 && !address.includes("%") &&
    globalV6.check(address, "ipv6") && !ipv6Blocked.check(address, "ipv6");
}

type Address = {address: string; family: number};
type Resolver = (hostname: string) => Promise<Address[]>;
const normalizedHost = (hostname: string) =>
  hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/u, "");

export async function resolvePublicUrl(
  url: URL, resolve: Resolver = hostname => lookup(hostname, { all: true, verbatim: true }),
): Promise<{hostname: string; addresses: Address[]}> {
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Apenas URLs HTTP ou HTTPS são permitidos.");
  if (url.username || url.password) throw new Error("URLs com utilizador ou palavra-passe não são permitidos.");
  const hostname = normalizedHost(url.hostname);
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname === "local" || hostname.endsWith(".local")) throw new Error("Endereços locais não são permitidos.");
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await resolve(hostname);
  if (!addresses.length || addresses.some(a => isIP(a.address) !== a.family || !isPublicIp(a.address))) {
    throw new Error("O endereço resolve para uma rede privada ou reservada.");
  }
  return { hostname, addresses: addresses.map(a => ({ ...a })) };
}

export function pinnedLookup(target: Awaited<ReturnType<typeof resolvePublicUrl>>): LookupFunction {
  const hostname = target.hostname;
  const snapshot = target.addresses.map(a => ({ ...a }));
  return (host, options, callback) => {
    const records = snapshot.filter(a => !options.family || a.family === options.family);
    if (normalizedHost(host) !== hostname || !records.length) {
      callback(Object.assign(new Error("O destino não foi autorizado."), { code: "ENOTFOUND" }), "", 0);
    } else if (options.all) {
      callback(null, records.map(a => ({ ...a })));
    } else {
      callback(null, records[0]!.address, records[0]!.family);
    }
  };
}

export async function publicPageAgent(url: URL): Promise<Agent> {
  const target = await resolvePublicUrl(url);
  // Retain original origin, Host and TLS SNI/certificate verification. All
  // connections for this hop use the checked DNS snapshot, not a second lookup.
  return new Agent({ connect: { lookup: pinnedLookup(target) } });
}
