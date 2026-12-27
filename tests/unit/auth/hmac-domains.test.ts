import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { derivedKey, HMAC_DOMAINS } from "@/server/auth/hmac-domains";
import { issueReauthToken } from "@/server/auth/reauth";
import { hashSessionTokenWith } from "@/server/auth/session-token";

const SECRET = "s".repeat(32);

describe("HMAC_DOMAINS (GAP-6)", () => {
  it("are distinct, and none is the start of another, so a MAC for one use never verifies as another", () => {
    const prefixes = Object.values(HMAC_DOMAINS);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const a of prefixes) {
      for (const b of prefixes) {
        if (a !== b) expect(b.startsWith(a), `${b} starts with ${a}`).toBe(false);
      }
    }
  });

  it("derive a key of the nonce's own: not the secret, stable, and different for another secret", () => {
    const key = derivedKey(SECRET, "reauthNonce");
    expect(key).toHaveLength(32);
    expect(key.equals(Buffer.from(SECRET))).toBe(false);
    expect(derivedKey(SECRET, "reauthNonce").equals(key)).toBe(true);
    expect(derivedKey("t".repeat(32), "reauthNonce").equals(key)).toBe(false);
    // SEC-6: the login nonce has a key of its own too.
    expect(derivedKey(SECRET, "loginNonce").equals(key)).toBe(false);
    // INV-2: and so does the invite token's hash.
    expect(derivedKey(SECRET, "inviteToken").equals(key)).toBe(false);
    expect(derivedKey(SECRET, "inviteToken").equals(derivedKey(SECRET, "loginNonce"))).toBe(false);
  });

  it("are used by every MAC in src (each file that makes one names its domain)", () => {
    // Tracked files only (lessons): the files that call createHmac.
    const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.tsx?$/.test(file) && readFileSync(file, "utf8").includes("createHmac("));
    // The detector finds the known ones (so it cannot pass by finding nothing).
    expect(files).toEqual(expect.arrayContaining(["src/server/auth/session-token.ts", "src/server/auth/reauth.ts", "src/server/auth/reauth-nonce.ts", "src/server/auth/login-nonce.ts", "src/server/auth/invite-token.ts"]));
    for (const file of files) expect(readFileSync(file, "utf8"), file).toMatch(/HMAC_DOMAINS\.\w+/);
  });
});

describe("the MACs already in use stay what they were (GAP-6)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Changing their key or prefix would end every session and every live withdrawal token at once.
  // The expected values were computed independently: HMAC-SHA256(secret, "<prefix><data>").
  it("keeps the session token hash", () => {
    expect(hashSessionTokenWith(SECRET, "token-abc")).toBe("3ebae477695835e45e564c70e0ac599a5405192c3906c4d7a69e833af807b74d");
  });

  it("keeps the withdrawal re-authentication token", () => {
    vi.stubEnv("SESSION_SECRET", SECRET);
    const { token } = issueReauthToken({
      userId: "00000000-0000-4000-8000-000000000001",
      sessionId: "00000000-0000-4000-8000-000000000002",
      now: 1_767_225_600_000,
    });
    expect(token).toBe(
      "eyJ1aWQiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEiLCJzaWQiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDIiLCJleHAiOjE3NjcyMjU5MDB9.1J5fLVttXmcbQt8aIotL0cB66q2th9Cuc-WuxSGFQ-Y",
    );
  });
});
