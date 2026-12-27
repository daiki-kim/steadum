import type { ReactNode } from "react";

import AppLayout from "../(app)/layout";
import { adminPageGate } from "./guard";

/** `/admin`: the admin only (./guard.ts), inside the same app frame as the five areas. */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await adminPageGate();
  return <AppLayout>{children}</AppLayout>;
}
