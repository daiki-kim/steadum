"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useRefusedChanges } from "@/client/use-save-field";
import { useTemplateExercisesSummary } from "@/features/workouts/area";
import { ArchiveSection, Card, Checkbox, EmptyState, FloatingAction, List, ListRow, Page, ResourceView } from "@/ui";
import { PageError } from "@/ui/save";

import { templatePath, type Template } from "./model";
import { ArchivedBadge } from "./parts";
import { TEMPLATES_KEY, useTemplate, useTemplateList } from "./queries";
import { NEW_TEMPLATE_HREF, templateHref, TEMPLATES_HREF } from "./routes";
import { TemplateForm } from "./template-form";

import "./templates.css";

function TemplateRow({ template }: { template: Template }) {
  const t = useTranslations("templates");
  const summary = useTemplateExercisesSummary();
  return (
    <ListRow
      title={template.name}
      meta={template.exercises.length === 0 ? t("noExercises") : summary(template.exercises.map((exercise) => exercise.name))}
      badges={template.archived ? <ArchivedBadge /> : undefined}
      href={templateHref(template.id)}
    />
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
              <List columns={2} aria-label={t("list.label")}>
                {list.map((template) => (
                  <TemplateRow key={template.id} template={template} />
                ))}
              </List>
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
      layout="form"
      back={{ href: TEMPLATES_HREF, label: t("backToList") }}
      title={t("newTitle")}
      notices={refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    >
      <Card>
        <TemplateForm mode="create" />
      </Card>
    </Page>
  );
}

/**
 * The detail's refused archive / restore, once at the top (spec 13). The
 * refused edit is reported by the form itself: dismissing it also drops the
 * input, so the template the server holds shows again.
 */
function RefusedArchive({ id }: { id: string }) {
  const refused = useRefusedChanges(`templates:${id}:`).filter((change) => change.slot !== `templates:${id}:edit`);
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

function TemplateArchive({ template }: { template: Template }) {
  const t = useTranslations("templates");
  return (
    <ArchiveSection
      item={template}
      slot={`templates:${template.id}`}
      path={templatePath(template.id)}
      invalidates={[[...TEMPLATES_KEY]]}
      label={t("archive.label")}
      restoreLabel={t("archive.restoreLabel")}
      description={t("archive.description")}
      archivedNote={t("archive.archivedNote")}
    />
  );
}

/**
 * `/workouts/templates/[id]`: edit one template on the page with an explicit
 * save (UI-6, like every definition), with the archive card last.
 * Read states come from `ResourceView`: loading, unavailable (retry), not
 * found (404 for unknown and other users' ids alike, spec 4.2).
 */
export function TemplateDetailScreen({ id }: { id: string }) {
  const t = useTranslations("templates");
  const query = useTemplate(id);
  const template = query.data ?? null;
  return (
    <Page layout="form" back={{ href: TEMPLATES_HREF, label: t("backToList") }} title={template ? template.name : t("detail.title")} meta={template?.archived ? <ArchivedBadge /> : null} notices={<RefusedArchive id={id} />}>
      <ResourceView query={query} notFound={{ title: t("detail.notFoundTitle"), backHref: TEMPLATES_HREF, backLabel: t("backToList") }}>
        {(template) => (
          <>
            <Card title={t("detail.editTitle")} region>
              <TemplateForm mode="edit" template={template} />
            </Card>
            <TemplateArchive template={template} />
          </>
        )}
      </ResourceView>
    </Page>
  );
}
