"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { Button, Card, EmptyState, Loading, Unavailable } from "@/ui";

import { BodyRecordForm } from "./body-record-form";
import { BodyRecordList } from "./body-record-list";
import { BodyRefusedChanges } from "./body-refused-changes";
import { bodyListKey, fetchBodyList } from "./queries";

import "./body.css";

/** `/progress/body`: record body composition and correct or delete past records (spec 8.1). */
export function BodyRecordsScreen() {
  const t = useTranslations("body");
  const records = useInfiniteQuery({
    queryKey: bodyListKey,
    queryFn: ({ pageParam }) => fetchBodyList(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.date : undefined),
  });

  const firstPage = records.data?.pages[0];
  const items = records.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <div className="body-screen__head">
        <Link className="body-screen__back" href="/progress">
          {t("backToProgress")}
        </Link>
        <h1 className="ui-page-title">{t("title")}</h1>
      </div>
      <BodyRefusedChanges />
      {records.isPending ? (
        <Loading />
      ) : records.isError && !firstPage ? (
        <Unavailable onRetry={() => void records.refetch()} />
      ) : (
        <div className="body-screen">
          <Card title={t("entry.title")} region feature className="body-screen__entry">
            <BodyRecordForm today={firstPage!.today} />
          </Card>
          <Card title={t("list.title")} region className="body-screen__list">
            {items.length === 0 ? (
              <EmptyState title={t("list.emptyTitle")} headingLevel={3} />
            ) : (
              <>
                <BodyRecordList records={items} />
                {records.hasNextPage ? (
                  <Button variant="secondary" block busy={records.isFetchingNextPage} onClick={() => void records.fetchNextPage()}>
                    {t("list.loadMore")}
                  </Button>
                ) : null}
              </>
            )}
            {records.isError ? <Unavailable onRetry={() => void records.refetch()} /> : null}
          </Card>
        </div>
      )}
    </>
  );
}
