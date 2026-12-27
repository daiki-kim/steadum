import type { SVGProps } from "react";

export type IconName = "today" | "workouts" | "meals" | "progress" | "settings" | "close" | "chevron" | "chevron-down";

/** 24px stroke icons drawn in-house (no icon font); always decorative next to a text label. */
const paths: Record<IconName, string[]> = {
  today: ["M3 10.5 12 3l9 7.5", "M5 9v11h5v-6h4v6h5V9"],
  workouts: ["M6.5 6.5v11", "M17.5 6.5v11", "M3 9.5v5", "M21 9.5v5", "M6.5 12h11"],
  meals: ["M7 3v18", "M4 3v5a3 3 0 0 0 6 0V3", "M17 21V3c-2.2 1.2-3.5 3.6-3.5 7v3H17"],
  progress: ["M3 17l6-6 4 4 8-8", "M15 7h6v6"],
  settings: ["M4 6h10", "M18 6h2", "M4 12h4", "M12 12h8", "M4 18h12", "M20 18h0", "M16 4v4", "M10 10v4", "M18 16v4"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  chevron: ["M9 6l6 6-6 6"],
  "chevron-down": ["M6 9l6 6 6-6"],
};

export function Icon({ name, ...rest }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {paths[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
