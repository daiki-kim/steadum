import type { ReactNode } from "react";

import { AppFrame } from "../(app)/app-frame";
import { adminPageGate } from "./guard";

/** `/admin`: the admin only (./guard.ts), inside the same app frame as the five areas, under Settings. */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await adminPageGate();
  return <AppFrame currentArea="settings">{children}</AppFrame>;
}
