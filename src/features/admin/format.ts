"use client";

import { useFormatter } from "next-intl";
import { useCallback } from "react";

/** A date of the admin lists (2026/03/04, Mar 4, 2026) in the admin's time zone. */
export function useAdminDate() {
  const format = useFormatter();
  return useCallback((iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" }), [format]);
}
