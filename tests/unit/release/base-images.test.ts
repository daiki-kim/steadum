// Base images (SEC-2): every node, caddy and postgres image that production
// builds or runs is pinned as <name>:<exact version tag>@sha256:<index digest>,
// and the Node version is the same in the Dockerfile, package.json engines,
// package-lock.json, .nvmrc and the rehearsal's stand-in image.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const DIGEST = "@sha256:[0-9a-f]{64}";
// Exact version tags only: a floating tag (22-alpine, 2.10-alpine, 17-alpine)
// would let the digest and the tag disagree about what the image is.
const PINNED = {
  node: new RegExp(`^node:(\\d+\\.\\d+\\.\\d+)-alpine${DIGEST}$`),
  caddy: new RegExp(`^caddy:\\d+\\.\\d+\\.\\d+-alpine${DIGEST}$`),
  postgres: new RegExp(`^postgres:\\d+\\.\\d+-alpine${DIGEST}$`),
} as const;

function fromImages(dockerfile: string): string[] {
  return [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]!).filter((image) => image !== "deps");
}

function composeImages(compose: string): Record<string, string> {
  const images: Record<string, string> = {};
  let service = "";
  for (const line of compose.split("\n")) {
    const header = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
    if (header) service = header[1]!;
    const image = /^ {4}image:\s*(.+?)\s*$/.exec(line);
    if (image) images[service] = image[1]!;
  }
  return images;
}

/** The version in a pinned node image reference ("" when it is not one). */
function nodeVersion(image: string): string {
  return PINNED.node.exec(image)?.[1] ?? "";
}

const dockerfileImages = fromImages(read("Dockerfile"));
const rehearsalStub = /cat >"\$work\/legacy-stub\/Dockerfile" <<'STUB'\n([\s\S]*?)\nSTUB/.exec(
  read("deploy/release/rehearsal/rehearsal.sh"),
);
const rehearsalImages = fromImages(rehearsalStub?.[1] ?? "");
const production = composeImages(read("deploy/production/compose.yaml"));

describe("base images are pinned by exact tag and digest", () => {
  it("pins both Dockerfile stages to the same node image", () => {
    expect(dockerfileImages).toHaveLength(2);
    for (const image of dockerfileImages) expect(image).toMatch(PINNED.node);
    expect(new Set(dockerfileImages).size).toBe(1);
  });

  it("pins caddy and postgres in the production compose file", () => {
    expect(production.caddy).toMatch(PINNED.caddy);
    expect(production.db).toMatch(PINNED.postgres);
    // The app image comes from the release (a digest-pinned GHCR reference).
    expect(production.app).toBe("${STEADUM_IMAGE:?immutable image reference required}");
    expect(Object.keys(production).sort()).toEqual(["app", "caddy", "db"]);
  });

  it("builds the rehearsal's stand-in image from the production node image", () => {
    expect(rehearsalImages).toEqual([dockerfileImages[0]]);
  });
});

describe("one Node version everywhere", () => {
  const version = nodeVersion(dockerfileImages[0] ?? "");
  const pkg = JSON.parse(read("package.json")) as { engines: { node: string; npm: string } };
  const lock = JSON.parse(read("package-lock.json")) as {
    packages: Record<string, { engines?: { node: string; npm: string } }>;
  };

  it("matches package.json engines, package-lock.json and .nvmrc", () => {
    expect(version).not.toBe("");
    expect(pkg.engines.node).toBe(version);
    expect(lock.packages[""]?.engines).toEqual(pkg.engines);
    expect(read(".nvmrc").trim()).toBe(version);
  });

  it("is a Node 22 LTS release newer than the one SEC-2 replaced", () => {
    const [major, minor] = version.split(".").map(Number);
    expect(major).toBe(22);
    expect(minor).toBeGreaterThan(14);
  });
});
