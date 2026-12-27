"use client";

import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";

/*
 * DESIGN.md Accents and Motion (DESIGN-4): the one chip of the app. Outlined in a faint line; selected
 * is a quiet fill, an accent line and accent text, plus a ✓, so the state never rests on colour; pressed
 * it shrinks to the chip scale with one fill step. Features place chips and never draw their own.
 */

const classes = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(" ");

export type ChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "aria-pressed"> & {
  /** On: the accent line and text, a quiet fill and a ✓ (`aria-pressed`). */
  pressed: boolean;
  /** `state`: on in the state gold (a warm-up set), not the area accent. */
  tone?: "accent" | "state";
  /** The mark while off, such as "+" for "add this one"; none by default. */
  offMark?: string;
  /** Smaller text and padding, for a chip in a dense row (a set's head). */
  compact?: boolean;
};

/** A toggle chip: a button that is on or off. */
export function Chip({ pressed, tone = "accent", offMark, compact = false, className, children, ...rest }: ChipProps) {
  const mark = pressed ? "✓" : offMark;
  return (
    <button {...rest} type="button" aria-pressed={pressed} className={classes("ui-chip", tone === "state" && "ui-chip--state", compact && "ui-chip--compact", className)}>
      {mark ? (
        <span className="ui-chip__mark" aria-hidden="true">
          {mark}
        </span>
      ) : null}
      {children}
    </button>
  );
}

export type ChipCheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label: ReactNode;
};

/** A checkbox drawn as a chip (one of several tags): the whole chip is the label; + while off, ✓ while on. */
export function ChipCheckbox({ label, checked, className, ...rest }: ChipCheckboxProps) {
  return (
    <label className={classes("ui-chip", className)}>
      <input {...rest} type="checkbox" className="ui-chip__input" checked={checked} />
      <span className="ui-chip__mark" aria-hidden="true">
        {checked ? "✓" : "+"}
      </span>
      {label}
    </label>
  );
}
