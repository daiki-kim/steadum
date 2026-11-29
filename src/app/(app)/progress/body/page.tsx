import { getTranslations } from "next-intl/server";

import { BodyRecordsScreen } from "@/features/body";

export async function generateMetadata() {
  const t = await getTranslations("body");
  return { title: `${t("title")} | Steadum` };
}

/** Recording and correcting body composition (spec 8.1), under the Progress area (DESIGN.md Navigation and URLs). */
export default function Page() {
  return <BodyRecordsScreen />;
}
