"use client";

import { useTranslations } from "next-intl";

import { useRefusedChanges } from "@/client/use-save-field";
import { Page, ResourceView } from "@/ui";
import { PageError } from "@/ui/save";

import { NEWS_LIST_HREF } from "./model";
import { NewsDeleteSection } from "./news-delete";
import { NewsForm } from "./news-form";
import { NewsListScreen } from "./news-list-screen";
import { useAdminNews } from "./queries";
import { NewsSavedState } from "./state-badge";

export { NewsListScreen };

/** Changes of this page the server refused for a reason no input can show (404...), once at the top (spec 13). */
function RefusedChanges({ slotPrefix }: { slotPrefix: string }) {
  const refused = useRefusedChanges(slotPrefix);
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

/** `/admin/news/new` (DESIGN-9): the form, saved as a draft, scheduled or published at once. */
export function NewNewsScreen() {
  const t = useTranslations("admin.news");
  return (
    <Page layout="form" back={{ href: NEWS_LIST_HREF, label: t("back") }} title={t("newTitle")} notices={<RefusedChanges slotPrefix="admin-news:create" />}>
      <NewsForm mode="create" />
    </Page>
  );
}

/** `/admin/news/[id]` (DESIGN-9): the saved state in the title row, the form, then 削除. An unknown id is "not found". */
export function EditNewsScreen({ id }: { id: string }) {
  const t = useTranslations("admin.news");
  const query = useAdminNews(id);
  const item = query.data ?? null;
  return (
    <Page
      layout="form"
      back={{ href: NEWS_LIST_HREF, label: t("back") }}
      title={t("editTitle")}
      meta={item ? <NewsSavedState item={item} /> : null}
      notices={<RefusedChanges slotPrefix={`admin-news:${id}:`} />}
    >
      <ResourceView query={query} notFound={{ title: t("notFoundTitle"), backHref: NEWS_LIST_HREF, backLabel: t("back") }}>
        {(news) => (
          <>
            <NewsForm mode="edit" item={news} />
            <NewsDeleteSection item={news} />
          </>
        )}
      </ResourceView>
    </Page>
  );
}
