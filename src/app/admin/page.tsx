import { redirect } from "next/navigation";

import { adminPageGate } from "./guard";

/** `/admin`: the console's first section (DESIGN-9), once the gate has let the admin through; anyone else gets the not-found. */
export default async function AdminPage() {
  if ((await adminPageGate()) === "admin") redirect("/admin/invites");
  // The session could not be checked: the layout shows the connection error with a retry.
  return null;
}
