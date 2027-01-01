"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { ArchiveSection, Badge, Button, Card, Checkbox, EmptyState, FloatingAction, List, ListRow, Page, ResourceView, useDialogPresence } from "@/ui";
import { PageError } from "@/ui/save";

import { MenuAddDialog } from "./menu-add-dialog";
import { MenuForm } from "./menu-form";
import { menuPath, type Menu } from "./model";
import { MenuTableSource, MenuTotals, useToday } from "./parts";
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
    <ListRow
      // A long menu name wraps between phrases (FIX-30).
      title={<span className="mn-menu-name">{menu.name}</span>}
      meta={t("foodCount", { count: menu.items.length })}
      badges={menu.archived ? <Badge tone="archived">{tFoods("badge.archived")}</Badge> : undefined}
      href={menuHref(menu.id)}
      body={<MenuTotals totals={menu.totals} label={t("totalsOf", { name: menu.name })} />}
      actions={
        menu.archived ? undefined : (
          <Button variant="secondary" aria-label={t("addToMealsLabel", { name: menu.name })} onClick={() => onAdd(menu)}>
            {t("addToMeals")}
          </Button>
        )
      }
    />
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
  // The dialog stays mounted while it leaves, so it runs its exit (DESIGN.md Motion).
  const addPresence = useDialogPresence(adding);
  const archivedId = useId();
  const menus = useMenus(showArchived);
  // Whether there is a menu to add, from the live list alone: it does not change (or reload) when "show archived" toggles.
  const live = useMenus(false);

  return (
    <Page title={t("title")} primary={<FloatingAction href={NEW_MENU_HREF}>{t("create")}</FloatingAction>}>
      <Card>
        <div className="mn-toolbar">
          {/* Only with a menu to add: without one it would open on "No menus yet" (FIX-27). */}
          {live.data?.some((menu) => !menu.archived) ? (
            <Button variant="secondary" onClick={() => setAdding({})}>
              {t("adder.open")}
            </Button>
          ) : null}
          <Checkbox id={archivedId} label={t("list.showArchived")} checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
        </div>
        <ResourceView query={menus} headingLevel={3}>
          {(list) =>
            list.length === 0 ? (
              // No action: the create is the screen's primary, already on screen (FIX-27).
              <EmptyState headingLevel={3} title={t("list.emptyTitle")} />
            ) : (
              <>
                <List columns={2} aria-label={t("list.label")}>
                  {list.map((menu) => (
                    <MenuRow key={menu.id} menu={menu} onAdd={(picked) => setAdding({ menuId: picked.id })} />
                  ))}
                </List>
                <MenuTableSource items={list.flatMap((menu) => menu.items)} />
              </>
            )
          }
        </ResourceView>
      </Card>
      {addPresence.shown ? (
        <MenuAddDialog open={addPresence.open} onExited={addPresence.onExited} date={today} initialMenuId={addPresence.shown.menuId} onClose={() => setAdding(null)} />
      ) : null}
    </Page>
  );
}

/** `/meals/menus/new`. */
export function NewMenuScreen() {
  const t = useTranslations("menus");
  return (
    <Page layout="form" back={{ href: MENUS_HREF, label: t("backToList") }} title={t("newTitle")} notices={<RefusedChanges slotPrefix="menus:create" />}>
      <Card>
        <MenuForm mode="create" />
      </Card>
    </Page>
  );
}

function MenuArchive({ menu }: { menu: Menu }) {
  const t = useTranslations("menus");
  return (
    <ArchiveSection
      item={menu}
      slot={`menus:${menu.id}`}
      path={menuPath(menu.id)}
      invalidates={[[...MENUS_KEY]]}
      label={t("archive.label")}
      restoreLabel={t("archive.restoreLabel")}
      description={t("archive.description")}
      archivedNote={t("archive.archivedNote")}
    />
  );
}

/**
 * `/meals/menus/[id]`: edit the menu (the page's one primary, the form's save), add it to today's meals
 * from the title row's secondary button (the same dialog as the list's, FIX-30), and the archive card last. Read states come from `ResourceView`: loading,
 * unavailable (retry), not found (404 for unknown and other users' ids
 * alike, spec 4.2).
 */
export function MenuDetailScreen({ id }: { id: string }) {
  const t = useTranslations("menus");
  const today = useToday();
  const tFoods = useTranslations("foods");
  const query = useMenu(id);
  const menu = query.data ?? null;
  const [adding, setAdding] = useState(false);
  const addPresence = useDialogPresence(adding ? true : null);
  return (
    <Page
      layout="form"
      back={{ href: MENUS_HREF, label: t("backToList") }}
      title={menu ? menu.name : t("detail.title")}
      meta={
        menu?.archived ? (
          <span className="ui-badges">
            <Badge tone="archived">{tFoods("badge.archived")}</Badge>
          </span>
        ) : null
      }
      secondary={
        menu && !menu.archived ? (
          // Named by its text alone: the menu is the page's title (WCAG 2.5.3).
          <Button variant="secondary" onClick={() => setAdding(true)}>
            {t("addToMeals")}
          </Button>
        ) : null
      }
      notices={<RefusedChanges slotPrefix={`menus:${id}:`} />}
    >
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: MENUS_HREF, backLabel: t("backToList") }}>
        {(menu) => (
          <>
            <Card title={t("detail.editTitle")} region>
              <MenuForm mode="edit" menu={menu} />
            </Card>
            <MenuArchive menu={menu} />
            {addPresence.shown && !menu.archived ? (
              <MenuAddDialog open={addPresence.open} onExited={addPresence.onExited} date={today} initialMenuId={menu.id} onClose={() => setAdding(false)} />
            ) : null}
          </>
        )}
      </ResourceView>
    </Page>
  );
}
