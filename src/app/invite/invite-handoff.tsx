"use client";

import { useEffect } from "react";

import { apiFetch } from "@/client/api";

/** Set once per page load: React runs effects twice in development, and the second run sees the fragment already cleared. */
let started = false;

/**
 * Reads the token from the fragment, clears the fragment from the address
 * (and history), posts the token so the server keeps it in the httpOnly
 * invite cookie, then replaces the page with /login. A failed post still goes
 * to /login: the link can be opened again.
 */
export function InviteHandoff() {
  useEffect(() => {
    if (started) return;
    started = true;
    const token = window.location.hash.slice(1);
    window.history.replaceState(null, "", window.location.pathname);
    const toLogin = () => window.location.replace("/login");
    if (token === "") {
      toLogin();
      return;
    }
    apiFetch({ method: "POST", path: "/api/v1/auth/invite", body: { token } }).then(toLogin, toLogin);
  }, []);
  return null;
}
