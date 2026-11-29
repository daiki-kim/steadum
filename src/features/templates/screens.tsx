"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { useTemplateExercisesSummary } from "@/features/workouts/area";
import { Card, EmptyState, Loading, Unavailable } from "@/ui";
import { PageError } from "@/ui/save";

import type { Template } from "./model";
import { ArchivedBadge, BackLink } from "./parts";
import { useTemplate, useTemplateList } from "./queries";
import { NEW_TEMPLATE_HREF, templateHref, TEMPLATES_HREF } from "./routes";
import { TemplateEditor } from "./template-editor";
import { CreateTemplateForm } from "./template-form";

import "./templates.css";

function TemplateRow({ template }: { template: Template }) {
  const t = useTranslations("templates");
  const summary = useTemplateExercisesSummary();
  return (
    <li>
      <Link className="tp-row__target" href={templateHref(template.id)}>
        <span className="tp-row__name">{template.name}</span>
        <span className="tp-row__meta">
          {template.exercises.length === 0 ? t("noExercises") : summary(template.exercises.map((exercise) => exercise.name))}
        </span>
        {template.archived ? <ArchivedBadge /> : null}
      </Link>
    </li>
  );
}

/** `/workouts/templates`: the owner's templates and the way to create one (spec 6.3). */
export function TemplateListScreen() {
  const t = useTranslations("templates");
  const [showArchived, setShowArchived] = useState(false);
  const archivedId = useId();
  const templates = useTemplateList(showArchived);

  let content: ReactNode;
  if (templates.isPending) {
    content = <Loading />;
  } else if (templates.isError && !templates.data) {
    content = <Unavailable description={t("list.unavailableBody")} onRetry={() => void templates.refetch()} />;
  } else if (templates.data!.length === 0) {
    content = (
      <EmptyState
        headingLevel={3}
        title={t("list.emptyTitle")}
        action={
          <Link className="ui-button ui-button--secondary" href={NEW_TEMPLATE_HREF}>
            {t("create")}
          </Link>
        }
      />
    );
  } else {
    content = (
      <ul className="tp-list" aria-label={t("list.label")}>
        {templates.data!.map((template) => (
          <TemplateRow key={template.id} template={template} />
        ))}
      </ul>
    );
  }

  return (
    <div className="tp-page--floating-action">
      <div className="tp-header">
        <h1 className="ui-page-title tp-header__title">{t("title")}</h1>
        <Link className="ui-button ui-button--primary tp-create" href={NEW_TEMPLATE_HREF}>
          {t("create")}
        </Link>
      </div>
      <Card>
        <div className="tp-toolbar">
          <label className="tp-check" htmlFor={archivedId}>
            <input id={archivedId} type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
            <span>{t("list.showArchived")}</span>
          </label>
        </div>
        {content}
      </Card>
    </div>
  );
}

/** `/workouts/templates/new`. */
export function NewTemplateScreen() {
  const t = useTranslations("templates");
  const refused = useRefusedChanges("templates:create");
  return (
    <>
      <BackLink href={TEMPLATES_HREF}>{t("backToList")}</BackLink>
      <h1 className="ui-page-title">{t("newTitle")}</h1>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
      <Card>
        <CreateTemplateForm />
      </Card>
    </>
  );
}

/**
 * `/workouts/templates/[id]`: edit, archive or restore one template. Read
 * states: loading, unavailable (retry), not found (404 for unknown and other
 * users' ids alike, spec 4.2).
 */
export function TemplateDetailScreen({ id }: { id: string }) {
  const t = useTranslations("templates");
  const query = useTemplate(id);
  let body: ReactNode;
  if (query.isPending) {
    body = <Loading />;
  } else if (query.isError && !query.data) {
    body = <Unavailable description={t("detail.unavailableBody")} onRetry={() => void query.refetch()} />;
  } else if (query.data === null || query.data === undefined) {
    body = (
      <EmptyState
        title={t("detail.notFoundTitle")}
        description={t("detail.notFoundBody")}
        action={
          <Link className="ui-button ui-button--secondary" href={TEMPLATES_HREF}>
            {t("backToList")}
          </Link>
        }
      />
    );
  } else {
    const template = query.data;
    body = (
      <>
        <div className="tp-header">
          <div>
            <h1 className="ui-page-title tp-header__title">{template.name}</h1>
            {template.archived ? <ArchivedBadge /> : null}
          </div>
        </div>
        <div className="tp-stack">
          <TemplateEditor template={template} />
        </div>
      </>
    );
  }
  const titled = !query.isPending && query.data;
  return (
    <>
      <BackLink href={TEMPLATES_HREF}>{t("backToList")}</BackLink>
      {titled ? null : <h1 className="ui-page-title">{t("detail.title")}</h1>}
      {body}
    </>
  );
}
