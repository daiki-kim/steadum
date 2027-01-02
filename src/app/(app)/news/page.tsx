import { getTranslations } from "next-intl/server";

import { NewsScreen } from "@/features/news";

export async function generateMetadata() {
  const t = await getTranslations("news");
  return { title: `${t("title")} | Steadum` };
}

/** `/news` (spec 3.3, DESIGN-9): the service's news, outside the five areas; the bell in the chrome is current. */
export default function NewsPage() {
  return <NewsScreen />;
}
