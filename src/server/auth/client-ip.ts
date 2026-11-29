import { isIP } from "node:net";

/**
 * The client address for per-client limits (login attempts). Behind Caddy the
 * TCP peer is the proxy, so `X-Forwarded-For` names the client, but only a
 * connection from a trusted proxy (`STEADUM_TRUSTED_PROXY_IPS`) may say so.
 * From any other peer the header is client-controlled and ignored.
 *
 * Next.js does not expose the socket address to route handlers, so the
 * container preloads `deploy/container/peer-address.cjs`, which writes it to
 * `x-steadum-peer-address` (overwriting anything a client sent) and sets
 * `STEADUM_PEER_HEADER=1`. Without that flag the header is not believed and the
 * peer is unknown.
 */

export const PEER_HEADER = "x-steadum-peer-address";

function normalize(address: string): string | null {
  let value = address.trim();
  if (value.toLowerCase().startsWith("::ffff:") && isIP(value.slice(7)) === 4) value = value.slice(7);
  return isIP(value) ? value.toLowerCase() : null;
}

export function parseTrustedProxies(value: string | undefined): Set<string> {
  const set = new Set<string>();
  for (const part of (value ?? "").split(/[\s,]+/)) {
    const address = part ? normalize(part) : null;
    if (address) set.add(address);
  }
  return set;
}

export function resolveClientIp(input: { peer: string | null; forwardedFor: string | null; trusted: ReadonlySet<string> }): string | null {
  const peer = input.peer ? normalize(input.peer) : null;
  if (!peer) return null;
  if (!input.trusted.has(peer) || !input.forwardedFor) return peer;

  // Walk from the nearest hop: skip our own proxies, the first other address is the client.
  const hops = input.forwardedFor.split(",").reverse();
  for (const hop of hops) {
    const address = normalize(hop);
    if (!address) return peer;
    if (!input.trusted.has(address)) return address;
  }
  return peer;
}

export function clientIpOf(request: Request): string | null {
  const peer = process.env.STEADUM_PEER_HEADER === "1" ? request.headers.get(PEER_HEADER) : null;
  return resolveClientIp({
    peer,
    forwardedFor: request.headers.get("x-forwarded-for"),
    trusted: parseTrustedProxies(process.env.STEADUM_TRUSTED_PROXY_IPS),
  });
}
