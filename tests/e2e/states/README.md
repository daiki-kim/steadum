# Screen-state coverage (B-062)

For each screen state the design requires, this lists the E2E tests that reproduce and check it.
Locations are paths relative to `tests/e2e/` with line numbers as of B-062. If a line moves, search by test name.
`states.spec.ts` in this directory holds only the states no existing test reproduced.

## States (Critical states)

| Area | State | Test that reproduces it |
| --- | --- | --- |
| Authentication | loading | `states/states.spec.ts:61` loading: Google's button is announced as loading, then signing in is announced… |
| Authentication | denied without account disclosure | `states/states.spec.ts:87` denied: … does not disclose the account that tried. The E2E production build cannot create a credential signed by Google, so the denial is simulated with "an invalidly signed credential carrying an email address and a name". Integration (`tests/integration/auth/login.test.ts`, "the bodies are byte-for-byte identical") guarantees that the response bodies for not allow-listed, bad signature, expired, wrong audience and malformed values are identical to the byte |
| Authentication | retry | `auth/login.spec.ts:62` rejected → retry, `:73` connection failure → resent by retry, `:88` Google fails to load → retry |
| Today | empty | `today/today.spec.ts:153` a new account: every part says what to do next |
| Today | partial nutrients | `today/today.spec.ts:59` (known values only), `cross/partial-totals.spec.ts:56` |
| Today | active workout | `today/today.spec.ts:183` … back on Today it is in progress with resume, `:200` resume/discard of the session in progress |
| Today | unsent changes | `today/today.spec.ts:293` (body), `:317` (adding a menu) |
| Workout | previous target absent/present | `workouts/session-screen.spec.ts:85` (bench press shows the previous working sets; curl shows the "no previous record, so no target" message) |
| Workout | autosave lifecycle | `workouts/session-screen.spec.ts:186` (autosave of name and note, then reload), `:282`・`:316` (offline → recovery), `save.spec.ts:191` (saving → saved) |
| Workout | conflict | `workouts/session-screen.spec.ts:336` (deleting a set), `:364` (name), `:649` (removing an exercise) |
| Workout | completion confirmation | `workouts/session-screen.spec.ts:384` (confirm completing with no working sets), `:602` (422 from the server's check), `:484`–`:564` (completion gate) |
| Meals | unknown nutrient | `meals/day-screen.spec.ts:105` (no data), `meals/future-and-no-data.spec.ts:104`, `foods/catalog-screen.spec.ts:128` |
| Meals | quantity validation | `states/states.spec.ts:111` (add dialog: empty, 0, over the limit, too many decimals), `menus/menus.spec.ts:208` (amount when adding a menu) |
| Meals | menu expansion | `meals/menu-add.spec.ts:61`・`:91`・`:110`, `menus/menus.spec.ts:155`・`:184` |
| Meals | historical target | `meals/targets-screen.spec.ts:63` (§17.2 a past day uses the target in force then) |
| Progress | no data | `progress/progress.spec.ts:178` (trends), `heatmap/heatmap.spec.ts:192` (map), `workouts/progress.spec.ts:172` (per exercise) |
| Progress | single point | `states/states.spec.ts:151` (a single point of body and nutrition) |
| Progress | period switch | `progress/values.spec.ts:147`, `progress/progress.spec.ts:76` (kept in the URL) |
| Progress | accessible tabular alternative | `progress/progress.spec.ts:76`・`:135` (show as numbers), `heatmap/heatmap.spec.ts:101` (keyboard on the map), `workouts/progress.spec.ts:59` |
| Settings | incomplete metabolism inputs | `settings/metabolism.spec.ts:164` |
| Settings | export progress | `settings/export.spec.ts:107` (in progress → failure → retry), `:153` (401) |
| Settings | reauthentication | `settings/account-deletion.spec.ts:103`, `:273` (reauthentication expired), `:316` (no response → retry) |
| Settings | destructive confirmation | `settings/account-deletion.spec.ts:103` (typing the confirmation text), `:209` (cancel) |

## Screens (Required screens)

| Area | Screen | Test that reproduces it |
| --- | --- | --- |
| Authentication | Google sign-in / access denied | `auth/login.spec.ts`, `states/states.spec.ts:87`, `visual/screens.spec.ts` (login) |
| Today | daily overview and quick entry | `today/today.spec.ts`, `visual/screens.spec.ts` (today) |
| Workout | catalog / templates / active session / history / exercise progress | `exercises/catalog-screen.spec.ts`, `templates/screens.spec.ts`, `workouts/session-screen.spec.ts`, `workouts/progress.spec.ts:197`・`:59`, `visual/screens.spec.ts` (session) |
| Meals | day log / food search・editor / menus / nutrition targets | `meals/day-screen.spec.ts`, `foods/catalog-screen.spec.ts`, `menus/menus.spec.ts`, `meals/targets-screen.spec.ts`, `visual/screens.spec.ts` (meals) |
| Progress | body chart / body goal / contributions | `progress/progress.spec.ts:135`, `goals/body-goals.spec.ts:65`, `heatmap/heatmap.spec.ts`, `visual/screens.spec.ts` (progress) |
| Settings | list / locale・timezone / metabolism / export / deletion | `settings/index.spec.ts` (the list), `settings/locale.spec.ts`, `settings/account.spec.ts`, `settings/metabolism.spec.ts`, `settings/export.spec.ts`, `settings/account-deletion.spec.ts`, `visual/screens.spec.ts` (settings) |

## Requirements shared by every screen

| Requirement | Test that reproduces it |
| --- | --- |
| Japanese and English | the `English` describe of each screen, `shell.spec.ts:158`, `visual/screens.spec.ts` (ja and en) |
| Mobile and desktop | the `mobile (390px)` describe of each screen, `shell.spec.ts:100`, `cross/tap-spacing.spec.ts`, `visual/screens.spec.ts` (390px and 1280px), `states/states.spec.ts:291` (at 390/1024/1280px in en, the "known values only" mark and the per-meal add buttons fit their box on one line), `:330` (at 390px no cell is cut at the edge of the contribution map), `:361` (at 1024/1280px on the meals screen, the fixed add button does not cover the content even when scrolled to the bottom), `:400` (at 390px in ja and en, every button on Today, the session, meals, progress and settings with records fits its box on one line) |
| Keyboard focus order | `cross/keyboard.spec.ts`, `shell.spec.ts:67`・`:83`・`:190`, `ui.spec.ts:131` |
| Same words for the same state (UI-2) | `states/resource-copy.spec.ts` (not found on every detail screen, the shared unavailable body, a delete confirmation, en singular counts; ja and en, 390px and 1280px), `tests/unit/i18n/copy-consistency.test.ts` (the same rules over every message) |
| Accessible names | every test that looks elements up with `getByRole(…, { name })` (without a name the element is not found and the test fails) |
| reduced-motion | `states/states.spec.ts:199` (shared components), `:226` (on Today, workouts, exercises, templates, meals, foods, progress and settings, no element moves under reduce; without the preference at least one does) |

## Visual snapshots

`visual/screens.spec.ts` captures Today, workouts (session), meals, progress, the Settings list and each Settings page (DESIGN-6: BMR・TDEE complete, BMR only and missing) and login at 390px / 1280px in ja / en.
The baseline images are in `visual/__screenshots__/darwin/`. They are captured only on macOS (B-062).
After an intended visual change, retake them with `npx playwright test tests/e2e/visual --update-snapshots` and check every changed png by eye before committing.
