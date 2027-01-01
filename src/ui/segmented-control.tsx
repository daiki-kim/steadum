"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export type SegmentOption<T extends string> = { value: T; label: ReactNode };

export type SegmentedControlProps<T extends string> = {
  /** Visible label of the group. */
  label: ReactNode;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  /**
   * The group's accessible name when it must say more than the visible label (the set a load switch belongs
   * to): given whole, so no space is added between the two parts (FIX-32). It contains the visible label.
   */
  "aria-label"?: string;
  /**
   * Show every option (FIX-29, FIX-32): one row where it fits; narrower, the options wrap and each row's
   * options share the track's width, so no row ends ragged and no label is cut.
   */
  fill?: boolean;
  /** Ids of the group's description (a `DescribedOnly` hint): read, not drawn. */
  describedBy?: string;
};

/**
 * A single choice among a few options, as a WAI-ARIA radio group: one tab stop,
 * arrow keys move and select, Home/End jump. The selected option is filled and
 * bold, so the state is not carried by color alone (spec 14).
 */
export function SegmentedControl<T extends string>({ label, options, value, onChange, className, "aria-label": ariaLabel, fill = false, describedBy }: SegmentedControlProps<T>) {
  const labelId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  function select(index: number) {
    const option = options[index];
    if (!option) return;
    refs.current[index]?.focus();
    if (option.value !== value) onChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = options.length - 1;
    const next: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const target = next[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target);
  }

  return (
    <div className={["ui-segment", fill && "ui-segment--fill", className].filter(Boolean).join(" ")}>
      <span className="ui-field__label" id={labelId}>
        {label}
      </span>
      <div role="radiogroup" aria-labelledby={ariaLabel === undefined ? labelId : undefined} aria-label={ariaLabel} aria-describedby={describedBy} className="ui-segment__options">
        {options.map((option, index) => {
          const selected = index === selectedIndex;
          return (
            <button
              key={option.value}
              ref={(element) => {
                refs.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              className={["ui-segment__option", selected && "is-selected"].filter(Boolean).join(" ")}
              onClick={() => select(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
