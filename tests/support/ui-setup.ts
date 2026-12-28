import { afterEach } from "vitest";

/**
 * Setup for component tests. Files opt into the DOM with a
 * `// @vitest-environment jsdom` docblock; node-environment unit tests share
 * this file, so everything DOM-specific is guarded.
 */
if (typeof document !== "undefined") {
  await import("@testing-library/jest-dom/vitest");
  const { cleanup } = await import("@testing-library/react");
  afterEach(() => cleanup());

  // jsdom has no HTMLDialogElement.showModal/close. Model the parts the UI
  // relies on: the `open` attribute and the `close` event. As in browsers
  // (HTML "close the dialog"), `close` is fired from a queued task, not inside
  // close() itself: a listener added right after close() still receives it
  // (QA-1, React StrictMode's effect remount).
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void };
  if (typeof proto.showModal !== "function") {
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    proto.close = function close(this: HTMLDialogElement) {
      if (!this.hasAttribute("open")) return;
      this.removeAttribute("open");
      setTimeout(() => this.dispatchEvent(new Event("close")), 0);
    };
  }

  // jsdom does no layout: a Range has no getBoundingClientRect and there is no ResizeObserver. Model them as
  // in a browser with nothing laid out (an empty rect, an observer that never reports), as the heatmap's
  // month labels measure their text (FIX-28).
  if (typeof Range.prototype.getBoundingClientRect !== "function") {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  if (typeof globalThis.ResizeObserver !== "function") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}
