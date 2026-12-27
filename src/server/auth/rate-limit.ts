/**
 * In-memory failure counter per key (client address). The app runs as one
 * process, so memory is enough; a restart forgets counts, which only ever
 * loosens the limit.
 */

export type RateLimiter = {
  isBlocked(key: string): boolean;
  recordFailure(key: string): void;
  reset(key: string): void;
};

const MAX_KEYS = 10_000;

export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = options.now ?? Date.now;
  const entries = new Map<string, { count: number; resetAt: number }>();

  const current = (key: string) => {
    const entry = entries.get(key);
    if (entry && entry.resetAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };

  return {
    isBlocked: (key) => (current(key)?.count ?? 0) >= options.limit,
    recordFailure: (key) => {
      const entry = current(key);
      if (entry) {
        entry.count += 1;
        return;
      }
      if (entries.size >= MAX_KEYS) {
        for (const [k, v] of entries) if (v.resetAt <= now()) entries.delete(k);
        if (entries.size >= MAX_KEYS) entries.delete(entries.keys().next().value as string);
      }
      entries.set(key, { count: 1, resetAt: now() + options.windowMs });
    },
    reset: (key) => {
      entries.delete(key);
    },
  };
}

/** Login: 10 rejected attempts per client address per 15 minutes. */
export const loginLimiter = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });

/**
 * Invite redemption (INV-2): 5 sign-ins per client address per hour that carried
 * an invite the server could not use. On top of the login limit; invite
 * tokens carry 256 random bits, so this bounds noise rather than guessing.
 */
export const inviteLimiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });

/** Re-authentication: 5 rejected attempts per user per 15 minutes. */
export const reauthLimiter = createRateLimiter({ limit: 5, windowMs: 15 * 60 * 1000 });
