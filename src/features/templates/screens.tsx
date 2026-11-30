"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { useTemplateExercisesSummary } from "@/features/workouts/area";
import { Card, Checkbox, EmptyState, FloatingAction, Page, ResourceView } from "@/ui";
import { PageError } from "@/ui/save";

import type { Template } from "./model";
import { ArchivedBadge } from "./parts";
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

  return (
    <Page title={t("title")} primary={<FloatingAction href={NEW_TEMPLATE_HREF}>{t("create")}</FloatingAction>}>
      <Card>
        <div className="tp-toolbar">
          <Checkbox id={archivedId} label={t("list.showArchived")} checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
        </div>
        <ResourceView query={templates} headingLevel={3}>
          {(list) =>
            list.length === 0 ? (
              <EmptyState
                headingLevel={3}
                title={t("list.emptyTitle")}
                action={
                  <Link className="ui-button ui-button--secondary" href={NEW_TEMPLATE_HREF}>
                    {t("create")}
                  </Link>
                }
              />
            ) : (
              <ul className="tp-list" aria-label={t("list.label")}>
                {list.map((template) => (
                  <TemplateRow key={template.id} template={template} />
                ))}
              </ul>
            )
          }
        </ResourceView>
      </Card>
    </Page>
  );
}

/** `/workouts/templates/new`. */
export function NewTemplateScreen() {
  const t = useTranslations("templates");
  const refused = useRefusedChanges("templates:create");
  return (
    <Page
      back={{ href: TEMPLATES_HREF, label: t("backToList") }}
      title={t("newTitle")}
      notices={refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    >
      <Card>
        <CreateTemplateForm />
      </Card>
    </Page>
  );
}

/**
 * `/workouts/templates/[id]`: edit one template, with the archive card last.
 * Read states come from `ResourceView`: loading, unavailable (retry), not
 * found (404 for unknown and other users' ids alike, spec 4.2).
 */
export function TemplateDetailScreen({ id }: { id: string }) {
  const t = useTranslations("templates");
  const query = useTemplate(id);
  const template = query.data ?? null;
  return (
    <Page back={{ href: TEMPLATES_HREF, label: t("backToList") }} title={template ? template.name : t("detail.title")} meta={template?.archived ? <ArchivedBadge /> : null}>
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: TEMPLATES_HREF, backLabel: t("backToList") }}>
        {(template) => <TemplateEditor template={template} />}
      </ResourceView>
    </Page>
  );
}
