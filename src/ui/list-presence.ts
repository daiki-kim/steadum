"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { afterExit } from "./motion";

/*
 * DESIGN.md Motion, list insert and remove (DESIGN-4): a list's rows with the marks ListRow (`entered`,
 * `leaving`) and ListItem take. Only the user's own action in this tab marks a row (M6): `markAdded` for
 * a row they just added (by its key, once known: the id a create answered), `markRemoved` for one they
 * just removed. A removed row stays where it was, leaving, until its exit has run (afterExit: at once under
 * reduced motion, M7), then unmounts; the rows below close up without animation. Rows a first render,
 * a re-read or a cache restore brings or drops are never marked.
 */

export type PresenceRow<T> = { key: string; item: T; entered: boolean; leaving: boolean };

export type ListPresence<T> = {
  /** The list's items, plus the rows the user removed that are still running their exit, in place. */
  rows: PresenceRow<T>[];
  /** The user added the row with this key in this tab: it enters when it first shows. */
  markAdded: (key: string) => void;
  /** The user removed the row with this key in this tab: it fades out now and, once gone from the list, after its exit unmounts. */
  markRemoved: (key: string) => void;
};

type Leaving<T> = { key: string; item: T; index: number };

/** How long an `entered` mark stays after its row has shown: well past --motion-base, so a later move of the row does not replay it. */
const ENTERED_HOLD_MS = 1000;

const without = (set: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  if (!set.has(key)) return set;
  const next = new Set(set);
  next.delete(key);
  return next;
};

/**
 * `items` keeps its identity between renders while it holds the same rows (query data, state, or a
 * `useMemo` of them): a new array is read as a change of the list.
 */
export function useListPresence<T>(items: readonly T[], keyOf: (item: T) => string): ListPresence<T> {
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [leaving, setLeaving] = useState<readonly Leaving<T>[]>([]);
  const [previous, setPrevious] = useState(items);

  // The list changed: a row the user removed that it no longer holds stays, at its last place, for its exit.
  let shown = leaving;
  if (previous !== items) {
    const now = new Set(items.map(keyOf));
    const gone = previous.flatMap((item, index) => {
      const key = keyOf(item);
      return !now.has(key) && removed.has(key) && !leaving.some((row) => row.key === key) ? [{ key, item, index }] : [];
    });
    shown = [...leaving.filter((row) => !now.has(row.key)), ...gone];
    setPrevious(items);
    if (shown.length !== leaving.length || gone.length > 0) setLeaving(shown);
  }

  const markAdded = useCallback((key: string) => {
    setAdded((current) => (current.has(key) ? current : new Set(current).add(key)));
    setRemoved((current) => without(current, key));
  }, []);
  const markRemoved = useCallback((key: string) => {
    setRemoved((current) => (current.has(key) ? current : new Set(current).add(key)));
    setAdded((current) => without(current, key));
  }, []);

  // Each leaving row unmounts once its exit has run (one wait per row, kept across renders).
  const exits = useRef(new Map<string, () => void>());
  useEffect(() => {
    const waiting = exits.current;
    for (const { key } of leaving) {
      if (waiting.has(key)) continue;
      waiting.set(
        key,
        afterExit(() => {
          waiting.delete(key);
          setLeaving((current) => current.filter((row) => row.key !== key));
          setRemoved((current) => without(current, key));
        }),
      );
    }
    for (const [key, cancel] of waiting) {
      if (leaving.some((row) => row.key === key)) continue;
      cancel();
      waiting.delete(key);
    }
  }, [leaving]);
  useEffect(() => {
    const waiting = exits.current;
    return () => {
      for (const cancel of waiting.values()) cancel();
      waiting.clear();
    };
  }, []);

  // An entered mark is let go of once its row has shown and entered.
  const present = items.map(keyOf).filter((key) => added.has(key)).join(" ");
  useEffect(() => {
    if (present === "") return;
    const keys = present.split(" ");
    const timer = setTimeout(() => setAdded((current) => keys.reduce(without, current)), ENTERED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [present]);

  const rows: PresenceRow<T>[] = items.map((item) => {
    const key = keyOf(item);
    return { key, item, entered: added.has(key), leaving: removed.has(key) };
  });
  for (const row of [...shown].sort((x, y) => x.index - y.index)) {
    rows.splice(Math.min(row.index, rows.length), 0, { key: row.key, item: row.item, entered: false, leaving: true });
  }
  return { rows, markAdded, markRemoved };
}
