"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { ApiError, errorFromResponse } from "@/client/api";
import { Button, Card } from "@/ui";

import "./export.css";

const EXPORT_PATH = "/api/v1/account/export";
const FALLBACK_FILE_NAME = "steadum-export.json";

/**
 * `failed` carries why, from the API client's classification (src/client/api.ts):
 * `network` (no reply), `expired` (401: signing in again is the only way out),
 * `other` (5xx or any other refusal).
 */
type FailureReason = "network" | "expired" | "other";
type ExportState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "done"; fileName: string }
  | { status: "failed"; reason: FailureReason };

function reasonOf(error: unknown): FailureReason {
  if (!(error instanceof ApiError)) return "other";
  if (error.kind === "network") return "network";
  if (error.kind === "unauthenticated") return "expired";
  return "other";
}

/** GETs the export; non-2xx and no reply are thrown as `ApiError`, classified like every other API call. */
async function fetchExport(): Promise<{ text: string; fileName: string }> {
  let response: Response;
  try {
    response = await fetch(EXPORT_PATH, {
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ApiError({ kind: "network", status: 0, code: "network_error", retryable: true });
  }
  if (!response.ok) throw errorFromResponse(response.status, text);
  return { text, fileName: fileNameFromDisposition(response.headers.get("content-disposition")) };
}

/** The name from `filename*=UTF-8''…` (RFC 6266), else the quoted `filename`, else a fixed name. */
export function fileNameFromDisposition(header: string | null): string {
  if (!header) return FALLBACK_FILE_NAME;
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (extended?.[1]) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      // Fall through to the plain name.
    }
  }
  const plain = /filename="([^"]*)"/i.exec(header);
  return plain?.[1] || FALLBACK_FILE_NAME;
}

/** Hands `text` to the browser as a file download named `fileName`. */
function saveFile(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // Revoke after the click has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Data export (spec 12.2): downloads everything the user owns as one
 * JSON file from `GET /api/v1/account/export`. Read-only, so a failure keeps
 * nothing pending: the user retries with the same button.
 */
export function ExportSection() {
  const t = useTranslations("dataExport");
  const [state, setState] = useState<ExportState>({ status: "idle" });

  const actions = useRef<HTMLDivElement>(null);
  // The busy button is disabled, so the focus falls to <body> while the export runs.
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (state.status === "pending" || !restoreFocus.current) return;
    restoreFocus.current = false;
    actions.current?.querySelector("button")?.focus();
  }, [state.status]);

  const run = async () => {
    restoreFocus.current = true;
    setState({ status: "pending" });
    try {
      const { text, fileName } = await fetchExport();
      saveFile(text, fileName);
      setState({ status: "done", fileName });
    } catch (error) {
      setState({ status: "failed", reason: reasonOf(error) });
    }
  };

  const pending = state.status === "pending";
  return (
    <Card className="settings-card" data-testid="data-export">
      <div className="settings-field">
        <p className="ui-field__hint">{t("description")}</p>
        <div className="settings-export__actions" ref={actions}>
          <Button variant="secondary" busy={pending} onClick={() => void run()}>
            {pending ? t("exporting") : t("action")}
          </Button>
        </div>
        <div role="status" aria-live="polite" data-testid="export-status" data-state={state.status}>
          {state.status === "done" ? <p className="settings-export__done">{t("done", { fileName: state.fileName })}</p> : null}
          {state.status === "failed" && state.reason === "expired" ? (
            <p className="ui-field__error">
              {t("expired")}{" "}
              {/* A full load, so the login screen starts clean (no signed-in cache in memory). */}
              <a className="ui-button ui-button--ghost" href="/login?reason=expired">
                {t("signInAgain")}
              </a>
            </p>
          ) : null}
          {state.status === "failed" && state.reason !== "expired" ? (
            <p className="ui-field__error">
              {state.reason === "network" ? t("failed") : t("failedServer")}{" "}
              <Button variant="ghost" onClick={() => void run()}>
                {t("retry")}
              </Button>
            </p>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
