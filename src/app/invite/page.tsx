import type { Metadata } from "next";

import { InviteHandoff } from "./invite-handoff";

export const metadata: Metadata = { title: "Steadum", referrer: "no-referrer" };

/**
 * The invite link, `/invite#<token>` (INV-2). The token is in the fragment,
 * which never reaches a server or a log; the page hands it over in a request
 * body and goes on to the login screen. It shows nothing of its own.
 */
export default function InvitePage() {
  return <InviteHandoff />;
}
