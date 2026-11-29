# Third-party notices

Software and assets from third parties that Steadum ships to the browser or in the production image, other than the npm dependencies listed in `package-lock.json`, are listed here with their licenses.

## Inter (typeface)

- Font: Inter 4.1, variable (`InterVariable-subset.woff2`, Latin subset, `wght` and `opsz` axes)
- Package: `inter-ui@4.1.1` (npm, by the Inter Project), loaded by `src/app/layout.tsx` through `next/font/local` and served by this app
- Copyright: Copyright (c) 2016-2018 The Inter Project Authors (me@rsms.me)
- License: SIL Open Font License 1.1
- License text: `public/licenses/inter-OFL.txt`, served at `/licenses/inter-OFL.txt` (a copy of `node_modules/inter-ui/LICENSE.txt`; `tests/e2e/policy/licenses.spec.ts` checks the two match)

When the `inter-ui` version changes, copy its `LICENSE.txt` over `public/licenses/inter-OFL.txt` and update the version above.
