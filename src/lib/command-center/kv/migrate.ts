// V2.55 — copies the app's KV data from one store to another (Upstash -> Turso). Pure: both sides are injected, so it is
// tested offline. Idempotent (a list or set is cleared before it is copied, so a re-run never duplicates), TTLs are carried
// over, and every key it cannot copy (an unsupported type, a read/write error) is REPORTED. The driver is
// scripts/kv-migrate-to-turso.mts.

import type { KvLike } from "./kv";

export interface MigrationSource {
  /** Every key starting with `prefix` (the driver pages through SCAN). */
  scan(prefix: string): Promise<string[]>;
  type(key: string): Promise<string>;
  get(key: string): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<unknown[]>;
  smembers(key: string): Promise<string[]>;
  /** Seconds left; -1 = no expiry; -2 = missing. */
  ttl(key: string): Promise<number>;
}

export interface MigrationResult {
  prefix: string;
  dryRun: boolean;
  copied: { string: number; list: number; set: number };
  skipped: { key: string; type: string }[];
  failed: { key: string; error: string }[];
  /** Keys left alone because the target already had them (skipExisting). */
  skippedExisting: number;
  verified: boolean;
}

export async function migrateKv(source: MigrationSource, target: KvLike, opts: { prefix?: string; dryRun?: boolean; skipExisting?: boolean; log?: (line: string) => void } = {}): Promise<MigrationResult> {
  const prefix = opts.prefix ?? "daily-command:";
  const dryRun = opts.dryRun === true;
  const log = opts.log ?? (() => undefined);
  const result: MigrationResult = { prefix, dryRun, copied: { string: 0, list: 0, set: 0 }, skipped: [], failed: [], skippedExisting: 0, verified: false };
  const strings: { key: string; value: unknown }[] = [];
  const counts = new Map<string, number>();

  for (const key of (await source.scan(prefix)).sort()) {
    try {
      const type = await source.type(key);
      if (type === "none") continue;
      if (type !== "string" && type !== "list" && type !== "set") {
        result.skipped.push({ key, type });
        log(`skip ${key} (${type})`);
        continue;
      }
      if (opts.skipExisting && (await targetHas(target, key, type))) {
        result.skippedExisting += 1;
        log(`kept ${key} (already in the target)`);
        continue;
      }
      const ttl = await source.ttl(key);
      if (type === "string") {
        const value = await source.get(key);
        if (!dryRun) await target.set(key, value);
        strings.push({ key, value });
      } else if (type === "list") {
        const items = await source.lrange(key, 0, -1);
        if (!dryRun) {
          await target.del(key);
          for (let i = 0; i < items.length; i += 100) await target.rpush(key, ...items.slice(i, i + 100));
        }
        counts.set(key, items.length);
      } else {
        const members = await source.smembers(key);
        if (!dryRun) {
          await target.del(key);
          for (const m of members) await target.sadd(key, m);
        }
        counts.set(key, members.length);
      }
      if (!dryRun && ttl > 0) await target.expire(key, ttl);
      result.copied[type] += 1;
      log(`${dryRun ? "would copy" : "copied"} ${key} (${type})`);
    } catch (err) {
      result.failed.push({ key, error: err instanceof Error ? err.message.slice(0, 160) : "unknown error" });
    }
  }

  if (!dryRun && result.failed.length === 0) {
    let good = true;
    for (const { key, value } of strings) if (JSON.stringify(await target.get(key)) !== JSON.stringify(value)) good = false;
    for (const [key, n] of counts) {
      const got = (await target.lrange(key, 0, -1)).length || (await target.smembers(key)).length;
      if (got !== n) good = false;
    }
    result.verified = good;
  }
  return result;
}

/** Whether the target already holds data under `key` (a value, or a non-empty list / set). */
async function targetHas(target: KvLike, key: string, type: string): Promise<boolean> {
  if (type === "string") return (await target.get(key)) !== null;
  if (type === "list") return (await target.lrange(key, 0, 0)).length > 0;
  return (await target.smembers(key)).length > 0;
}
