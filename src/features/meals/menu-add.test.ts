import { describe, expect, it } from "vitest";

import { expansionInvalidates } from "@/features/menus";

import { foodDayKey } from "./queries";

describe("menu expansion and the meals day screen (B-025)", () => {
  it("an expansion invalidates exactly the day query the screen reads", () => {
    // B-023 names the keys; B-022 reads the day under `foodDayKey`. A mismatch would leave the day stale after an add.
    for (const date of ["2026-03-04", "2025-12-31"]) {
      expect(expansionInvalidates(date)).toContainEqual([...foodDayKey(date)]);
    }
  });
});
