import { redirect } from "next/navigation";

import { areaHref } from "@/ui/shell/nav";

/**
 * The default landing point is Today (spec 3.3). A redirect, not a second
 * spelling of the Today screen: the address bar reads `/today` afterwards.
 */
export default function RootPage() {
  redirect(areaHref("today"));
}
