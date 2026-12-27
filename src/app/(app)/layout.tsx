import type { ReactNode } from "react";

import { AppFrame } from "./app-frame";

/** The five authenticated areas' layout: the app frame and its auth guard (./app-frame.tsx). */
export default async function AppLayout({ children }: { children: ReactNode }) {
  return AppFrame({ children });
}
