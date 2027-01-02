"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";

import { useUserTimeZone } from "@/client/use-owner-today";
import { useSaveField } from "@/client/use-save-field";
import { Button, Card, FormSubmitBar, SegmentedControl, TextField, useToast } from "@/ui";
import { ConflictNotice } from "@/ui/save";

import {
  ADMIN_NEWS_KEY,
  ADMIN_NEWS_PATH,
  adminNewsPath,
  draftFromNews,
  EMPTY_DRAFT,
  NEWS_BODY_MAX,
  NEWS_TITLE_MAX,
  newsHref,
  toCreateBody,
  toUpdateBody,
  validateDraft,
  type AdminNews,
  type NewsDraft,
  type NewsField,
  type NewsProblem,
} from "./model";

import "./news.css";

export type NewsFormProps = { mode: "create" } | { mode: "edit"; item: AdminNews };

const FIELDS: readonly NewsField[] = ["titleJa", "bodyJa", "titleEn", "bodyEn", "publishedAt"];

/** A body textarea in the field frame: label above, the visible format help and the error under it. */
function BodyField({ label, hint, error, value, field, lang, onChange }: { label: string; hint?: ReactNode; error?: string; value: string; field: NewsField; lang?: string; onChange: (value: string) => void }) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="ui-field__input adm-news-body"
        rows={6}
        lang={lang}
        value={value}
        data-field={field}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? (
        <p className="ui-field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="ui-field__error" id={`${id}-error`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Create or edit one news item (spec 4.4, DESIGN-9): a definition page with an explicit save
 * (DESIGN.md Create and edit) through the save queue: the whole form is one slot, sent on save
 * with the version of the item it started from; a change made elsewhere meanwhile offers the
 * latest or mine. A refused save never disables the button: the errors sit under their inputs
 * and focus moves to the first of them.
 */
export function NewsForm(props: NewsFormProps) {
  const t = useTranslations("admin.news");
  const router = useRouter();
  const toast = useToast();
  const timeZone = useUserTimeZone();
  const whenId = useId();
  const item = props.mode === "edit" ? props.item : null;
  const label = item ? t("form.editLabel", { title: item.titleJa }) : t("form.createLabel");

  // The publish time of the record the draft builds on: an unchanged one is kept even when past.
  const storedRef = useRef<string | null>(item?.publishedAt ?? null);
  const problemsOf = (draft: NewsDraft) => validateDraft(draft, { timeZone, now: Date.now(), stored: storedRef.current });

  const field = useSaveField<NewsDraft, AdminNews | null>({
    slot: item ? `admin-news:${item.id}:edit` : "admin-news:create",
    label,
    value: item ? draftFromNews(item, timeZone) : EMPTY_DRAFT,
    record: item,
    recordOf: item ? (representation) => representation as AdminNews : undefined,
    validate: (draft) => (Object.keys(problemsOf(draft)).length > 0 ? t("form.errors.server") : null),
    toRequest: (draft, base) =>
      item && base
        ? { method: "PATCH", path: adminNewsPath(item.id), body: toUpdateBody(draft, base, timeZone) }
        : { method: "POST", path: ADMIN_NEWS_PATH, body: toCreateBody(draft, timeZone) },
    fromCurrent: (current) => draftFromNews(current as AdminNews, timeZone),
    invalidates: [[...ADMIN_NEWS_KEY]],
    clearOnSaved: !item,
    onSaved: item
      ? undefined
      : (data) => {
          const created = data as AdminNews;
          toast.show(t("form.created"));
          // The created id becomes the screen's subject (lessons: never keep editing a "new" record).
          router.push(newsHref(created.id));
        },
  });
  useEffect(() => {
    storedRef.current = field.record?.publishedAt ?? null;
  });

  // What the last save found, checked against the clock at that moment (shown while `field.error` stands).
  const [checked, setChecked] = useState<Partial<Record<NewsField, NewsProblem>>>({});
  const draft = field.draft;
  const set = (changes: Partial<NewsDraft>) => field.setDraft({ ...draft, ...changes });
  const text = (key: keyof NewsDraft) => (event: ChangeEvent<HTMLInputElement>) => set({ [key]: event.target.value });

  const message = (key: NewsField, problem: NewsProblem) =>
    problem === "tooLong" ? t("form.errors.tooLong", { max: key === "titleJa" || key === "titleEn" ? NEWS_TITLE_MAX : NEWS_BODY_MAX }) : t(`form.errors.${problem}`);

  // Errors under each input: the local check after a refused save, or the API's 422.
  const errors: Partial<Record<NewsField, string>> = {};
  const serverFields = field.fieldErrors;
  if (serverFields) {
    for (const key of FIELDS) {
      if (!(key in serverFields)) continue;
      // A time that was ahead when checked here but behind once it reached the server; the English pair.
      errors[key] = key === "publishedAt" ? t("form.errors.whenPast") : key === "titleEn" || key === "bodyEn" ? t("form.errors.enPair") : t("form.errors.server");
    }
  } else if (field.error !== null) {
    for (const [key, problem] of Object.entries(checked) as Array<[NewsField, NewsProblem]>) errors[key] = message(key, problem);
  }
  // A refusal no input can show (unknown keys, or a 422 without fields) is reported under the form.
  const generalError =
    field.error !== null && (serverFields ? Object.keys(serverFields).some((key) => !(FIELDS as readonly string[]).includes(key)) : Object.keys(errors).length === 0);

  // A refused save moves focus to the first input with an error (after it renders), the API's 422 included.
  const formRef = useRef<HTMLFormElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);
  const refusedByServer = serverFields !== undefined;
  useEffect(() => {
    if (refusedByServer) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusedByServer]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const problems = problemsOf(draft);
    setChecked(problems);
    field.submit();
    if (Object.keys(problems).length > 0) setFocusRequest((n) => n + 1);
  };

  const summary = (value: NewsDraft) =>
    t("form.summary", { title: value.titleJa.trim() || "—", state: value.mode === "draft" ? t("form.draft") : [t("form.publish"), value.date, value.time].filter(Boolean).join(" ") });

  const whenDescribedBy = [`${whenId}-hint`, errors.publishedAt ? `${whenId}-error` : null].filter(Boolean).join(" ");

  return (
    <form ref={formRef} className="adm-news-form" onSubmit={onSubmit} noValidate aria-label={label}>
      <Card title={t("form.ja")}>
        <div className="adm-news-fields">
          <TextField label={t("form.title")} value={draft.titleJa} error={errors.titleJa} autoComplete="off" data-field="titleJa" onChange={text("titleJa")} />
          <BodyField label={t("form.body")} hint={t("form.formatHelp")} value={draft.bodyJa} error={errors.bodyJa} field="bodyJa" onChange={(bodyJa) => set({ bodyJa })} />
        </div>
      </Card>
      <Card title={t("form.en")}>
        <div className="adm-news-fields">
          <TextField label={t("form.titleOptional")} value={draft.titleEn} error={errors.titleEn} autoComplete="off" lang="en" data-field="titleEn" onChange={text("titleEn")} />
          <BodyField label={t("form.bodyOptional")} value={draft.bodyEn} error={errors.bodyEn} field="bodyEn" lang="en" onChange={(bodyEn) => set({ bodyEn })} />
        </div>
      </Card>
      <Card title={t("form.publishing")}>
        <div className="adm-news-fields">
          <SegmentedControl
            fill
            label={t("form.status")}
            options={[
              { value: "draft", label: t("form.draft") },
              { value: "publish", label: t("form.publish") },
            ]}
            value={draft.mode}
            onChange={(mode) => set({ mode })}
          />
          {draft.mode === "publish" ? (
            <div className="ui-field">
              <span className="ui-field__label" id={`${whenId}-label`}>
                {t("form.when", { zone: timeZone })}
              </span>
              <div className="adm-news-when" role="group" aria-labelledby={`${whenId}-label`} data-testid="news-when">
                <input
                  type="date"
                  className="ui-field__input adm-news-when__date"
                  aria-label={t("form.whenDate")}
                  value={draft.date}
                  data-field="publishedAt"
                  aria-invalid={errors.publishedAt ? true : undefined}
                  aria-describedby={whenDescribedBy}
                  onChange={(event) => set({ date: event.target.value })}
                />
                <input
                  type="time"
                  className="ui-field__input adm-news-when__time"
                  aria-label={t("form.whenTime")}
                  value={draft.time}
                  aria-invalid={errors.publishedAt ? true : undefined}
                  aria-describedby={whenDescribedBy}
                  onChange={(event) => set({ time: event.target.value })}
                />
              </div>
              <p className="ui-field__hint" id={`${whenId}-hint`}>
                {t("form.whenHelp")}
              </p>
              {errors.publishedAt ? (
                <p className="ui-field__error" id={`${whenId}-error`}>
                  {errors.publishedAt}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest ? summary(field.conflict.latest) : "—"}
          mine={summary(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}

      {generalError ? <p className="ui-field__error">{t("form.errors.server")}</p> : null}
      {/* The state is drawn once by the shared rule (FIX-32): the status line above the bar, or on a phone the sticky bar. */}
      <FormSubmitBar status={{ state: field.state, label, reason: field.reason, onRetry: field.retry, onDiscard: field.discard }}>
        <Button type="submit" busy={field.state === "saving" || field.state === "retrying"}>
          {item ? t("form.save") : t("form.submit")}
        </Button>
      </FormSubmitBar>
    </form>
  );
}
