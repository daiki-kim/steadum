import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  /** Full width of its container (mobile primary actions). */
  block?: boolean;
  /** An action in flight: announced and not activatable a second time. */
  busy?: boolean;
};

/** At least one tap target tall; `type="button"` unless a form submit is asked for. */
export function Button({ variant = "primary", block = false, busy = false, type = "button", className, disabled, ...rest }: ButtonProps) {
  const classes = ["ui-button", `ui-button--${variant}`, block && "ui-button--block", className].filter(Boolean).join(" ");
  return <button {...rest} type={type} className={classes} disabled={disabled || busy} aria-busy={busy || undefined} />;
}
