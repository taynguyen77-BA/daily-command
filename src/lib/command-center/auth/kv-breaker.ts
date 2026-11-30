// V2.54 — a circuit breaker for the KV store. When Upstash answers with a quota error ("reached current Fixed plan
// limits", "max daily request limit", bandwidth…) or the store is unreachable, further calls fail fast for a cooldown
// instead of hitting the store again: no more bandwidth is burned, and callers (which already treat a KV failure as
// "nothing stored") degrade immediately. Pure (injected clock); the server's singleton lives in server/kv-client.ts.

import type { KvLike } from "../kv/kv";

export class KvUnavailableError extends Error {
  constructor(public readonly reason: "quota" | "error") {
    super(reason === "quota" ? "Cloud storage is over its quota; calls are paused for a few minutes." : "Cloud storage is temporarily unreachable; calls are paused for a moment.");
    this.name = "KvUnavailableError";
  }
}

const QUOTA_RE = /\bBLOCKED\b|exceeded|plan limits|max daily request limit|max (request|command|bandwidth)|bandwidth|quota|upgrade manually|rate limit exceeded|usage limit/i;

export function isKvQuotaError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return QUOTA_RE.test(message);
}

export interface KvBreakerState {
  open: boolean;
  reason?: "quota" | "error";
  retryAt?: number;
}

export interface KvBreaker {
  isOpen(): boolean;
  state(): KvBreakerState;
  /** Runs `fn`; throws KvUnavailableError at once while open; trips on a failure (the original error still propagates). */
  run<T>(fn: () => Promise<T>): Promise<T>;
  reset(): void;
}

export function createKvBreaker(opts: { now?: () => number; quotaCooldownMs?: number; errorCooldownMs?: number } = {}): KvBreaker {
  const now = opts.now ?? Date.now;
  const quotaCooldown = opts.quotaCooldownMs ?? 5 * 60_000;
  const errorCooldown = opts.errorCooldownMs ?? 20_000;
  let openUntil = 0;
  let reason: "quota" | "error" | undefined;
  const isOpen = () => now() < openUntil;
  return {
    isOpen,
    state: () => (isOpen() ? { open: true, reason, retryAt: openUntil } : { open: false }),
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (isOpen()) throw new KvUnavailableError(reason ?? "error");
      try {
        return await fn();
      } catch (err) {
        if (err instanceof KvUnavailableError) throw err;
        const quota = isKvQuotaError(err);
        reason = quota ? "quota" : "error";
        openUntil = now() + (quota ? quotaCooldown : errorCooldown);
        throw err;
      }
    },
    reset() {
      openUntil = 0;
      reason = undefined;
    },
  };
}

export function withKvBreaker(kv: KvLike, breaker: KvBreaker): KvLike {
  return {
    get: (key) => breaker.run(() => kv.get(key)),
    set: (key, value) => breaker.run(() => kv.set(key, value)),
    del: (key) => breaker.run(() => kv.del(key)),
    rpush: (key, ...values) => breaker.run(() => kv.rpush(key, ...values)),
    lrange: (key, start, stop) => breaker.run(() => kv.lrange(key, start, stop)),
    ltrim: (key, start, stop) => breaker.run(() => kv.ltrim(key, start, stop)),
    expire: (key, seconds) => breaker.run(() => kv.expire(key, seconds)),
    sadd: (key, member) => breaker.run(() => kv.sadd(key, member)),
    srem: (key, member) => breaker.run(() => kv.srem(key, member)),
    smembers: (key) => breaker.run(() => kv.smembers(key)),
    ...(kv.mget ? { mget: <T,>(keys: string[]) => breaker.run(() => kv.mget!<T>(keys)) } : {}),
  };
}
