"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useRefusedChanges, useSaveAction } from "@/client/use-save-field";
import { BackLink, Badge, Button, Card, Checkbox, EmptyState, FloatingAction, Loading, NotFound, Unavailable, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { MenuAddDialog, MenuAddPanel } from "./menu-add-dialog";
import { MenuForm } from "./menu-form";
import { menuPath, type Menu } from "./model";
import { MenuTotals, useToday } from "./parts";
import { MENUS_KEY, useMenu, useMenus } from "./queries";
import { menuHref, MENUS_HREF, NEW_MENU_HREF } from "./routes";

import "@/features/foods/foods.css";
import "./menus.css";

/** Changes of this screen the server refused for a reason no input can show (404, 403...), once at the top (spec 13). */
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

function MenuRow({ menu, onAdd }: { menu: Menu; onAdd: (menu: Menu) => void }) {
  const t = useTranslations("menus");
  const tFoods = useTranslations("foods");
  return (
    <li className="mn-row">
      <Link className="fd-row__target" href={menuHref(menu.id)}>
        <span className="fd-row__name">{menu.name}</span>
        <span className="fd-row__meta">{t("foodCount", { count: menu.items.length })}</span>
        {menu.archived ? (
          <span className="ui-badges">
            <Badge tone="archived">{tFoods("badge.archived")}</Badge>
          </span>
        ) : null}
        <MenuTotals totals={menu.totals} label={t("totalsOf", { name: menu.name })} />
      </Link>
      {menu.archived ? null : (
        <div className="mn-row__actions">
          <Button variant="secondary" aria-label={t("addToMealsLabel", { name: menu.name })} onClick={() => onAdd(menu)}>
            {t("addToMeals")}
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * `/meals/menus`: the owner's menus with their totals (spec 7.5), the way to
 * create one, and "Add to meals" to expand a menu into today's meals.
 */
export function MenuListScreen() {
  const t = useTranslations("menus");
  const today = useToday();
  const [showArchived, setShowArchived] = useState(false);
  const [adding, setAdding] = useState<{ menuId?: string } | null>(null);
  const archivedId = useId();
  const menus = useMenus(showArchived);

  let content: ReactNode;
  if (menus.isPending) {
    content = <Loading />;
  } else if (menus.isError && !menus.data) {
    content = <Unavailable onRetry={() => void menus.refetch()} />;
  } else if (menus.data!.length === 0) {
    content = (
      <EmptyState
        headingLevel={3}
        title={t("list.emptyTitle")}
        action={
          <Link className="ui-button ui-button--secondary" href={NEW_MENU_HREF}>
            {t("create")}
          </Link>
        }
      />
    );
  } else {
    content = (
      <ul className="mn-list" aria-label={t("list.label")}>
        {menus.data!.map((menu) => (
          <MenuRow key={menu.id} menu={menu} onAdd={(picked) => setAdding({ menuId: picked.id })} />
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className="fd-header">
        <div>
          <h1 className="ui-page-title fd-header__title">{t("title")}</h1>
        </div>
        <FloatingAction href={NEW_MENU_HREF}>{t("create")}</FloatingAction>
      </div>
      <Card>
        <div className="mn-toolbar">
          <Button variant="secondary" onClick={() => setAdding({})}>
            {t("adder.open")}
          </Button>
          <Checkbox id={archivedId} label={t("list.showArchived")} checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
        </div>
        {content}
      </Card>
      {adding ? <MenuAddDialog date={today} initialMenuId={adding.menuId} onClose={() => setAdding(null)} /> : null}
    </>
  );
}

/** `/meals/menus/new`. */
export function NewMenuScreen() {
  const t = useTranslations("menus");
  return (
    <>
      <BackLink href={MENUS_HREF}>{t("backToList")}</BackLink>
      <h1 className="ui-page-title">{t("newTitle")}</h1>
      <RefusedChanges slotPrefix="menus:create" />
      <Card>
        <MenuForm mode="create" />
      </Card>
    </>
  );
}

function ArchiveControls({ menu }: { menu: Menu }) {
  const t = useTranslations("menus");
  const toast = useToast();
  const latest = useRef(menu);
  useEffect(() => {
    latest.current = menu;
  });
  const archive = useSaveAction({
    slot: `menus:${menu.id}:archive`,
    label: t("archive.label"),
    request: () => ({ method: "PATCH", path: menuPath(menu.id), body: { version: latest.current.version, archived: true } }),
    confirm: true,
    invalidates: [[...MENUS_KEY]],
    onSaved: () => toast.show(t("archive.done", { name: latest.current.name })),
  });
  const restore = useSaveAction({
    slot: `menus:${menu.id}:restore`,
    label: t("archive.restoreLabel"),
    request: () => ({ method: "PATCH", path: menuPath(menu.id), body: { version: latest.current.version, archived: false } }),
    invalidates: [[...MENUS_KEY]],
    onSaved: () => toast.show(t("archive.restored", { name: latest.current.name })),
  });
  const pending = (action: typeof archive) => action.state !== "idle" && action.state !== "saved";
  const showRestore = pending(restore) || (!pending(archive) && menu.archived);
  const action = showRestore ? restore : archive;
  const label = showRestore ? t("archive.restoreLabel") : t("archive.label");
  const stateText = (current: unknown) => ((current as Partial<Menu> | undefined)?.archived ? t("archive.stateArchived") : t("archive.stateActive"));
  return (
    <div className="fd-archive">
      {menu.archived ? null : <p className="ui-field__hint">{t("archive.hint")}</p>}
      <div className="fd-actions">
        <Button variant={showRestore ? "secondary" : "danger"} onClick={action.run} busy={action.state === "saving" || action.state === "retrying"}>
          {showRestore ? t("archive.restore") : t("archive.action")}
        </Button>
        <SaveStatus state={action.state} label={label} reason={action.reason} onRetry={action.retry} onDiscard={action.discard} />
      </div>
      {action.conflict ? (
        <ConflictNotice
          label={label}
          latest={stateText(action.conflict.current)}
          mine={showRestore ? t("archive.mineRestore") : t("archive.mineArchive")}
          onUseLatest={action.conflict.useLatest}
          onKeepMine={action.conflict.keepMine ?? undefined}
        />
      ) : null}
      <ConfirmDialog
        open={archive.confirming}
        title={t("archive.title", { name: menu.name })}
        description={t("archive.description")}
        confirmLabel={t("archive.confirm")}
        onConfirm={archive.confirm}
        onCancel={archive.cancel}
      />
    </div>
  );
}

/**
 * `/meals/menus/[id]`: edit the menu, add it to today's meals, archive or
 * restore it. Read states: loading, unavailable (retry), not found (404 for
 * unknown and other users' ids alike, spec 4.2).
 */
export function MenuDetailScreen({ id }: { id: string }) {
  const t = useTranslations("menus");
  const today = useToday();
  const tFoods = useTranslations("foods");
  const query = useMenu(id);
  let body: ReactNode;
  if (query.isPending) {
    body = <Loading />;
  } else if (query.isError) {
    body = <Unavailable onRetry={() => void query.refetch()} />;
  } else if (query.data === null) {
    body = (
      <NotFound title={t("detail.notFoundTitle")} backHref={MENUS_HREF} backLabel={t("backToList")} />
    );
  } else {
    const menu = query.data;
    body = (
      <>
        <div className="fd-header">
          <div>
            <h1 className="ui-page-title fd-header__title">{menu.name}</h1>
            {menu.archived ? (
              <span className="ui-badges">
                <Badge tone="archived">{tFoods("badge.archived")}</Badge>
              </span>
            ) : null}
          </div>
        </div>
        <RefusedChanges slotPrefix={`menus:${menu.id}:`} />
        {menu.archived ? null : (
          <Card title={t("detail.addTitle")} region>
            <MenuAddPanel date={today} initialMenuId={menu.id} />
          </Card>
        )}
        <Card title={t("detail.editTitle")} region>
          <MenuForm mode="edit" menu={menu} />
        </Card>
        <Card title={menu.archived ? t("archive.restore") : t("archive.action")} region>
          <ArchiveControls menu={menu} />
        </Card>
      </>
    );
  }
  return (
    <>
      <BackLink href={MENUS_HREF}>{t("backToList")}</BackLink>
      {query.isPending || query.isError || query.data === null ? <h1 className="ui-page-title">{t("detail.title")}</h1> : null}
      {body}
    </>
  );
}
