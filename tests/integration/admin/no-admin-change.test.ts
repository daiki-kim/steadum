import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

import { eq, sql, TransactionRollbackError } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as allowlistRoute from "@/app/api/v1/admin/allowlist/route";
import * as inviteRoute from "@/app/api/v1/admin/invites/[id]/route";
import * as invitesRoute from "@/app/api/v1/admin/invites/route";
import * as newsItemRoute from "@/app/api/v1/admin/news/[id]/route";
import * as newsRoute from "@/app/api/v1/admin/news/route";
import { adminRoutes } from "@/server/admin";
import { closeAllDbClients } from "@/server/db/client";
import { allowedAccounts, newsItems, users } from "@/server/db/schema";

import { callAuth } from "../auth/support";
import {
  closeTestDb,
  getTestDb,
  testDatabaseUrl,
  uniqueTestEmail,
} from "../../support/db";
import { memberSession, userWithSession } from "./support";

/**
 * Spec 4.4-2 and 4.4-14 (GAP-15), negative requirements: the admin is the
 * environment's address alone, nothing adds or changes an admin, and nothing
 * suspends an account. Pinned on three layers, each with a planted case that
 * the same check catches:
 *
 * - the admin API serves only its invite, allowlist and news routes (NEWS-1);
 *   every other method answers the admin's own session with the not-found
 *   response and changes nothing;
 * - the admin API has no other route file (no users/roles/suspend address);
 * - the schema has nowhere to keep a role or a suspension.
 */

const METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;
const NOT_FOUND = JSON.stringify({
  error: { code: "not_found", message: "Resource not found." },
});
const ADMIN_API_DIR = join(process.cwd(), "src", "app", "api", "v1", "admin");

type RouteModule = Partial<
  Record<(typeof METHODS)[number], Parameters<typeof callAuth>[0]>
>;

let adminToken: string;

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", testDatabaseUrl());
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const adminEmail = uniqueTestEmail("admin");
  vi.stubEnv("STEADUM_ADMIN_EMAIL", adminEmail);
  vi.stubEnv("STEADUM_ALLOWED_EMAILS", uniqueTestEmail("bootstrap"));
  adminToken = (await userWithSession(adminEmail)).token;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllDbClients();
  await closeTestDb();
});

/**
 * The methods of `module` that serve the admin's own session (anything but the
 * not-found response), sent with a body that asks to make an account an admin,
 * change its role or suspend it.
 */
async function servedMethods(
  module: RouteModule,
  path: string,
  params: Record<string, string>,
  target: { id: string; email: string },
) {
  const served: string[] = [];
  for (const method of METHODS) {
    const handler = module[method];
    if (!handler) continue;
    const res = await callAuth(handler, path, {
      method,
      session: adminToken,
      params,
      headers: { "idempotency-key": randomUUID() },
      ...(method === "GET" || method === "HEAD"
        ? {}
        : {
            body: {
              ownerId: target.id,
              email: target.email,
              role: "admin",
              admin: true,
              suspended: true,
              version: 1,
            },
          }),
    });
    if (!(res.status === 404 && (method === "HEAD" || res.text === NOT_FOUND)))
      served.push(method);
  }
  return served;
}

/** Every route file under `dir`, as its path from `dir` with forward slashes. */
async function routeFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /^route\.(t|j)sx?$/.test(entry.name))
    .map((entry) =>
      relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"),
    )
    .sort();
}

const ROLE_OR_SUSPENSION =
  "(^|_)(admins?|roles?|suspend|suspended|suspension|suspensions|banned|bans?|disabled|deactivated|blocked)(_|$)";

/** Tables and columns of `public` whose name would hold an admin role or a suspension. */
async function roleOrSuspensionColumns(
  db: Pick<ReturnType<typeof getTestDb>, "execute">,
) {
  const rows = await db.execute<{ name: string }>(sql`
    SELECT table_name || '.' || column_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' AND (table_name ~ ${ROLE_OR_SUSPENSION} OR column_name ~ ${ROLE_OR_SUSPENSION})
`);
  return [...rows].map((row) => row.name).sort();
}

describe("4.4-2 / 4.4-14 the admin API serves no admin change and no suspension", () => {
  it("the admin's own session gets the not-found answer for every method but the four served ones, and the account is unchanged", async () => {
    const member = await memberSession();
    const target = { id: member.user.id, email: member.email };
    // A real invite, so the one served method of its address (revoke) is told apart from a miss.
    const issued = await callAuth(
      adminRoutes().createInvite,
      "/api/v1/admin/invites",
      { session: adminToken, body: {} },
    );
    const inviteId = (issued.json as { invite: { id: string } }).invite.id;
    // A real news item too (NEWS-1), so its address's served methods are told apart from a miss.
    const [news] = await getTestDb().insert(newsItems).values({ titleJa: "題", bodyJa: "本文", publishedAt: null }).returning();
    const newsId = news!.id;
    const before = await getTestDb()
      .select()
      .from(allowedAccounts)
      .where(eq(allowedAccounts.ownerId, target.id));
    // The news row goes even when a call throws, so no other test sees it.
    const served = await (async () => {
      try {
        return {
          allowlist: await servedMethods(
            allowlistRoute,
            "/api/v1/admin/allowlist",
            {},
            target,
          ),
          invites: await servedMethods(
            invitesRoute,
            "/api/v1/admin/invites",
            {},
            target,
          ),
          invite: await servedMethods(
            inviteRoute,
            `/api/v1/admin/invites/${inviteId}`,
            { id: inviteId },
            target,
          ),
          news: await servedMethods(newsRoute, "/api/v1/admin/news", {}, target),
          newsItem: await servedMethods(
            newsItemRoute,
            `/api/v1/admin/news/${newsId}`,
            { id: newsId },
            target,
          ),
        };
      } finally {
        await getTestDb().delete(newsItems).where(eq(newsItems.id, newsId));
      }
    })();
    expect(served).toEqual({
      allowlist: ["GET"],
      invites: ["GET", "POST"],
      invite: ["DELETE"],
      news: ["GET", "POST"],
      newsItem: ["GET", "PATCH", "DELETE"],
    });
    // Nothing the bodies asked for happened to the account.
    expect(
      await getTestDb()
        .select()
        .from(allowedAccounts)
        .where(eq(allowedAccounts.ownerId, target.id)),
    ).toEqual(before);
    expect(
      await getTestDb().select().from(users).where(eq(users.id, target.id)),
    ).toEqual([member.user]);
  });

  it("the method check is not blind: a planted PATCH on the allowlist and a planted POST on an account are found", async () => {
    const member = await memberSession();
    const target = { id: member.user.id, email: member.email };
    const admin = adminRoutes();
    expect(
      await servedMethods(
        { ...allowlistRoute, PATCH: admin.allowlist },
        "/api/v1/admin/allowlist",
        {},
        target,
      ),
    ).toEqual(["GET", "PATCH"]);
    expect(
      await servedMethods(
        { POST: admin.listInvites, GET: admin.notFound },
        `/api/v1/admin/users/${target.id}/suspend`,
        {},
        target,
      ),
    ).toEqual(["POST"]);
  });

  it("the admin API has only the invite and allowlist route files; a planted users/roles/suspend route is found", async () => {
    expect(await routeFiles(ADMIN_API_DIR)).toEqual([
      "allowlist/route.ts",
      "invites/[id]/route.ts",
      "invites/route.ts",
      "news/[id]/route.ts",
      "news/route.ts",
    ]);

    const planted = await mkdtemp(join(tmpdir(), "GAP-15-admin-routes-"));
    try {
      for (const file of [
        "allowlist/route.ts",
        "users/[id]/suspend/route.ts",
        "admins/route.js",
      ]) {
        await mkdir(join(planted, file, ".."), { recursive: true });
        await writeFile(
          join(planted, file),
          "export const POST = () => new Response(null);\n",
        );
      }
      await writeFile(join(planted, "allowlist", "README.md"), "not a route\n");
      expect(await routeFiles(planted)).toEqual([
        "admins/route.js",
        "allowlist/route.ts",
        "users/[id]/suspend/route.ts",
      ]);
    } finally {
      await rm(planted, { recursive: true, force: true });
    }
  });

  it("the schema has no table or column for an admin role or a suspension; a planted one is found", async () => {
    expect(await roleOrSuspensionColumns(getTestDb())).toEqual([]);

    // Planted in new tables inside a transaction that is rolled back: no other test of the run
    // sees them, and no existing table is locked.
    let found: string[] = [];
    await getTestDb()
      .transaction(async (tx) => {
        await tx.execute(
          sql`CREATE TABLE gap15_planted_accounts (owner_id uuid, suspended_at timestamptz, role text, is_admin boolean, disabled boolean)`,
        );
        await tx.execute(
          sql`CREATE TABLE gap15_planted_admins (owner_id uuid)`,
        );
        found = await roleOrSuspensionColumns(tx);
        tx.rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof TransactionRollbackError)) throw error;
      });
    expect(found).toEqual([
      "gap15_planted_accounts.disabled",
      "gap15_planted_accounts.is_admin",
      "gap15_planted_accounts.role",
      "gap15_planted_accounts.suspended_at",
      "gap15_planted_admins.owner_id",
    ]);
    expect(await roleOrSuspensionColumns(getTestDb())).toEqual([]);
  });
});
