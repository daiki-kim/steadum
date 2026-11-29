"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useRefusedChanges, useSaveAction } from "@/client/use-save-field";
import { Button, Card, EmptyState, Loading, Unavailable, useToast } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

import { FoodBrowser } from "./food-browser";
import { FoodForm } from "./food-form";
import { filtersToSearchParams, foodName, servingLabel, type Food, type FoodFilters } from "./model";
import { BackLink, FoodBadges, NutrientList, usePer100 } from "./parts";
import { FOODS_KEY, foodPath, useFood } from "./queries";
import { foodHref, FOODS_HREF, newFoodHref, resumeAddHref, type ReturnToAdd } from "./routes";
import { ServingsEditor } from "./servings-editor";

import "./foods.css";

/**
 * Changes of this screen the server refused for a reason no input can show
 * (404, 403, a reorder over changed candidates...), once at the top (spec 13).
 */
function RefusedChanges({ slotPrefix }: { slotPrefix: string }) {
  const t = useTranslations("foods");
  const refused = useRefusedChanges(slotPrefix);
  return (
    <>
      {refused.map((change) => (
        <PageError
          key={change.slot}
          kind={change.kind}
          description={change.kind === "conflict" && change.slot.endsWith(":servings:order") ? t("servings.changed") : undefined}
          onDismiss={change.discard}
        />
      ))}
    </>
  );
}

/**
 * `/meals/foods`: the catalog with search. The filters live in the URL query
 * (`?q=&archived=1`), so a reload keeps them. They are written with
 * `history.replaceState`: typing must not add a history entry per key or
 * re-render the server page.
 */
export function FoodCatalogScreen({ initialFilters }: { initialFilters: FoodFilters }) {
  const t = useTranslations("foods");
  const [filters, setFilters] = useState(initialFilters);
  const onFiltersChange = (next: FoodFilters) => {
    setFilters(next);
    const query = filtersToSearchParams(next).toString();
    window.history.replaceState(window.history.state, "", query ? `${FOODS_HREF}?${query}` : FOODS_HREF);
  };
  const createLink = (className: string, query = "") => (
    <Link className={`ui-button ui-button--primary ${className}`} href={newFoodHref({ name: query })}>
      {t("create")}
    </Link>
  );
  // On a phone the create action floats above the bottom navigation (thumb reach); from 1024px it sits in the header.
  return (
    <div className="fd-page--floating-action">
      <BackLink href="/meals">{t("backToMeals")}</BackLink>
      <div className="fd-header">
        <div>
          <h1 className="ui-page-title fd-header__title">{t("title")}</h1>
        </div>
        {createLink("fd-create")}
      </div>
      <Card>
        <FoodBrowser filters={filters} onFiltersChange={onFiltersChange} action={{ kind: "link", href: (food) => foodHref(food.id) }} allowArchived emptyAction={(query) => createLink("", query)} />
      </Card>
    </div>
  );
}

/**
 * `/meals/foods/new`. `name` is the search text that found nothing (UX-3).
 * Reached from "Add food" (`returnTo`), the way back is that day, and once
 * created the add goes on there: the day opens "Add food" for the same
 * meal on the new food's amount step. The day replaces this screen
 * in the history, so "Back" does not come back to an emptied form.
 */
export function NewFoodScreen({ name = "", returnTo = null }: { name?: string; returnTo?: ReturnToAdd | null }) {
  const t = useTranslations("foods");
  const router = useRouter();
  return (
    <>
      {returnTo ? <BackLink href={`/meals/${returnTo.date}`}>{t("backToMeals")}</BackLink> : <BackLink href={FOODS_HREF}>{t("backToCatalog")}</BackLink>}
      <h1 className="ui-page-title">{t("newTitle")}</h1>
      <RefusedChanges slotPrefix="foods:create" />
      <Card>
        <FoodForm mode="create" initialName={name} onCreated={returnTo ? (created) => router.replace(resumeAddHref(returnTo, created.id)) : undefined} />
      </Card>
    </>
  );
}

function ArchiveControls({ food }: { food: Food }) {
  const t = useTranslations("foods");
  const toast = useToast();
  // The request is built when the action runs, from the version on screen then.
  const latest = useRef(food);
  useEffect(() => {
    latest.current = food;
  });
  const archive = useSaveAction({
    slot: `foods:${food.id}:archive`,
    label: t("archive.label"),
    request: () => ({ method: "PATCH", path: foodPath(food.id), body: { version: latest.current.version, archived: true } }),
    confirm: true,
    invalidates: [[...FOODS_KEY]],
    onSaved: () => toast.show(t("archive.done", { name: latest.current.name })),
  });
  const restore = useSaveAction({
    slot: `foods:${food.id}:restore`,
    label: t("archive.restoreLabel"),
    request: () => ({ method: "PATCH", path: foodPath(food.id), body: { version: latest.current.version, archived: false } }),
    invalidates: [[...FOODS_KEY]],
    onSaved: () => toast.show(t("archive.restored", { name: latest.current.name })),
  });
  // While one of them waits for a choice (conflict) or a retry, it stays the one shown.
  const pending = (action: typeof archive) => action.state !== "idle" && action.state !== "saved";
  const showRestore = pending(restore) || (!pending(archive) && food.archived);
  const action = showRestore ? restore : archive;
  const label = showRestore ? t("archive.restoreLabel") : t("archive.label");
  const stateText = (current: unknown) => ((current as Partial<Food> | undefined)?.archived ? t("archive.stateArchived") : t("archive.stateActive"));
  return (
    <div className="fd-archive">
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
        title={t("archive.title", { name: food.name })}
        description={t("archive.description")}
        confirmLabel={t("archive.confirm")}
        onConfirm={archive.confirm}
        onCancel={archive.cancel}
      />
    </div>
  );
}

/** A common food: read-only names, unit, nutrients (missing ones as "No data") and candidates. */
function CommonFoodDetails({ food }: { food: Food }) {
  const t = useTranslations("foods");
  const locale = useLocale();
  const per100 = usePer100();
  const unit = t(`unit.${food.baseUnit}`);
  const rows: Array<[string, ReactNode]> = [
    [t("form.name"), food.name],
    [t("detail.nameEn"), food.nameEn ?? "—"],
    [t("detail.kind"), food.kind ? t(`badge.${food.kind}`) : "—"],
    [t("detail.baseUnit"), t(`baseUnit.${food.baseUnit}`)],
  ];
  return (
    <>
      <p className="fd-notice fd-notice__body">{t("detail.commonNote")}</p>
      <dl className="fd-details">
        {rows.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="fd-subtitle">{t("detail.nutrients", { per: per100(food.baseUnit) })}</h3>
      <NutrientList values={food} exact label={t("detail.nutrients", { per: per100(food.baseUnit) })} />
      <h3 className="fd-subtitle">{t("detail.servings")}</h3>
      {food.servings.length === 0 ? (
        <p className="fd-notice__body">{t("servings.none")}</p>
      ) : (
        <ul className="fd-serving-list" aria-label={t("detail.servings")}>
          {food.servings.map((serving) => (
            <li key={serving.id} className="fd-serving">
              <div className="fd-serving__body">
                <span className="fd-serving__label">{servingLabel(serving, locale)}</span>
                <span className="fd-row__meta">
                  {serving.quantity} {unit} · {t(`servingKind.${serving.kind}`)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * `/meals/foods/[id]`: a common food read-only; an own one editable, with its
 * conversion candidates and archive. Read states: loading, unavailable
 * (retry), not found (404 for unknown and other users' ids alike, spec 4.2).
 */
export function FoodDetailScreen({ id }: { id: string }) {
  const t = useTranslations("foods");
  const locale = useLocale();
  const query = useFood(id);
  let body: ReactNode;
  if (query.isPending) {
    body = <Loading />;
  } else if (query.isError) {
    body = <Unavailable onRetry={() => void query.refetch()} />;
  } else if (query.data === null) {
    body = (
      <EmptyState
        title={t("detail.notFoundTitle")}
        description={t("detail.notFoundBody")}
        action={
          <Link className="ui-button ui-button--secondary" href={FOODS_HREF}>
            {t("backToCatalog")}
          </Link>
        }
      />
    );
  } else {
    const food = query.data;
    body = (
      <>
        <div className="fd-header">
          <div>
            <h1 className="ui-page-title fd-header__title">{foodName(food, locale)}</h1>
            <FoodBadges food={food} />
          </div>
        </div>
        <RefusedChanges slotPrefix={`foods:${food.id}:`} />
        <Card title={food.common ? t("detailTitle") : t("editTitle")} region>
          {food.common ? <CommonFoodDetails food={food} /> : <FoodForm mode="edit" food={food} />}
        </Card>
        {food.common ? null : (
          <>
            <Card title={t("servings.title")} region>
              <ServingsEditor food={food} />
            </Card>
            <Card title={food.archived ? t("archive.restore") : t("archive.action")} region>
              <ArchiveControls food={food} />
            </Card>
          </>
        )}
      </>
    );
  }
  return (
    <>
      <BackLink href={FOODS_HREF}>{t("backToCatalog")}</BackLink>
      {query.isPending || query.isError || query.data === null ? <h1 className="ui-page-title">{t("detailTitle")}</h1> : null}
      {body}
    </>
  );
}
