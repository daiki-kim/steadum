"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";

import { useDayText } from "@/client/use-day-text";
import { useOwnerToday } from "@/client/use-owner-today";
import type { SaveState } from "@/client/save-state";
import { useSaveField, type SaveField } from "@/client/use-save-field";
import { setLocale } from "@/i18n/actions";
import {
  birthDateProblem,
  BMR_SEXES,
  isValidActivityFactor,
  isValidHeightCm,
  LOCALES,
  parseDecimalInput,
  type BmrSex,
  type Profile,
  type ProfileLocale,
  type TimeZoneChoice,
} from "@/shared/profile";
import { normalizeTimeZone, todayIn } from "@/shared/time";
import { NumberField, SegmentedControl, SelectField, TextField } from "@/ui";
import { ConflictNotice, SaveStatus } from "@/ui/save";

import "./settings.css";

export const PROFILE_QUERY = ["profile"];

/** Element ids of the body profile inputs, so the BMR/TDEE section can send the user to a missing one. */
export const BODY_FIELD_IDS = {
  heightCm: "settings-height-cm",
  birthDate: "settings-birth-date",
  bmrSex: "settings-bmr-sex",
  activityFactor: "settings-activity-factor",
} as const;
const PATH = "/api/v1/profile";
const SLOT = "profile.";
/** Typed values are saved this long after the last keystroke, and at once on blur. */
const TYPING_MS = 800;

type Key = Exclude<keyof Profile, "version">;

/**
 * The PATCH that saves one field on top of `base`, the profile as the field
 * showed it when the edit started (FIX-9). The version chains across the
 * page's own saves of every field in the queue (src/client).
 */
function patchOf(base: Profile, key: Key, value: unknown) {
  return { method: "PATCH" as const, path: PATH, body: { [key]: value, version: base.version } };
}

/** The profile in a save's answer or a 409 `current` (both are the full representation). */
const profileOf = (representation: unknown) => representation as Profile;

const sameValue = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/**
 * One profile field, saved on its own (FIX-9). The profile has one version
 * and every save is a partial PATCH, so a version conflict says only that the
 * profile changed, not that this field did:
 * - Once saved, the field lets its input go (`clearOnSaved`) and shows the
 *   profile from then on: the save's answer at once, and every later re-read.
 *   A change another device made to this field and that the screen has read is
 *   on screen, so the next edit builds on it (a deliberate override).
 * - A 409 on a change sent on the profile the field shows, whose latest
 *   profile still holds this field's value from it (another field changed, or
 *   this one changed and changed back), is resent on the latest version at
 *   once, with no conflict shown. Any other 409 (a change to this field the
 *   screen had not read yet, or a change sent on another version than the one
 *   shown, such as one restored after a reload) shows the conflict choice.
 */
function useProfileField<V>(profile: Profile, key: Key, options: {
  label: string;
  value: V;
  toBody: (draft: V) => unknown;
  fromCurrent: (current: Profile) => V;
  validate?: (draft: V) => string | null;
  autosaveMs?: number;
  onSaved?: (saved: Profile) => void;
}): SaveField<V, Profile> {
  const queryClient = useQueryClient();
  const field = useSaveField<V, Profile>({
    slot: `${SLOT}${key}`,
    label: options.label,
    value: options.value,
    record: profile,
    recordOf: profileOf,
    autosaveMs: options.autosaveMs,
    validate: options.validate,
    toRequest: (draft, base) => patchOf(base, key, options.toBody(draft)),
    fromCurrent: (current) => options.fromCurrent(current as Profile),
    invalidates: [PROFILE_QUERY],
    clearOnSaved: true,
    onSaved: (data) => {
      const saved = profileOf(data);
      // The answer is the profile as it is now: show it before the re-read lands (never over a newer read).
      queryClient.setQueryData<Profile>(PROFILE_QUERY, (cached) => (cached && cached.version >= saved.version ? cached : saved));
      options.onSaved?.(saved);
    },
  });
  const conflict = field.conflict;
  const latest = conflict?.current === undefined ? undefined : profileOf(conflict.current);
  // Only a change sent on the very profile this field shows (typed here on top of it) and refused although this
  // field is unchanged since. A change sent on another version (restored after a reload, typed over an unsent
  // change, kept over a conflict, or moved on by the queue) has no shown starting value to compare, so it asks.
  const notThisField = latest !== undefined && conflict?.sentVersion === field.record.version && sameValue(latest[key], field.record[key]);
  const keepMine = useRef(conflict?.keepMine);
  useEffect(() => {
    keepMine.current = conflict?.keepMine;
  });
  useEffect(() => {
    if (notThisField) keepMine.current?.();
  }, [notThisField]);
  return notThisField ? { ...field, conflict: null, state: "saving" } : field;
}

/** Save state and the conflict choice, placed right under the field (spec 13). */
function FieldStatus<V>({ field, label, format }: { field: SaveField<V, Profile>; label: string; format: (value: V) => ReactNode }) {
  return (
    <>
      <SaveStatus state={field.state} label={label} reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {field.conflict ? (
        <ConflictNotice
          label={label}
          latest={field.conflict.latest === undefined ? "" : format(field.conflict.latest)}
          mine={format(field.conflict.mine)}
          onUseLatest={field.conflict.useLatest}
          onKeepMine={field.conflict.keepMine}
        />
      ) : null}
    </>
  );
}

const asText = (value: number | null) => (value === null ? "" : String(value));

/**
 * The language (spec 3.2). Saved to the profile, which every signed-in render
 * reads (src/i18n/request.ts); once saved, the `steadum_locale` cookie is set
 * to match by a server action, which also re-renders the route in place, so
 * the copy and `<html lang>` change without leaving the URL.
 */
export function LanguageField({ profile }: { profile: Profile }) {
  const t = useTranslations();
  const label = t("settings.language");
  const [, startTransition] = useTransition();
  const field = useProfileField<ProfileLocale>(profile, "locale", {
    label,
    value: profile.locale,
    autosaveMs: 0,
    toBody: (draft) => draft,
    fromCurrent: (current) => current.locale,
    onSaved: (saved) => startTransition(() => setLocale(saved.locale)),
  });
  return (
    <div className="settings-field">
      <SegmentedControl
        label={label}
        value={field.draft}
        options={LOCALES.map((value) => ({ value, label: <span lang={value}>{t(`languages.${value}`)}</span> }))}
        onChange={field.setDraft}
      />
      <FieldStatus field={field} label={label} format={(value) => t(`languages.${value}`)} />
    </div>
  );
}

/** Save states that ask something of the user: the field must be in view to answer them. */
const ATTENTION_STATES: readonly SaveState[] = ["validationError", "networkError", "retrying", "conflict"];

const searchable = (text: string) => text.toLowerCase().replace(/_/g, " ");

/**
 * The time zone, chosen from the server's list (never typed in: the API
 * accepts only listed names). A search box narrows the select. The choice is
 * saved when it is confirmed (leaving the select, or Enter), not on every
 * change: arrow keys on a closed select change the value one zone at a time,
 * and each save re-renders the route. Once saved, the route re-renders so
 * every date shown is evaluated in the new zone (spec 3.2).
 *
 * "Today in this time zone" starts from the server's `today` (so hydration
 * matches) and then follows the browser's clock in the profile's zone
 * (`useOwnerToday`): left open past midnight it shows the new day (GAP-8).
 */
export function TimeZoneField({
  profile,
  choices,
  today,
  suggested,
  onAttention,
}: {
  profile: Profile;
  choices: readonly TimeZoneChoice[];
  today: string;
  /** A zone to start from instead of the profile's (the intro's browser zone, ONB-2): chosen and saved once, if offered. */
  suggested?: string;
  /** Called once a save needs the user (refused, failed, retrying or in conflict): the intro shows the field it hid (ONB-4). */
  onAttention?: () => void;
}) {
  const t = useTranslations("settings");
  const dayText = useDayText();
  const ownerToday = useOwnerToday(today);
  // A local date is a calendar day (the zone is already applied).
  const todayLabel = dayText(ownerToday);
  const label = t("timeZone");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const field = useProfileField<string>(profile, "timezone", {
    label,
    value: profile.timezone,
    toBody: (draft) => draft,
    fromCurrent: (current) => current.timezone,
    onSaved: () => {
      void queryClient.invalidateQueries();
      router.refresh();
    },
  });
  // The suggestion is taken like a choice: set as the draft, then submitted once the field holds it
  // (the render after `setDraft`, when the field's own effects have taken the new draft).
  const suggestion = useRef<"untried" | "submit" | "done">("untried");
  useEffect(() => {
    if (suggestion.current === "submit" && field.draft === suggested) {
      suggestion.current = "done";
      field.submit();
      return;
    }
    if (suggestion.current !== "untried" || suggested === undefined) return;
    suggestion.current = "done";
    if (suggested === profile.timezone || !choices.some((choice) => choice.value === suggested)) return;
    suggestion.current = "submit";
    field.setDraft(suggested);
  });
  const needsAttention = field.conflict !== null || ATTENTION_STATES.includes(field.state);
  const attention = useRef(onAttention);
  useEffect(() => {
    attention.current = onAttention;
  });
  useEffect(() => {
    if (needsAttention) attention.current?.();
  }, [needsAttention]);
  const options = useMemo(() => {
    const wanted = searchable(query.trim());
    const matching = wanted === "" ? [...choices] : choices.filter((choice) => searchable(choice.label).includes(wanted));
    // The selected zone stays selectable while the search hides it, and a stored
    // value the list no longer offers is shown as it is rather than replaced.
    if (!matching.some((choice) => choice.value === field.draft)) {
      const known = choices.find((choice) => choice.value === field.draft);
      matching.unshift(known ?? { value: field.draft, label: t("timeZoneUnlisted", { zone: field.draft }) });
    }
    return matching;
  }, [choices, query, field.draft, t]);
  const noMatch = query.trim() !== "" && options.length === 1 && !searchable(options[0]!.label).includes(searchable(query.trim()));
  const labelOf = (value: string) => choices.find((choice) => choice.value === value)?.label ?? value;
  return (
    <div className="settings-field">
      {/* How to search is the box's description, never a standing line (DESIGN.md Copy, FIX-30): read, not drawn. */}
      <TextField
        type="search"
        className="settings-tz-search"
        label={t("timeZoneSearch")}
        hint={t("timeZoneSearchHint")}
        describedOnly
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {/* Always mounted, so "no match" is announced when it appears. */}
      <p className="ui-field__hint" role="status" aria-live="polite" data-testid="time-zone-search-result">
        {noMatch ? t("timeZoneNoMatch") : null}
      </p>
      <SelectField
        id="settings-time-zone"
        className="settings-tz-zone"
        label={label}
        hint={<span data-testid="time-zone-today">{t("timeZoneToday", { date: todayLabel })}</span>}
        value={field.draft}
        onChange={(event) => field.setDraft(event.target.value)}
        onBlur={field.submit}
        onKeyDown={(event) => {
          if (event.key === "Enter") field.submit();
        }}
      >
        {options.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </SelectField>
      <FieldStatus field={field} label={label} format={labelOf} />
    </div>
  );
}

function useDecimalField(profile: Profile, key: "heightCm" | "activityFactor", label: string, isValid: (value: number) => boolean, invalid: string) {
  return useProfileField<string>(profile, key, {
    label,
    value: asText(profile[key]),
    autosaveMs: TYPING_MS,
    toBody: (draft) => parseDecimalInput(draft),
    fromCurrent: (current) => asText(current[key]),
    validate: (draft) => {
      const parsed = parseDecimalInput(draft);
      return parsed === "invalid" || (parsed !== null && !isValid(parsed)) ? invalid : null;
    },
  });
}

export function HeightField({ profile }: { profile: Profile }) {
  const t = useTranslations("settings");
  const label = t("heightCm");
  const field = useDecimalField(profile, "heightCm", label, isValidHeightCm, t("heightInvalid"));
  return (
    <div className="settings-field">
      <NumberField id={BODY_FIELD_IDS.heightCm} label={t("optionalField", { label })} unit="cm" value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} onBlur={field.submit} />
      <FieldStatus field={field} label={label} format={(value) => (value ? `${value} cm` : t("unset"))} />
    </div>
  );
}

export function ActivityFactorField({ profile }: { profile: Profile }) {
  const t = useTranslations("settings");
  const label = t("activityFactor");
  const field = useDecimalField(profile, "activityFactor", label, isValidActivityFactor, t("activityFactorInvalid"));
  return (
    <div className="settings-field">
      <NumberField id={BODY_FIELD_IDS.activityFactor} label={t("optionalField", { label })} hint={t("activityFactorHint")} value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} onBlur={field.submit} />
      <FieldStatus field={field} label={label} format={(value) => value || t("unset")} />
    </div>
  );
}

export function BirthDateField({ profile }: { profile: Profile }) {
  const t = useTranslations("settings");
  const label = t("birthDate");
  const field = useProfileField<string>(profile, "birthDate", {
    label,
    value: profile.birthDate ?? "",
    autosaveMs: TYPING_MS,
    toBody: (draft) => (draft === "" ? null : draft),
    fromCurrent: (current) => current.birthDate ?? "",
    validate: (draft) => {
      if (draft === "") return null;
      const problem = birthDateProblem(draft, todayIn(normalizeTimeZone(profile.timezone) ?? "UTC"));
      return problem === null ? null : t(`birthDate_${problem}`);
    },
  });
  return (
    <div className="settings-field">
      <TextField id={BODY_FIELD_IDS.birthDate} type="date" label={t("optionalField", { label })} value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} onBlur={field.submit} />
      <FieldStatus field={field} label={label} format={(value) => value || t("unset")} />
    </div>
  );
}

const UNSET = "unset";
type SexChoice = BmrSex | typeof UNSET;

export function BmrSexField({ profile }: { profile: Profile }) {
  const t = useTranslations("settings");
  const label = t("bmrSex");
  const field = useProfileField<SexChoice>(profile, "bmrSex", {
    label,
    value: profile.bmrSex ?? UNSET,
    autosaveMs: 0,
    toBody: (draft) => (draft === UNSET ? null : draft),
    fromCurrent: (current) => current.bmrSex ?? UNSET,
  });
  const choices: readonly SexChoice[] = [UNSET, ...BMR_SEXES];
  return (
    <div className="settings-field" id={BODY_FIELD_IDS.bmrSex}>
      <SegmentedControl label={label} value={field.draft} options={choices.map((value) => ({ value, label: t(`sex_${value}`) }))} onChange={field.setDraft} />
      <p className="ui-field__hint">{t("bmrSexHint")}</p>
      <FieldStatus field={field} label={label} format={(value) => t(`sex_${value}`)} />
    </div>
  );
}
