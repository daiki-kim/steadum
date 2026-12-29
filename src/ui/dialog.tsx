"use client";

import { useTranslations } from "next-intl";
import { Fragment, memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { DescribedOnly } from "./field";
import { Icon } from "./icons";
import { afterExit } from "./motion";

export type DialogProps = {
  open: boolean;
  /** Called for the close button and Escape; the parent decides by setting `open`. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** The description is the dialog's accessible description only: read, not drawn (`DescribedOnly`, FIX-32). */
  describedOnly?: boolean;
  children?: ReactNode;
  className?: string;
  /** Where focus goes on close; defaults to the element focused when the dialog opened. */
  returnFocusTo?: RefObject<HTMLElement | null>;
  /** Called once a closed dialog has finished its exit and left the page (`useDialogPresence`). */
  onExited?: () => void;
};

/**
 * A modal on the native `<dialog>` (`showModal`): focus is moved in and kept
 * there, the page behind is inert, Escape asks to close. Rendered as a bottom
 * sheet below 1024px (thumb reach, spec 14) and a centered dialog above.
 *
 * `open` is the source of truth. Escape and the close button only ask, through
 * `onClose`. If the browser closes the dialog on its own (Chrome does on a
 * repeated Escape with no user activation in between), `onClose` is called and
 * the dialog is shown again for as long as the parent keeps `open` true, so the
 * screen never disagrees with the parent's state; focus goes back to the
 * control inside the dialog that had it. On close, focus returns to
 * `returnFocusTo` when given, otherwise to the element that had it when the
 * dialog opened.
 *
 * Motion (DESIGN.md, DESIGN-3): once closed it stays mounted, closed and inert,
 * until its exit transition has ended (at once under reduced motion), drawing
 * the title and body it had when it closed (`Held`, without a state update during render), so a
 * caller that clears its body on close does not collapse the surface mid-exit; then it calls `onExited`.
 * It also keeps its height from the close to the end of the exit, so a body part that updates itself then
 * (data landing) does not resize the leaving surface (FIX-40).
 * Opening it again meanwhile shows the same element again, with a fresh body.
 */
export function Dialog({ open, onClose, title, description, describedOnly = false, children, className, returnFocusTo, onExited }: DialogProps) {
  const t = useTranslations("ui");
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const onCloseRef = useRef(onClose);
  const returnFocusRef = useRef(returnFocusTo);
  const lastFocusedInside = useRef<HTMLElement | null>(null);
  // Where focus went on close, put back after the native close() (which restores focus to what had it before showModal).
  const focusAfterClose = useRef<HTMLElement | null>(null);
  const [closedByBrowser, setClosedByBrowser] = useState(0);
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  // Each opening starts a fresh body, as when the dialog unmounted on close: one opened
  // again mid-exit must not keep the state its last body had (a picker on its last step).
  const [openings, setOpenings] = useState({ open, count: 0 });
  if (openings.open !== open) setOpenings({ open, count: open ? openings.count + 1 : openings.count });
  const onExitedRef = useRef(onExited);

  useEffect(() => {
    if (open || !present) return;
    return afterExit(() => {
      setPresent(false);
      onExitedRef.current?.();
    }, ref.current);
  }, [open, present]);

  // A closed dialog keeps the size it had when the close started, for its whole exit (FIX-40): `Held` stops the
  // parent's renders, but a part of the body that re-renders itself (a list whose data lands) would otherwise grow
  // or shrink the surface while it leaves. Measured before paint, while the native dialog is still open; let go
  // when it opens again, so a fresh body sizes it. offsetHeight is the layout height, so a transform the surface
  // has at that moment (mid-entrance) cannot shrink or grow what is held.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      dialog.style.removeProperty("height");
      dialog.style.removeProperty("box-sizing");
      return;
    }
    dialog.style.boxSizing = "border-box";
    dialog.style.height = `${dialog.offsetHeight}px`;
  }, [open]);

  useEffect(() => {
    onCloseRef.current = onClose;
    returnFocusRef.current = returnFocusTo;
    onExitedRef.current = onExited;
  }, [onClose, returnFocusTo, onExited]);

  // Declared before the showModal effect so it sees the opener still focused.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      lastFocusedInside.current = null;
      const target = returnFocusRef.current?.current ?? opener;
      if (target?.isConnected) {
        target.focus();
        focusAfterClose.current = target;
      }
    };
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    if (!dialog.open) {
      dialog.showModal();
      // After a forced close, showModal focuses the first control; put focus
      // back where the user was.
      const previous = lastFocusedInside.current;
      if (previous && dialog.contains(previous)) previous.focus();
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) lastFocusedInside.current = event.target;
    };
    const onCancel = (event: Event) => {
      // A non-cancelable cancel is followed by `close`, which reports it.
      if (!event.cancelable) return;
      event.preventDefault();
      onCloseRef.current();
    };
    const onNativeClose = () => {
      // `close` is fired from a queued task, so it can arrive after the dialog
      // was shown again: React StrictMode (development) runs this effect's
      // cleanup, which closes the dialog, and then the effect again, which
      // reopens it. That stale event is not a close; ignore it (QA-1).
      if (dialog.open) return;
      onCloseRef.current();
      setClosedByBrowser((count) => count + 1);
    };
    dialog.addEventListener("focusin", onFocusIn);
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);
    return () => {
      dialog.removeEventListener("focusin", onFocusIn);
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
      if (dialog.open) {
        // A dialog that stays in the page for its exit is closed while connected, so the browser
        // moves focus back to what had it before showModal (often <body>): put it where it belongs.
        dialog.close();
        const target = focusAfterClose.current;
        if (target?.isConnected && document.activeElement !== target) target.focus();
      }
      focusAfterClose.current = null;
    };
  }, [open, closedByBrowser]);

  if (!open && !present) return null;

  return (
    <dialog
      ref={ref}
      className={["ui-dialog", className].filter(Boolean).join(" ")}
      aria-labelledby={titleId}
      aria-describedby={open && description ? descriptionId : undefined}
      // Leaving (closed, still drawn for its exit): out of the accessibility tree and not interactive.
      aria-hidden={open ? undefined : true}
      inert={!open}
    >
      <div className="ui-dialog__header">
        <h2 className="ui-dialog__title" id={titleId}>
          <Held open={open}>{title}</Held>
        </h2>
        <button type="button" className="ui-icon-button" aria-label={t("close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <Held open={open}>
        {description && describedOnly ? (
          <DescribedOnly id={descriptionId}>{description}</DescribedOnly>
        ) : description ? (
          <p className="ui-dialog__description" id={descriptionId}>
            {description}
          </p>
        ) : null}
      </Held>
      <div className="ui-dialog__body">
        <Held open={open}>
          <Fragment key={openings.count}>{children}</Fragment>
        </Held>
      </div>
    </dialog>
  );
}

/**
 * Draws its children while `open`; once closed it skips every render, so it keeps showing what it drew
 * last while open (the dialog's title and body during its exit) without holding them in state or reading
 * a ref during render (FIX-15). It has no state or context of its own, so nothing else re-renders it;
 * the parts inside still update themselves.
 */
const Held = memo(
  function Held({ children }: { open: boolean; children: ReactNode }) {
    return children;
  },
  (_previous, next) => !next.open,
);
