// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useListPresence } from "@/ui";

import { renderWithIntl } from "../../../tests/support/render";
import type { TemplateExercise } from "./model";
import { ExerciseItems } from "./parts";

function exercise(id: string, name: string): TemplateExercise {
  return { exerciseId: id, name, category: "chest", equipment: "barbell", recordMode: "weighted", sideMultiplier: 1, common: true, archived: false };
}

function Items({ initial }: { initial: TemplateExercise[] }) {
  const [exercises, setExercises] = useState(initial);
  const presence = useListPresence(exercises, (item) => item.exerciseId);
  return <ExerciseItems exercises={exercises} presence={presence} onChange={setExercises} />;
}

const numbers = () => [...document.querySelectorAll(".tp-item__index")].map((node) => node.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ExerciseItems", () => {
  it("keeps the number a removed exercise had while it leaves (not 0), and the rows after it renumber", () => {
    renderWithIntl(<Items initial={[exercise("a", "Bench"), exercise("b", "Squat"), exercise("c", "Row")]} />);
    expect(numbers()).toEqual(["1", "2", "3"]);
    fireEvent.click(screen.getByRole("button", { name: "「Squat」をテンプレートから外す" }));
    // Squat is still on screen, leaving, with its own number; Row moved up to 2.
    expect(document.querySelectorAll("[data-leaving]")).toHaveLength(1);
    expect(numbers()).toEqual(["1", "2", "2"]);
  });
});
