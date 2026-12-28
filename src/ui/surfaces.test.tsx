// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "../../tests/support/render";
import { Button, Card, Dialog, EmptyState, Loading, NotFound, ToastProvider, Unavailable, useToast } from "./index";

describe("Card", () => {
  it("is a plain titled group by default, not a landmark", () => {
    renderWithIntl(
      <Card title="今日の栄養">
        <p>本文</p>
      </Card>,
    );
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "今日の栄養" }).closest(".ui-card")).not.toBeNull();
  });

  it("becomes a region named by its title when asked", () => {
    renderWithIntl(
      <Card title="今日の栄養" region>
        <p>本文</p>
      </Card>,
    );
    expect(screen.getByRole("region", { name: "今日の栄養" })).toHaveClass("ui-card");
  });

  it("can use another heading level", () => {
    renderWithIntl(<Card title="内訳" headingLevel={3} />);
    expect(screen.getByRole("heading", { level: 3, name: "内訳" })).toBeInTheDocument();
  });
});

describe("EmptyState", () => {
  it("says what is missing and offers the next action", async () => {
    // FIX-27: its one next action, drawn as an outlined button.
    const onClick = vi.fn();
    renderWithIntl(<EmptyState title="記録はまだありません" headingLevel={5} action={{ label: "絞り込みを解除", onClick }} />);
    expect(screen.getByRole("heading", { level: 5, name: "記録はまだありません" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "絞り込みを解除" });
    expect(button).toHaveClass("ui-button--secondary");
    expect(button).not.toHaveClass("ui-button--primary");
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("draws a link action outlined too, never filled (FIX-27)", () => {
    renderWithIntl(<EmptyState title="テンプレートはまだありません" action={{ label: "テンプレートを作成", href: "/workouts/templates/new" }} />);
    const link = screen.getByRole("link", { name: "テンプレートを作成" });
    expect(link).toHaveAttribute("href", "/workouts/templates/new");
    expect(link).toHaveClass("ui-button", "ui-button--secondary");
    expect(link).not.toHaveClass("ui-button--primary");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("is a heading alone without an action", () => {
    const { container } = renderWithIntl(<EmptyState title="体組成の記録はまだありません" headingLevel={3} />);
    expect(container.querySelector(".ui-empty")!.children).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 3 })).toHaveClass("ui-empty__title");
  });
});

describe("Loading", () => {
  it("is a polite status with visible text, in the current language", () => {
    renderWithIntl(<Loading />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("読み込み中");
    expect(status).toHaveAttribute("aria-busy", "true");
  });

  it("takes a specific label", () => {
    renderWithIntl(<Loading label="Loading meals" />, { locale: "en" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading meals");
  });
});

describe("Unavailable", () => {
  it("alerts with a default explanation and retries", async () => {
    const onRetry = vi.fn();
    renderWithIntl(<Unavailable onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("表示できません");
    expect(alert).toHaveTextContent("通信できなかったため");
    await userEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("omits the retry button without a handler", () => {
    renderWithIntl(<Unavailable title="Not available" />, { locale: "en" });
    expect(screen.getByRole("alert")).toHaveTextContent("Not available");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("NotFound", () => {
  it("names the missing thing, gives the one shared reason and links back to the list", () => {
    renderWithIntl(<NotFound title="食品が見つかりません" backHref="/meals/foods" backLabel="食品カタログへ戻る" />);
    expect(screen.getByRole("heading", { level: 2, name: "食品が見つかりません" })).toBeVisible();
    expect(screen.getByText("削除されたか、URL が正しくありません。")).toBeVisible();
    const back = screen.getByRole("link", { name: "食品カタログへ戻る" });
    expect(back).toHaveAttribute("href", "/meals/foods");
    expect(back).toHaveClass("ui-button", "ui-button--secondary");
  });

  it("reads the same in en", () => {
    renderWithIntl(<NotFound title="Food not found" backHref="/meals/foods" backLabel="Back to foods" />, { locale: "en" });
    expect(screen.getByText("It was deleted, or the URL is wrong.")).toBeVisible();
  });
});

describe("Dialog", () => {
  it("renders nothing visible while closed", () => {
    renderWithIntl(
      <Dialog open={false} onClose={() => {}} title="セットを削除">
        本文
      </Dialog>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens as a modal named by its title, with a labelled close button", async () => {
    const onClose = vi.fn();
    renderWithIntl(
      <Dialog open onClose={onClose} title="セットを削除" description="この操作は取り消せません">
        <Button>削除する</Button>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "セットを削除" });
    expect(dialog).toHaveAccessibleDescription("この操作は取り消せません");
    expect(dialog).toHaveClass("ui-dialog");
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("asks to close on Escape (the dialog's cancel event) instead of closing by itself", () => {
    const onClose = vi.fn();
    renderWithIntl(
      <Dialog open onClose={onClose} title="食品を追加">
        本文
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "食品を追加" });
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(dialog).toHaveAttribute("open");
  });

  it("closes when the parent sets open to false", () => {
    const { rerender } = renderWithIntl(
      <Dialog open onClose={() => {}} title="食品を追加">
        本文
      </Dialog>,
    );
    rerender(
      <Dialog open={false} onClose={() => {}} title="食品を追加">
        本文
      </Dialog>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reports a close the browser made by itself, and reopens while the parent keeps it open", async () => {
    const onClose = vi.fn();
    renderWithIntl(
      <Dialog open onClose={onClose} title="食品を追加">
        本文
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "食品を追加" }) as HTMLDialogElement;
    // Chrome closes without a cancelable `cancel` on a repeated Escape.
    await act(async () => {
      fireEvent(dialog, new Event("cancel", { cancelable: false }));
      dialog.close();
      // Browsers fire `close` from a queued task (tests/support/ui-setup.ts does too).
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(dialog).toHaveAttribute("open");
  });

  it("returns focus to the element that opened it", async () => {
    renderWithIntl(<DialogHarness />);
    const opener = screen.getByRole("button", { name: "開く" });
    await userEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "食品を追加" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});

describe("Dialog under StrictMode (QA-1)", () => {
  // In development React mounts, unmounts and remounts every effect once. The
  // first cleanup closes the native dialog, whose `close` event arrives after
  // the remount has shown it again; that stale event must not close it.
  // Next.js (reactStrictMode) makes the whole root strict, as reactStrictMode does here.
  it("stays open when it mounts already open", async () => {
    const onClose = vi.fn();
    renderWithIntl(
      <Dialog open onClose={onClose} title="食品を追加">
        <input aria-label="食品名" />
      </Dialog>,
      { reactStrictMode: true },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(onClose).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "食品を追加" }) as HTMLDialogElement;
    expect(dialog.open).toBe(true);
  });

  it("stays open when the parent mounts it open on a click, and still closes on request", async () => {
    renderWithIntl(
      <StrictMode>
        <MountOnOpenHarness />
      </StrictMode>,
    );
    const opener = screen.getByRole("button", { name: "開く" });
    await userEvent.click(opener);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const dialog = screen.getByRole("dialog", { name: "食品を追加" }) as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("still reports a close the browser made by itself", async () => {
    const onClose = vi.fn();
    renderWithIntl(
      <Dialog open onClose={onClose} title="食品を追加">
        本文
      </Dialog>,
      { reactStrictMode: true },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const dialog = screen.getByRole("dialog", { name: "食品を追加" }) as HTMLDialogElement;
    await act(async () => {
      dialog.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(true);
  });
});

function MountOnOpenHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>開く</Button>
      {open ? (
        <Dialog open onClose={() => setOpen(false)} title="食品を追加">
          <input aria-label="食品名" />
        </Dialog>
      ) : null}
    </>
  );
}

describe("Dialog focus override", () => {
  it("returns focus to returnFocusTo instead of the opener when given", async () => {
    renderWithIntl(<ReturnFocusHarness />);
    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.getByLabelText("検索")).toHaveFocus();
  });
});

function ReturnFocusHarness() {
  const [open, setOpen] = useState(false);
  const target = useRef<HTMLInputElement>(null);
  return (
    <>
      <input aria-label="検索" ref={target} />
      <Button onClick={() => setOpen(true)}>開く</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="食品を追加" returnFocusTo={target}>
        本文
      </Dialog>
    </>
  );
}

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>開く</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="食品を追加">
        <input aria-label="食品名" />
      </Dialog>
    </>
  );
}

function ToastTrigger() {
  const toast = useToast();
  return <Button onClick={() => toast.show("保存しました")}>通知</Button>;
}

describe("Toast", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces a message in a polite live region and dismisses it with the close button", async () => {
    renderWithIntl(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );
    const region = screen.getByRole("region", { name: "通知" });
    expect(region).toHaveAttribute("aria-live", "polite");
    await userEvent.click(screen.getByRole("button", { name: "通知" }));
    expect(region).toHaveTextContent("保存しました");
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(region).not.toHaveTextContent("保存しました");
  });

  it("disappears by itself after five seconds", () => {
    vi.useFakeTimers();
    renderWithIntl(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "通知" }));
    const region = screen.getByRole("region", { name: "通知" });
    expect(region).toHaveTextContent("保存しました");
    act(() => vi.advanceTimersByTime(4_999));
    expect(region).toHaveTextContent("保存しました");
    act(() => vi.advanceTimersByTime(1));
    expect(region).not.toHaveTextContent("保存しました");
  });

  it("throws a clear error outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderWithIntl(<ToastTrigger />)).toThrow(/ToastProvider/);
  });
});
