"use client";

import { createContext, useContext, useEffect } from "react";

import type { GateField } from "./model";

/**
 * The session's inputs, as the completion gate needs them (spec 6.6): their
 * save state (a field error, typing not yet autosaved) and their `submit`.
 * The queue only knows changes already handed to it; this knows the rest.
 */
export class FieldStore {
  #fields = new Map<string, GateField>();
  #list: GateField[] = [];
  #listeners = new Set<() => void>();

  set(field: GateField): void {
    const previous = this.#fields.get(field.slot);
    if (previous && previous.state === field.state && previous.submit === field.submit) return;
    this.#fields.set(field.slot, field);
    this.#changed();
  }

  delete(slot: string): void {
    if (this.#fields.delete(slot)) this.#changed();
  }

  /** Stable between changes (for `useSyncExternalStore`). */
  list = (): GateField[] => this.#list;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #changed(): void {
    this.#list = [...this.#fields.values()];
    for (const listener of this.#listeners) listener();
  }
}

export const FieldStoreContext = createContext<FieldStore | null>(null);

/** Reports one input of the session to the completion gate while it is on screen. */
export function useGateField(slot: string, state: string, submit: () => void): void {
  const store = useContext(FieldStoreContext);
  useEffect(() => {
    store?.set({ slot, state, submit });
  }, [store, slot, state, submit]);
  useEffect(() => () => store?.delete(slot), [store, slot]);
}
