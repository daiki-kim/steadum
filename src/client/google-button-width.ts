/**
 * The width Google's pill button gets where the card has room. GIS draws the pill exactly as wide as
 * asked, inside an iframe 20px wider and 44px high whose -2px / -10px margins let it overhang the host by
 * 10px on each side (300×44 around 280×40; FIX-11, tests/e2e/settings/account-deletion-google-button.spec.ts):
 * the host and its row are as wide as the pill, and the cards' padding takes the overhang.
 */
export const GOOGLE_BUTTON_WIDTH = 280;

/**
 * The width to ask Google's `renderButton` for: never more than the row the button's host sits in, which
 * is narrower than 280px on a 320px phone, where a wider button stuck out of its card and the page scrolled
 * sideways (FIX-19 on /login, FIX-21 on the withdrawal re-authentication). Measure while the host is
 * still empty: once a button is in it, the row can grow to fit that button. An unmeasured row (0, no
 * layout) or a host with no row gets the usual width.
 */
export function googleButtonWidth(host: HTMLElement): number {
  const room = Math.floor(host.parentElement?.clientWidth ?? 0);
  return room > 0 ? Math.min(GOOGLE_BUTTON_WIDTH, room) : GOOGLE_BUTTON_WIDTH;
}
