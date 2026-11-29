"use client";

import { onlineManager, QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { countsAsUnsent, MutationQueue, sessionQueueStorage } from "./mutation-queue";

const QueueContext = createContext<MutationQueue | null>(null);

/**
 * The owner used when none is given (tests, screens outside the signed-in app).
 * The `(app)` layout passes the session's user id as `owner` and remounts the
 * provider with `key={owner}`, so one account never sees or resends another's input.
 */
export const ANONYMOUS_OWNER = "anonymous";

export type MutationQueueProviderProps = {
  children: ReactNode;
  owner?: string;
  /** Tests inject a queue with a fake sender. */
  queue?: MutationQueue;
};

/**
 * Holds the single app-wide `MutationQueue`. After hydration it restores what
 * `sessionStorage` kept and resends it; it resends again whenever the browser
 * comes back online, and invalidates the queries a job named once it is
 * acknowledged. While anything is unsent, leaving the page (closing the tab,
 * reload, full navigation) asks for confirmation through `beforeunload`.
 */
export function MutationQueueProvider({ children, owner = ANONYMOUS_OWNER, queue: injected }: MutationQueueProviderProps) {
  if (useContext(QueueContext)) {
    throw new Error("MutationQueueProvider: there is only one queue per app; it is mounted by src/app/(app)/layout.tsx");
  }
  const queryClient = useQueryClient();
  const [queue] = useState(() => injected ?? new MutationQueue({ storage: sessionQueueStorage(owner) }));

  useEffect(() => {
    const offSuccess = queue.onSuccess((job) => {
      for (const queryKey of job.invalidates ?? []) void queryClient.invalidateQueries({ queryKey });
    });
    // The server holds newer data than the job assumed: re-read what the screen shows.
    const offStale = queue.onStale((job) => {
      for (const queryKey of job.invalidates ?? []) void queryClient.invalidateQueries({ queryKey });
    });
    queue.restore();
    if (onlineManager.isOnline()) queue.retry();
    const offOnline = onlineManager.subscribe((online) => {
      if (online) queue.retry();
    });
    // Closing the tab drops sessionStorage, and a reload or full navigation
    // could interrupt a send: ask before leaving while anything is unsent (spec 2.2).
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!queue.snapshot().jobs.some(countsAsUnsent)) return;
      event.preventDefault();
      // Older browsers need returnValue set to show the prompt.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      offSuccess();
      offStale();
      offOnline();
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [queue, queryClient]);

  return <QueueContext.Provider value={queue}>{children}</QueueContext.Provider>;
}

export function useMutationQueue(): MutationQueue {
  const queue = useContext(QueueContext);
  if (!queue) throw new Error("useMutationQueue must be used inside <MutationQueueProvider> (src/app/(app)/layout.tsx)");
  return queue;
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: 1, refetchOnWindowFocus: false },
      // Changes go through the MutationQueue, which owns retries.
      mutations: { retry: false },
    },
  });
}

/**
 * Client data layer of the signed-in app: one TanStack Query client and one
 * mutation queue. Mounted once by `src/app/(app)/layout.tsx`.
 */
export function AppDataProvider({ children, owner, queue }: MutationQueueProviderProps) {
  const [queryClient] = useState(newQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <MutationQueueProvider owner={owner} queue={queue}>
        {children}
      </MutationQueueProvider>
    </QueryClientProvider>
  );
}
