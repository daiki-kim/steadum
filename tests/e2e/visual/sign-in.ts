import type { BrowserContext } from "@playwright/test";

import { quietNews } from "../news/support";
import { signIn as signInUser, signUp as signUpUser, type SignedInUser } from "../support/login";

/**
 * The sign-ins of the visual snapshots (B-062): as tests/e2e/support/login.ts,
 * with the news read far into the future (NEWS-3), so news another test of the
 * run publishes never draws the bell's dot into a baseline. The news
 * snapshots (./news.spec.ts) set their own read state.
 */
export async function signIn(context: BrowserContext, options?: Parameters<typeof signInUser>[1]): Promise<SignedInUser> {
  const me = await signInUser(context, options);
  await quietNews(me.userId);
  return me;
}

export async function signUp(context: BrowserContext, options?: Parameters<typeof signUpUser>[1]): Promise<SignedInUser> {
  const me = await signUpUser(context, options);
  await quietNews(me.userId);
  return me;
}
