import { describe, expect, it } from "vitest";

import { hintAreaOf, HINT_AREAS, isHintArea } from "@/shared/onboarding";

describe("the hint area of a URL (spec 4.5)", () => {
  it("is the area the first path segment names, dated and nested screens included", () => {
    expect(hintAreaOf("/today")).toBe("today");
    expect(hintAreaOf("/workouts/2026-06-15")).toBe("workouts");
    expect(hintAreaOf("/workouts/sessions/0d6c1f7e-0000-4000-8000-000000000000")).toBe("workouts");
    expect(hintAreaOf("/meals/foods/new")).toBe("meals");
    expect(hintAreaOf("/progress/body")).toBe("progress");
  });

  it("is none for Settings, the admin screen and anything else", () => {
    for (const path of ["/settings", "/admin", "/", "/login", "/todays", "/x/today"]) expect(hintAreaOf(path), path).toBeNull();
  });

  it("knows exactly the four areas with a hint", () => {
    expect(HINT_AREAS).toEqual(["today", "workouts", "meals", "progress"]);
    expect(isHintArea("settings")).toBe(false);
    expect(isHintArea(1)).toBe(false);
  });
});
