// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { queueStorageKey } from "@/client/mutation-queue";
import { AppDataProvider } from "@/client/provider";

import { renderWithIntl } from "../../../tests/support/render";
import { BodyRecordForm } from "./body-record-form";

const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BodyRecordForm with a fixed date (quick input)", () => {
  it("shows why a date after today cannot be recorded, in the form, and sends nothing", async () => {
    renderWithIntl(
      <AppDataProvider owner="user-a">
        <BodyRecordForm today="2026-06-10" date="2026-06-11" />
      </AppDataProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("未来の日付には記録できません。");
    expect(screen.queryByLabelText("日付")).toBeNull();

    await userEvent.type(screen.getByLabelText("体重"), "70");
    await userEvent.click(screen.getByRole("button", { name: "記録する" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows no date error for today", () => {
    renderWithIntl(
      <AppDataProvider owner="user-a">
        <BodyRecordForm today="2026-06-10" date="2026-06-10" />
      </AppDataProvider>,
    );
    expect(screen.queryByText("未来の日付には記録できません。")).toBeNull();
  });
});

describe("BodyRecordForm after the server refuses the date (the owner's today moved)", () => {
  it("keeps the date changeable, carries the typed values to the new date, and sends once there without leaving the old request", async () => {
    const puts: string[] = [];
    fetchMock.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // No record on either day (the day is read from the list, QA-4).
      if ((init?.method ?? "GET") !== "PUT") return Response.json({ today: "2026-06-10", items: [], hasMore: false });
      puts.push(url);
      if (url.endsWith("/2026-06-10")) {
        return Response.json({ error: { code: "validation_failed", message: "invalid", fields: { date: "Must not be after today." } } }, { status: 422 });
      }
      return Response.json({ date: "2026-06-09", weightKg: 70, bodyFatPercent: null, version: 1 }, { status: 201 });
    }) as never);

    renderWithIntl(
      <AppDataProvider owner="user-a">
        <BodyRecordForm today="2026-06-10" />
      </AppDataProvider>,
    );
    const button = () => screen.getByRole("button", { name: "記録する" });
    await waitFor(() => expect(button()).toBeEnabled());
    await userEvent.type(screen.getByLabelText("体重"), "70");
    await userEvent.click(button());
    await waitFor(() => expect(screen.getByText("未来の日付には記録できません。")).toBeInTheDocument());

    const dateInput = screen.getByLabelText("日付");
    expect(dateInput).toBeEnabled();
    fireEvent.change(dateInput, { target: { value: "2026-06-09" } });
    expect(screen.getByLabelText("体重")).toHaveValue("70");
    await waitFor(() => expect(button()).toBeEnabled());

    await userEvent.click(button());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("保存しました"));
    expect(puts.filter((url) => url.endsWith("/2026-06-10"))).toHaveLength(1);
    expect(puts.filter((url) => url.endsWith("/2026-06-09"))).toHaveLength(1);
    expect(sessionStorage.getItem(queueStorageKey("user-a")) ?? "").not.toContain("2026-06-10");
  });
});
