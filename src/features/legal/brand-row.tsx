import { Logo } from "@/ui";

import "./legal.css";

/**
 * The logo row at the top of the pages that stand outside the app frame: the policy pages and the
 * signed-out 404 (FIX-30). The column it sits in sets its width.
 */
export function BrandRow() {
  return (
    <header className="legal-brand">
      <Logo size={24} />
    </header>
  );
}
