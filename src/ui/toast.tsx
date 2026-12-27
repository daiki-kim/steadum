"use client";

import { useTranslations } from "next-intl";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Icon } from "./icons";
import { afterExit } from "./motion";

export const TOAST_DURATION_MS = 5_000;

type Toast = { id: number; message: ReactNode; leaving?: boolean };

type ToastApi = { show: (message: ReactNode) => void };

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Short confirmations (e.g. "saved"). Errors are not toasts: they stay next to
 * the field or as the page's unavailable state (spec 13). Toasts live in a
 * polite region that is always mounted, so screen readers announce additions.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("ui");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  // The exits under way, by toast: cancelled on unmount, and a second dismiss does not start another.
  const exits = useRef(new Map<number, () => void>());
  // Each toast's element, so its exit ends on its own transitionend.
  const elements = useRef(new Map<number, HTMLElement>());

  // A dismissed toast fades out for --motion-exit before it leaves (at once under reduced motion).
  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    if (exits.current.has(id)) return;
    setToasts((current) => current.map((toast) => (toast.id === id ? { ...toast, leaving: true } : toast)));
    const leave = () => {
      exits.current.delete(id);
      setToasts((current) => current.filter((toast) => toast.id !== id));
    };
    exits.current.set(id, () => {});
    const cancel = afterExit(leave, elements.current.get(id));
    if (exits.current.has(id)) exits.current.set(id, cancel);
  }, []);

  const show = useCallback(
    (message: ReactNode) => {
      const id = nextId.current++;
      setToasts((current) => [...current, { id, message }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), TOAST_DURATION_MS),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    const leaving = exits.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      for (const cancel of leaving.values()) cancel();
      leaving.clear();
    };
  }, []);

  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section className="ui-toasts" aria-label={t("notifications")} aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            ref={(element) => {
              if (!element) return;
              elements.current.set(toast.id, element);
              return () => {
                elements.current.delete(toast.id);
              };
            }}
            className="ui-toast"
            data-leaving={toast.leaving ? "" : undefined}
          >
            <p className="ui-toast__message">{toast.message}</p>
            <button type="button" className="ui-icon-button" aria-label={t("close")} onClick={() => dismiss(toast.id)}>
              <Icon name="close" />
            </button>
          </div>
        ))}
      </section>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}
