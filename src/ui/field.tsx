"use client";

import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

import { Icon } from "./icons";

type BaseInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "aria-invalid" | "aria-describedby">;

/**
 * Help that is read but not drawn (FIX-32): the text a control or dialog names with aria-describedby, kept out
 * of the layout (`hidden`, which takes no room; a hidden node that aria-describedby names is still read). The one
 * mechanism for every "described only" help: fields (`describedOnly`), dialogs (`describedOnly`) and groups that
 * name it themselves (a fieldset's aria-describedby).
 */
export function DescribedOnly({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} hidden>
      {children}
    </span>
  );
}

export type TextFieldProps = BaseInputProps & {
  /** Always shown above the input (DESIGN.md: forms keep labels visible). */
  label: ReactNode;
  hint?: ReactNode;
  /** The hint is the input's description only: read, not drawn (`DescribedOnly`, FIX-32). */
  describedOnly?: boolean;
  /** A field error, shown next to the input (spec 13). */
  error?: ReactNode;
  type?: "text" | "email" | "search" | "tel" | "url" | "password" | "date";
};

type FieldFrameProps = {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  /** Read the hint as the description without drawing it (`DescribedOnly`, FIX-32). */
  describedOnly?: boolean;
  error?: ReactNode;
  unit?: ReactNode;
  className?: string;
  children: (describedBy: string | undefined) => ReactNode;
};

function FieldFrame({ id, label, hint, describedOnly = false, error, unit, className, children }: FieldFrameProps) {
  const unitId = `${id}-unit`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, unit ? unitId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={["ui-field", className].filter(Boolean).join(" ")}>
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <div className="ui-field__control">
        {children(describedBy)}
        {unit ? (
          <span className="ui-field__unit" id={unitId}>
            {unit}
          </span>
        ) : null}
      </div>
      {hint && describedOnly ? (
        <DescribedOnly id={hintId}>{hint}</DescribedOnly>
      ) : hint ? (
        <p className="ui-field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="ui-field__error" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function TextField({ label, hint, describedOnly, error, id, className, type = "text", ...rest }: TextFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <FieldFrame id={inputId} label={label} hint={hint} describedOnly={describedOnly} error={error} className={className}>
      {(describedBy) => (
        <input {...rest} id={inputId} type={type} className="ui-field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy} />
      )}
    </FieldFrame>
  );
}

export type NumberFieldProps = Omit<BaseInputProps, "inputMode"> & {
  label: ReactNode;
  /** Shown after the input and read as part of its description (kg, g, ml, kcal…). */
  unit?: ReactNode;
  hint?: ReactNode;
  /** The hint is the input's description only: read, not drawn (`DescribedOnly`, FIX-32). */
  describedOnly?: boolean;
  error?: ReactNode;
  /** `decimal` for weights and amounts, `numeric` for counts. */
  inputMode?: "decimal" | "numeric";
};

/**
 * A text input that opens the numeric keypad. Not `type="number"`: that one
 * changes its value on wheel/scroll and rejects the locale's decimal mark.
 * The value stays a string; parsing and range checks belong to the caller.
 */
export function NumberField({ label, unit, hint, describedOnly, error, id, className, inputMode = "decimal", ...rest }: NumberFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <FieldFrame id={inputId} label={label} hint={hint} describedOnly={describedOnly} error={error} unit={unit} className={className}>
      {(describedBy) => (
        <input
          autoComplete="off"
          {...rest}
          id={inputId}
          type="text"
          inputMode={inputMode}
          className="ui-field__input ui-field__input--number"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
      )}
    </FieldFrame>
  );
}

export type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "aria-invalid" | "aria-describedby" | "multiple" | "size"> & {
  /** Always shown above the select (DESIGN.md: forms keep labels visible). */
  label: ReactNode;
  hint?: ReactNode;
  /** A field error, shown under the select (spec 13). */
  error?: ReactNode;
  /** The `<option>` elements. */
  children: ReactNode;
};

/**
 * A native select in the field look, with the one select arrow (FIX-13): the native arrow is
 * dropped and a decorative chevron icon sits over the select's right padding; clicks and taps
 * pass through it to the select, so the native picker still opens.
 */
export function SelectField({ label, hint, error, id, className, children, ...rest }: SelectFieldProps) {
  const generated = useId();
  const selectId = id ?? generated;
  return (
    <FieldFrame id={selectId} label={label} hint={hint} error={error} className={className}>
      {(describedBy) => (
        <>
          <select {...rest} id={selectId} className="ui-field__input ui-field__input--select" aria-invalid={error ? true : undefined} aria-describedby={describedBy}>
            {children}
          </select>
          <Icon name="chevron-down" className="ui-field__arrow" />
        </>
      )}
    </FieldFrame>
  );
}
