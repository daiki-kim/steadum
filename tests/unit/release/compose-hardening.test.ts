// SEC-3: container hardening and the database roles of the production
// stack, read from the effective configuration `docker compose config`
// renders (anchors and interpolation resolved), not from the file's text.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));

type Service = {
  security_opt?: string[];
  cap_drop?: string[];
  cap_add?: string[];
  read_only?: boolean;
  tmpfs?: string[];
  mem_limit?: number | string;
  pids_limit?: number;
  logging?: { driver?: string; options?: Record<string, string> };
  environment?: Record<string, string>;
};

const ENV = {
  STEADUM_IMAGE: `example/steadum@sha256:${"a".repeat(64)}`,
  RELEASE_SHA: "b".repeat(40),
  ACME_EMAIL: "ops@example.invalid",
  STEADUM_DOMAIN: "steadum.example.invalid",
  POSTGRES_PASSWORD: "superuser-secret",
  POSTGRES_APP_PASSWORD: "c".repeat(64),
  STEADUM_ALLOWED_EMAILS: "owner@example.invalid",
  GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com",
  SESSION_SECRET: "d".repeat(64),
};

function config(env: Record<string, string>): { services: Record<string, Service> } {
  const out = execFileSync(
    "docker",
    ["compose", "-f", path.join(root, "deploy/production/compose.yaml"), "--env-file", "/dev/null", "config", "--format", "json"],
    { env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return JSON.parse(out) as { services: Record<string, Service> };
}

const { services } = config(ENV);

describe("production containers are hardened", () => {
  it("has exactly caddy, app and db", () => {
    expect(Object.keys(services).sort()).toEqual(["app", "caddy", "db"]);
  });

  it.each(["caddy", "app", "db"])("%s: no-new-privileges, cap_drop ALL, limits, rotated logs", (name) => {
    const service = services[name]!;
    expect(service.security_opt).toContain("no-new-privileges:true");
    expect(service.cap_drop).toEqual(["ALL"]);
    expect(Number(service.mem_limit)).toBeGreaterThan(0);
    expect(service.pids_limit).toBeGreaterThan(0);
    expect(service.logging).toEqual({ driver: "json-file", options: { "max-size": "10m", "max-file": "5" } });
  });

  it("app: no capabilities, read-only root, tmpfs only for /tmp and the Next cache", () => {
    const app = services.app!;
    expect(app.cap_add ?? []).toEqual([]);
    expect(app.read_only).toBe(true);
    expect((app.tmpfs ?? []).map((entry) => entry.split(":")[0]).sort()).toEqual(["/app/.next/cache", "/tmp"]);
    // The cache is owned by the image's `node` user, so the server can write it.
    expect(app.tmpfs!.find((entry) => entry.startsWith("/app/.next/cache:"))).toMatch(/uid=1000,gid=1000/);
  });

  it("caddy keeps only NET_BIND_SERVICE", () => {
    expect(services.caddy!.cap_add).toEqual(["NET_BIND_SERVICE"]);
  });

  it("db keeps only what its entrypoint needs to switch to the postgres user", () => {
    expect([...(services.db!.cap_add ?? [])].sort()).toEqual(["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"]);
  });

  it("all limits fit the 2 GB host", () => {
    const total = Object.values(services).reduce((sum, s) => sum + Number(s.mem_limit), 0);
    expect(total).toBeLessThanOrEqual(1.75 * 1024 ** 3);
  });
});

describe("database roles", () => {
  const env = services.app!.environment!;

  it("the app server connects as steadum_app with POSTGRES_APP_PASSWORD", () => {
    const url = new URL(env.DATABASE_URL!);
    expect(url.username).toBe("steadum_app");
    expect(url.password).toBe(ENV.POSTGRES_APP_PASSWORD);
    expect(url.pathname).toBe("/steadum_v1");
  });

  it("bootstrap connects as the superuser on the same database", () => {
    const url = new URL(env.BOOTSTRAP_DATABASE_URL!);
    expect(url.username).toBe(services.db!.environment!.POSTGRES_USER);
    expect(url.password).toBe(ENV.POSTGRES_PASSWORD);
    expect(url.pathname).toBe("/steadum_v1");
    expect(url.host).toBe(new URL(env.DATABASE_URL!).host);
  });

  it("refuses to start without POSTGRES_APP_PASSWORD", () => {
    const rest: Record<string, string> = { ...ENV };
    delete rest.POSTGRES_APP_PASSWORD;
    expect(() => config(rest)).toThrow(/POSTGRES_APP_PASSWORD/);
  });

  it("the entrypoint drops the superuser URL before starting the server", () => {
    const entrypoint = readFileSync(path.join(root, "deploy/container/entrypoint.sh"), "utf8");
    const bootstrapAt = entrypoint.indexOf("node /app/bootstrap.mjs");
    const unsetAt = entrypoint.indexOf("unset BOOTSTRAP_DATABASE_URL");
    const serverAt = entrypoint.indexOf("exec node --require /app/peer-address.cjs /app/server.js");
    expect(bootstrapAt).toBeGreaterThanOrEqual(0);
    expect(unsetAt).toBeGreaterThan(bootstrapAt);
    expect(serverAt).toBeGreaterThan(unsetAt);
  });

  it("env.example documents POSTGRES_APP_PASSWORD", () => {
    expect(readFileSync(path.join(root, "deploy/production/env.example"), "utf8")).toMatch(/^POSTGRES_APP_PASSWORD=/m);
  });
});
