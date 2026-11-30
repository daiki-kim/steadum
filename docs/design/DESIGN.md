# Steadum Design Contract

## Creative direction

Steadum is quiet, focused, and performance-oriented, with a chic, simple finish in the manner of Linear and Tailscale (PO, 2026-11-29). Use a near-black canvas, surfaces that sit only just above it and are separated by a faint 1px line, one restrained type family (the font of linear.app), and calm accents — a sage green that reads healthy without shouting, a soft sky blue and a muted gold (PO, 2026-11-29) — kept to lines, text and small marks. No glow, glass, or decorative gradients. Screens are dense and glanceable; this document governs the look and the interaction contract, not the feature set.

## Tokens

- Background: `#0c0e11`; low surface: `#111417`; surface: `#171a1d`; high surface: `#1d2024`; highest surface: `#23262a`.
- Primary accent: `#5fb88d` (sage green; text on it `#0b2016`); secondary: `#7ab3e0` (sky blue; text on it `#0b1a28`); tertiary: `#e3bd5b` (muted gold); error: `#ff7351`. Each reads as text (4.5:1) on every surface, and every 継続マップ (contribution map) level mark is at least 3:1 on its card (checked in `src/ui/style-contract.test.ts`). Tints are `color-mix()` of these tokens, never a copied value.
- The primary green and the error color are close in lightness (1.12:1), so a state is never shown by color alone: success, error and selection always carry a symbol (✓, ×, !) or words as well.
- Surfaces: cards and panels use the low surface with a 1px line of `rgb(255 255 255 / 8%)` (`--color-line`); rows inside a card step up only slightly (surface or high surface). Outlined buttons and chips use a slightly stronger line, `rgb(255 255 255 / 16%)` (`--color-line-strong`). Input boundaries identify the control, so they use `--color-input-line` (the outline color `#747579`), at least 3:1 against every surface (WCAG 1.4.11).
- Type: the font of linear.app — Inter 4 variable (the rsms build, self-hosted, with its `opsz` axis) — for headlines, body and labels, with linear.app's `font-feature-settings: "cv01", "ss03"` (tables of figures add `"zero"`). Japanese falls to the Japanese system fonts (Hiragino Sans, Noto Sans JP, Yu Gothic) before any western system font. Weights 400/510/590 (`--weight-regular/medium/strong`; nothing above 600). Headings stay small (page title 1.5rem, 1.75rem from 1024px; card titles 1rem) with `-0.022em` tracking. Figures are tabular throughout. The typeface, features, weights and tracking are tokens in `tokens.css` (the font file in `src/app/layout.tsx`), so the typeface can be switched back in one place.
- Radius: 6px controls, 8px cards, 10px panels and dialogs; pill only for small status chips and dots.
- Area accents (PO, 2026-11-29): the workout area's accent is the primary green and the meal area's is the secondary sky blue. Every part that marks an area — the filled button, selection, the current navigation item, progress bars, chart lines, the 継続マップ — takes its area's accent (`--color-accent`, switched by `.ui-area--meal`): the meal screens (`/meals/**`), the Today screen's nutrition and meals cards, the Progress screen's nutrition trend and the meal 継続マップ are sky blue; the workout screens, the Today workout card and the workout 継続マップ are green. The brand (the logo's peak, the skip link) stays green, and states keep the tertiary and error colors. Accents mark only areas, the primary action and states (UX-9, PO 2026-11-29): everything else is neutral, on every screen (see Buttons, Links and Focus below). Screens of neither area (Today's frame, Progress's body, Settings) use the default green. Meal stylesheets never name the primary directly (checked in `src/ui/style-contract.test.ts`).
- Buttons (UX-9): outlined secondary buttons and text (ghost) buttons are neutral in both areas — body text (`--color-text`) on a faint grey 1px line (`--color-line-strong`; the label names the button, so the line is decoration, WCAG 1.4.11). Only the primary button and the Today screen's two actions (workout green, meal sky blue, the area marks the PO asked for) carry an accent.
- Links (UX-9): text links (back links, the dates and names in tables and lists, in-text links) are body text (`--color-link`) with a grey underline (`--color-link-underline`, the outline grey) that brightens to the text color on hover. Disclosure toggles (`summary`, such as 「数値で見る」) and the 「自作」 badge are body text. Navigation items are not links in this sense: the current item keeps its area accent.
- Focus (UX-9): the focus ring is a 2px outline in a neutral near the body text (`--color-focus`, the body text color; 14:1 or more on every surface, at least 3:1 required). The loading spinner turns in the muted text color. Secondary buttons, links, toggles, the spinner, the retrying state and every outline never name an accent (checked in `src/ui/style-contract.test.ts`).
- Accents: only the primary button is filled (the Today screen's two actions are the exception the other way: both are outlined on the page background — workout in the primary accent, meal in the secondary — so neither shouts over the other). Secondary actions are outlined (1px line) or text buttons; toggles and chips mark the selected state with a quiet neutral fill, an accent line and accent text, plus a ✓. Selected sidebar items, segments and tabs add a quiet fill and a thin bar in the area accent; the bottom navigation has no fill, only text and a short bar in the area accent. State never rests on color alone.
- Depth: no glow. An outer shadow is allowed only as a faint dark drop under floating surfaces (dialogs, toasts, the floating action on mobile).
- Motion: short (120ms) color/background transitions only; nothing moves under `prefers-reduced-motion`.

## Logo

- The mark is logo D "Calm Pulse" (PO, 2026-11-29): a flat line with one gentle peak, on a 48×48 grid with round caps and joins. One source, `src/ui/logo/marks.ts`, holds its three drawings — regular (stroke 4), 32px (stroke 5.5, higher peak) and 16px (stroke 7) — and the `Logo` component (`src/ui`) picks the drawing by size: below 24px the 16px one, up to 32px the 32px one. Never draw it smaller than 16px.
- The flat lines take the text color (`--color-text`) and only the peak takes the primary accent: green never spreads to the wordmark or a background. On a light background the pair is `#15181b` / `#3f8f69` (the tab icon switches to it under `prefers-color-scheme: light`).
- The wordmark "Steadum" is Inter 590 (`--weight-strong`) with `-0.022em` tracking (`--tracking-heading`), in the text color, 10px right of the mark and centered on it. Keep at least a quarter of the mark's size clear around the lockup. The mark is decorative (`aria-hidden`); the brand name is read from the wordmark.
- Icons follow the App Router file conventions in `src/app` (`icon.svg`, `icon.png`, `favicon.ico`, `apple-icon.png`), written from the same source by `npx tsx src/ui/logo/generate-icons.ts` and committed. The bitmap tab icons and the home-screen icon put the mark on the dark surface (`#171a1d`). No web manifest (spec 3.1-4).

## Layout

- Mobile is the primary interaction surface. Use bottom navigation for Today, Workout, Meals, Progress, and Settings; keep the current task action within thumb reach.
- At 1024px and above, use the reference sidebar and multi-column card layout. Do not preserve desktop columns by shrinking them onto mobile.
- Every list, detail and edit screen is one page frame (UI-4, `Page` in `src/ui`): the area navigation (from the area layout), an optional back link, the title row (the title with a meta line of badges or a date on the left; at most one secondary and one primary action on the right, the primary floating above the bottom navigation on a phone), notices (refused changes, conflicts), the body, and an optional sticky bar. The frame alone sets the spacing, so a title sits at the same place on every screen of its kind. The session, Today, Progress, Settings and the day screens keep their own layout (UX-1). Detail screens read through `ResourceView` (loading, the shared Unavailable, the standard not-found; a failed re-fetch keeps what is shown, input included, and puts a short notice with a retry in the frame's notices, announced through a live region mounted with the data), and an archivable item's last card is the shared `ArchiveSection`, named by its action.
- Today and Progress share one structure (UI-8): cards are grouped under short h2 headings (`Section`, `src/ui`) — Today: 今日の記録 / 目標 / 継続マップ; Progress: 継続マップ / 推移 / 目標 / 種目別 — and every card is the shared card with an h3 title (no feature panel on either). A control for a whole group (the period) sits in the group's header row; below 1024px it takes its own row under the title.
- Every list draws one row (UI-5, `List` and `ListRow` in `src/ui`): exercises, foods, templates, menus, workout history, the workout day's sessions, meal entries and body records. A row sits inside a card, on the row surface with 14px 16px padding and the card's 8px radius. Its parts come in one order: the name line (with an optional trailing figure such as kcal or a duration), muted meta lines, badges, then an optional body (nutrients on demand, totals), a nested list (a session's exercises), the secondary actions (outlined buttons in one row at the end, under the content), the save states, and an inline form an action opened. When a row only opens or picks something, the whole row is the link or button; when it also has actions, the part above them is. The live session's set rows keep their compact actions (UX-1).
- Tap targets are at least 44px (except the 継続マップ grid of small squares, reached by keyboard and by its table instead, UX-7). Forms keep labels visible, support keyboard navigation, and never communicate state by color alone.

## Navigation and URLs

- Each of the five authenticated areas of specification 3.3 is its own route: `/today`, `/workouts`, `/meals`, `/progress`, `/settings`. `/login` stays the unauthenticated entry point.
- `/` redirects to `/today`, the default landing point after sign-in. It is a redirect, not a second spelling of the Today screen: after it resolves, the address bar reads `/today`, so no two areas share a URL and a reload always lands on the same URL it started from.
- Screens that show one day's records carry that day in the URL as a date segment — `/workouts/2026-09-12`, `/meals/2026-09-12`. Omitting the segment means the current day in the user's timezone.
- Contribution heatmap cells are links to the dated URL for their own day and kind: workout cells to the workout record of that date, food cells to the meal record of that date.
- Bottom navigation and sidebar items are links to these routes. Derive the active item from the current URL, not from component state.
- Workouts and Meals each have their own area navigation (UX-1, UX-10), drawn by one shared component (`AreaNav`, `src/ui`): one row of button-shaped links in a thin-lined track above the heading, rendered by the area's layout so it sits at the same place on every screen of the area (the workout session screen leaves it out). Workouts: 記録 / 履歴 / 種目 / テンプレート (Log / History / Exercises / Templates); Meals: 記録 / 食品 / メニュー / 目標 (Log / Foods / Menus / Targets). The current section is a quiet fill with a bar in the area accent, `aria-current="page"` on the section's own screen and `"true"` on a screen inside it. A section's top screen carries no "back to the area" link; detail screens keep their link back to their list.
- Reload, browser back, and browser forward restore the area and the date the URL names. Navigation between areas is never a state-only swap that leaves the address bar unchanged.

## States

Every data-changing surface implements idle, editing, saving, saved, validation error, network error with retained input, retrying, conflict, and destructive confirmation. Every read surface implements loading, populated, empty with next action, partial/unknown nutrition data, and unavailable.

## Create and edit

One rule per kind of thing (UI-6, PO 2026-11-30):

- Definitions (exercises, foods, menus, workout templates, nutrition targets, goals) are created on a page and edited on a page, with an explicit save: the primary button in the form's submit bar (`FormSubmitBar`, sticky on a phone). Nothing is sent before the save, and no "saved automatically" hint is shown. The save carries the item's version; a change made elsewhere meanwhile is a conflict offering the latest or mine. Leaving the page drops input not yet saved without asking; a saved change that could not be sent stays queued, comes back with the page, and leaving the tab asks first.
- Log rows (meal entries, body records) are corrected in place, in a dialog (`Dialog`, a bottom sheet below 1024px); meal entries are added in one too, while the short body record form stays in its card (Today, Body). The correction's state, conflict and retry stay in the row once the dialog is closed; a delete's conflict is answered in the row as well.
- The live workout session and Settings save each field as it changes (per-field autosave).

## Copy

On-screen text is short (PO, 2026-11-29). Information the screen needs (values, states, disclaimers, the reason for an error and the next step) stays; its form gets shorter.

- No standing explanatory paragraphs. If a note is unavoidable, one sentence of at most 40 characters in Japanese (80 in English).
- No runs of 「。」-separated sentences in one place: cut to the point, or split into labels and values or a short list.
- No long inline lists: show a count, the first few items and "n more", chips or a table.
- Actions are buttons, and primary navigation is a button-shaped link, never an underlined link in running text.
- State messages use short fixed phrases (saved, could not save, retry, no data, known values only), with at most one sentence of reason.
- An empty state is a heading and the button for the next action.
- Disclaimers are one small sentence; details go into a disclosure or Settings. Help text is never shown permanently (use `aria-describedby`, or show it on error).
- Japanese and English carry the same amount of information, and accessible names include the visible text (WCAG 2.5.3).

## Out of scope

Do not implement AI Coach, image or barcode meal capture, hydration, HealthKit, notifications, scheduled workouts, heart-rate monitoring, RPE/RIR, or automatic plans. Where a fitness dashboard would put those, show active workout, nutrition, body and contribution information instead (no shortcut cards: PO, 2026-11-29 — the sidebar and bottom navigation already link every area).
