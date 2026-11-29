import { spawn } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const HOOK = path.join(ROOT, "deploy/container/peer-address.cjs");

// A tiny HTTP server with the hook preloaded, as the container runs server.js.
const SERVER = `
const http = require("node:http");
const server = http.createServer((req, res) => {
  res.end(JSON.stringify({ peer: req.headers["x-steadum-peer-address"] ?? null, flag: process.env.STEADUM_PEER_HEADER ?? null }));
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

describe("deploy/container/peer-address.cjs", () => {
  it("overwrites any client-sent peer header with the socket address and flags itself as installed", { timeout: 30_000 }, async () => {
    const child = spawn(process.execPath, ["--require", HOOK, "-e", SERVER], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      const port = await new Promise<string>((resolve) => child.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().trim())));
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { "x-steadum-peer-address": "6.6.6.6" } });
      const body = (await res.json()) as { peer: string; flag: string };
      expect(body.flag).toBe("1");
      expect(body.peer).toMatch(/^(127\.0\.0\.1|::ffff:127\.0\.0\.1)$/);
    } finally {
      child.kill();
    }
  });
});
