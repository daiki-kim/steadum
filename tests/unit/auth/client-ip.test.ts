import { describe, expect, it } from "vitest";

import { parseTrustedProxies, resolveClientIp } from "@/server/auth/client-ip";

const trusted = parseTrustedProxies("172.30.0.2");

describe("resolveClientIp", () => {
  it("uses X-Forwarded-For when the connection comes from a trusted proxy", () => {
    expect(resolveClientIp({ peer: "172.30.0.2", forwardedFor: "203.0.113.7", trusted })).toBe("203.0.113.7");
  });

  it("treats an IPv4-mapped IPv6 peer as the same address", () => {
    expect(resolveClientIp({ peer: "::ffff:172.30.0.2", forwardedFor: "203.0.113.7", trusted })).toBe("203.0.113.7");
  });

  it("ignores X-Forwarded-For from a peer that is not trusted", () => {
    expect(resolveClientIp({ peer: "198.51.100.9", forwardedFor: "203.0.113.7", trusted })).toBe("198.51.100.9");
  });

  it("ignores X-Forwarded-For when no proxy is trusted", () => {
    expect(resolveClientIp({ peer: "172.30.0.2", forwardedFor: "203.0.113.7", trusted: parseTrustedProxies(undefined) })).toBe(
      "172.30.0.2",
    );
  });

  it("takes the right-most untrusted hop, so a client-supplied prefix cannot choose the address", () => {
    expect(resolveClientIp({ peer: "172.30.0.2", forwardedFor: "1.2.3.4, 203.0.113.7", trusted })).toBe("203.0.113.7");
  });

  it("falls back to the peer when X-Forwarded-For is missing or not an address", () => {
    expect(resolveClientIp({ peer: "172.30.0.2", forwardedFor: null, trusted })).toBe("172.30.0.2");
    expect(resolveClientIp({ peer: "172.30.0.2", forwardedFor: "not-an-ip", trusted })).toBe("172.30.0.2");
  });

  it("returns null when the peer is unknown, whatever X-Forwarded-For says", () => {
    expect(resolveClientIp({ peer: null, forwardedFor: "203.0.113.7", trusted })).toBeNull();
  });

  it("parses a comma- or space-separated list and drops invalid entries", () => {
    expect([...parseTrustedProxies(" 172.30.0.2, ::1 bogus ")]).toEqual(["172.30.0.2", "::1"]);
  });
});
