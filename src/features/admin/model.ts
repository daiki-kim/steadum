/** What the admin API (INV-2, /api/v1/admin) answers, as the admin screen reads it. */

export type InviteStatus = "active" | "used" | "expired" | "revoked";

export type Invite = {
  id: string;
  /** The address the invite is bound to (lower case); `null`: any Google account. */
  email: string | null;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  version: number;
};

export type AllowedAccount = { email: string; createdAt: string };

/** `POST /api/v1/admin/invites`: the invite and its link's path (`/invite#<token>`), the only time the token is told. */
export type CreatedInvite = { invite: Invite; path: string };

export const ADMIN_HREF = "/admin";
export const INVITES_PATH = "/api/v1/admin/invites";
export const ALLOWLIST_PATH = "/api/v1/admin/allowlist";
export const invitePath = (id: string) => `${INVITES_PATH}/${id}`;

export const INVITES_KEY = ["admin", "invites"] as const;
export const ALLOWLIST_KEY = ["admin", "allowlist"] as const;

/** The full link to hand over: this site's origin and the path the API returned. */
export function inviteLink(origin: string, path: string): string {
  return `${origin}${path}`;
}
