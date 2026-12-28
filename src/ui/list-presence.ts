"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { afterExit, prefersReducedMotion } from "./motion";

/*
 * DESIGN.md Motion, list insert and remove (DESIGN-4): a list's rows with the marks ListRow (`entered`,
 * `leaving`) and ListItem take. Only the user's own action in this tab marks a row (M6): `markAdded` for
 * a row they just added (by its key, once known: the id a create answered), `markRemoved` for one they
 * just removed. A removed row stays as it is while the list still holds it (a re-read that fails leaves
 * it shown, never an invisible row); once the list drops it, it stays where it was, inert, fading out
 * until its exit has run, then unmounts; the rows below close up without animation. Under reduced motion
 * it is gone in the same commit (M7). Rows a first render, a re-read or a cache restore brings or drops
 * are never marked, and a mark whose row never comes (or never goes) is let go of after MARK_HOLD_MS.
 */

export type PresenceRow<T> = {
  key: string;
  item: T;
  /** The row's place in the list; a leaving row keeps the place it had. */
  index: number;
  entered: boolean;
  leaving: boolean;
};

export type ListPresence<T> = {
  /** The list's items, plus the rows the user removed that are still running their exit, in place. */
  rows: PresenceRow<T>[];
  /** The user added the row with this key in this tab: it enters when it first shows. */
  markAdded: (key: string) => void;
  /** The user removed the row with this key in this tab: it fades out now and, once gone from the list, after its exit unmounts. */
  markRemoved: (key: string) => void;
};

/** A removed row as it was shown when the user removed it: what stays on screen while it leaves. */
type Removed<T> = { item: T; index: number; at: number };

/** How long an `entered` mark stays after its row has shown: well past --motion-base, so a later move of the row does not replay it. */
const ENTERED_HOLD_MS = 1000;
/** How long a mark waits for its row to show (an add) or to leave the list (a removal) before it is let go of: a re-read that fails or never comes. */
export const MARK_HOLD_MS = 10_000;

/** How long from now until `time` (0 once it has passed). */
const msUntil = (time: number) => Math.max(0, time - Date.now());

const withoutKey = <T,>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> => {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
};

export function useListPresence<T>(items: readonly T[], keyOf: (item: T) => string): ListPresence<T> {
  // Each mark keeps the time it was made, so it is let go of exactly MARK_HOLD_MS later whatever other marks do meanwhile.
  const [added, setAdded] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [removed, setRemoved] = useState<ReadonlyMap<string, Removed<T>>>(() => new Map());
  // The items last shown, for markRemoved to keep the row as the user saw it.
  const shown = useRef(items);
  const keyOfRef = useRef(keyOf);
  useEffect(() => {
    shown.current = items;
    keyOfRef.current = keyOf;
  });

  const markAdded = useCallback((key: string) => {
    setAdded((current) => new Map(current).set(key, Date.now()));
    setRemoved((current) => withoutKey(current, key));
  }, []);
  const markRemoved = useCallback((key: string) => {
    const index = shown.current.findIndex((item) => keyOfRef.current(item) === key);
    if (index === -1) return;
    const item = shown.current[index]!;
    setRemoved((current) => new Map(current).set(key, { item, index, at: Date.now() }));
    setAdded((current) => withoutKey(current, key));
  }, []);

  const keys = items.map(keyOf);
  const present = new Set(keys);
  const gone = [...removed].filter(([key]) => !present.has(key));

  // Each removed row the list no longer holds unmounts once its exit has run (one wait per row).
  const goneKeys = gone.map(([key]) => key).join(" ");
  const exits = useRef(new Map<string, () => void>());
  useEffect(() => {
    const waiting = exits.current;
    const leaving = goneKeys === "" ? [] : goneKeys.split(" ");
    for (const key of leaving) {
      if (waiting.has(key)) continue;
      waiting.set(
        key,
        afterExit(() => {
          waiting.delete(key);
          setRemoved((current) => withoutKey(current, key));
        }),
      );
    }
    for (const [key, cancel] of waiting) {
      if (leaving.includes(key)) continue;
      cancel();
      waiting.delete(key);
    }
  }, [goneKeys]);
  useEffect(() => {
    const waiting = exits.current;
    return () => {
      for (const cancel of waiting.values()) cancel();
      waiting.clear();
    };
  }, []);

  // A mark whose row has not shown (an add) or not left the list (a removal) is let go of MARK_HOLD_MS after it was made.
  const waitingMarks = JSON.stringify([
    ...keys.flatMap((key) => {
      const mark = removed.get(key);
      return mark ? [[key, mark.at] as const] : [];
    }),
    ...[...added].filter(([key]) => !present.has(key)),
  ]);
  useEffect(() => {
    const waiting = JSON.parse(waitingMarks) as [string, number][];
    if (waiting.length === 0) return;
    const next = Math.min(...waiting.map(([, at]) => at)) + MARK_HOLD_MS;
    const timer = setTimeout(
      () => {
        const now = Date.now();
        const expired = waiting.filter(([, at]) => at + MARK_HOLD_MS <= now).map(([key]) => key);
        setAdded((current) => expired.reduce(withoutKey, current));
        setRemoved((current) => expired.reduce(withoutKey, current));
      },
      msUntil(next),
    );
    return () => clearTimeout(timer);
  }, [waitingMarks]);

  // An entered mark is let go of once its row has shown and entered.
  const enteredShown = keys.filter((key) => added.has(key)).join(" ");
  useEffect(() => {
    if (enteredShown === "") return;
    const shownKeys = enteredShown.split(" ");
    const timer = setTimeout(() => setAdded((current) => shownKeys.reduce(withoutKey, current)), ENTERED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [enteredShown]);

  const rows: PresenceRow<T>[] = items.map((item, index) => ({ key: keys[index]!, item, index, entered: added.has(keys[index]!), leaving: false }));
  // Under reduced motion a removed row is not drawn at all once the list drops it (its mark is cleared after this commit).
  if (gone.length > 0 && !prefersReducedMotion()) {
    for (const [key, { item, index }] of gone.sort(([, x], [, y]) => x.index - y.index)) {
      rows.splice(Math.min(index, rows.length), 0, { key, item, index, entered: false, leaving: true });
    }
  }
  return { rows, markAdded, markRemoved };
}
