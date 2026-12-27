"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

import { useQueueSuccess } from "@/client/use-queue-success";
import type { BodyRecord } from "@/shared/body";
import { Button, Card, EmptyState, LogLayout, Page, ResourceView, useListPresence } from "@/ui";

import { BodyRecordForm } from "./body-record-form";
import { BodyRecordList } from "./body-record-list";
import { BodyRefusedChanges } from "./body-refused-changes";
import { bodyEntrySlot, bodyListKey, fetchBodyList } from "./queries";

import "./body.css";

const NO_RECORDS: readonly BodyRecord[] = [];
const recordKey = (record: BodyRecord) => record.date;
const DELETE_SLOT = /^body-delete:(.+)$/;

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
  const items = useMemo(() => records.data?.pages.flatMap((page) => page.items) ?? NO_RECORDS, [records.data]);
  // A record the user logs enters; one they delete fades out, then leaves (DESIGN.md Motion, M6). A record is its day.
  const presence = useListPresence(items, recordKey);
  useQueueSuccess((job, data) => {
    if (job.slot.startsWith(bodyEntrySlot(""))) presence.markAdded((data as BodyRecord).date);
    const deleted = DELETE_SLOT.exec(job.slot)?.[1];
    if (deleted) presence.markRemoved(deleted);
  });

  return (
    <Page back={{ href: "/progress", label: t("backToProgress") }} title={t("title")} notices={<BodyRefusedChanges />}>
      <ResourceView query={{ data: firstPage, isPending: records.isPending, isError: records.isError, refetch: records.refetch }}>
        {(first) => (
          <LogLayout
            side={
              <Card title={t("entry.title")} region feature className="body-screen__entry">
                <BodyRecordForm today={first.today} />
              </Card>
            }
          >
            <Card title={t("list.title")} region className="body-screen__list">
              {presence.rows.length === 0 ? (
                <EmptyState title={t("list.emptyTitle")} headingLevel={3} />
              ) : (
                <>
                  <BodyRecordList rows={presence.rows} />
                  {records.hasNextPage ? (
                    <Button variant="secondary" block busy={records.isFetchingNextPage} onClick={() => void records.fetchNextPage()}>
                      {t("list.loadMore")}
                    </Button>
                  ) : null}
                </>
              )}
            </Card>
          </LogLayout>
        )}
      </ResourceView>
    </Page>
  );
}
