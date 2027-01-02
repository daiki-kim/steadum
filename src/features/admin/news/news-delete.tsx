"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { useSaveAction } from "@/client/use-save-field";
import { Button, Card, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, SaveStatus } from "@/ui/save";

import { ADMIN_NEWS_KEY, adminNewsKey, adminNewsPath, NEWS_LIST_HREF, type AdminNews } from "./model";

/**
 * 削除 (DESIGN-9), the last card of the edit page: a hard delete, published or not, behind the
 * danger confirm. It carries the version on screen when the admin confirmed; a change made
 * elsewhere meanwhile is a conflict that offers the latest (keep the item) or mine (delete it anyway).
 */
export function NewsDeleteSection({ item }: { item: AdminNews }) {
  const t = useTranslations("admin.news");
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const latest = useRef(item);
  useEffect(() => {
    latest.current = item;
  });
  // A deleted item's own read is not refetched (it would only be a 404); once the page is left it is dropped.
  const removed = useRef(false);
  const remove = useSaveAction({
    slot: `admin-news:${item.id}:delete`,
    label: t("delete.label"),
    request: () => ({ method: "DELETE", path: adminNewsPath(item.id), body: { version: latest.current.version } }),
    confirm: true,
    onSaved: () => {
      removed.current = true;
      queryClient.setQueryData<AdminNews[]>(ADMIN_NEWS_KEY, (list) => list?.filter((entry) => entry.id !== item.id));
      void queryClient.invalidateQueries({ queryKey: ADMIN_NEWS_KEY, exact: true });
      toast.show(t("delete.done"));
      router.push(NEWS_LIST_HREF);
    },
  });
  useEffect(() => {
    const key = adminNewsKey(item.id);
    return () => {
      if (removed.current) queryClient.removeQueries({ queryKey: key, exact: true });
    };
  }, [queryClient, item.id]);
  // Refused as changed elsewhere: re-read the item, so "delete anyway" is chosen seeing the other change.
  const conflicted = remove.conflict !== null;
  useEffect(() => {
    if (conflicted) void queryClient.invalidateQueries({ queryKey: adminNewsKey(item.id), exact: true });
  }, [conflicted, queryClient, item.id]);

  const current = remove.conflict?.current as Partial<AdminNews> | undefined;
  return (
    <Card title={t("delete.title")} region>
      <div className="adm-news-delete">
        <div className="adm-news-delete__actions">
          <Button variant="danger" onClick={remove.run} busy={remove.state === "saving" || remove.state === "retrying"}>
            {t("delete.action")}
          </Button>
          <SaveStatus state={remove.state} label={t("delete.label")} reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
        </div>
        {remove.conflict ? (
          <ConflictNotice
            label={t("delete.label")}
            latest={current?.titleJa ?? "—"}
            mine={t("delete.mine")}
            onUseLatest={() => {
              remove.conflict?.useLatest();
              void queryClient.invalidateQueries({ queryKey: adminNewsKey(item.id), exact: true });
            }}
            onKeepMine={remove.conflict.keepMine ?? undefined}
          />
        ) : null}
      </div>
      <ConfirmDialog
        open={remove.confirming}
        title={t("delete.confirmTitle")}
        description={t("delete.confirmBody", { title: item.titleJa })}
        confirmLabel={t("delete.confirm")}
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </Card>
  );
}
