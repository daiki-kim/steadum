"use server";

import { cookies } from "next/headers";

import { localeCookie, localeCookieMaxAge, resolveLocale } from "./config";

/**
 * Stores the UI language. Setting a cookie in a server action makes the router
 * re-render the current route, so the copy and `<html lang>` change in place
 * without leaving the URL.
 */
export async function setLocale(value: string): Promise<void> {
  (await cookies()).set(localeCookie, resolveLocale(value), {
    path: "/",
    maxAge: localeCookieMaxAge,
    sameSite: "lax",
    httpOnly: true,
  });
}
