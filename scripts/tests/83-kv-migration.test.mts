// V2.55 — Upstash -> Turso migration: copies strings, lists, sets (and TTLs) under the app's key prefix; safe to re-run;
// dry-run writes nothing; anything it cannot copy is reported, never silently dropped.
import { createClient } from "@libsql/client";
import { ok } from "./harness.mts";
import { kvFromLibsql } from "../../src/lib/command-center/kv/turso-adapter.ts";
import { migrateKv, type MigrationSource } from "../../src/lib/command-center/kv/migrate.ts";

const G = "kv-migration";
type Item = { type: "string"; value: unknown; ttl?: number } | { type: "list"; value: unknown[]; ttl?: number } | { type: "set"; value: string[]; ttl?: number } | { type: "zset"; value: unknown };
const data = new Map<string, Item>([
  ["daily-command:app-state:v1:u:aaa", { type: "string", value: { updatedAtIso: "2026-11-01T00:00:00.000Z", decisions: [] } }],
  ["daily-command:server-reports:v1", { type: "string", value: { baseline: null, reports: { "2026-11-02": { date: "2026-11-02" } } } }],
  ["daily-command:jira-write-log:v1", { type: "list", value: [{ n: 1 }, { n: 2 }, { n: 3 }] }],
  ["daily-command:ai-usage:v1:2026-11-30", { type: "list", value: ['{"day":"2026-11-30"}', '{"day":"2026-11-30","x":1}'], ttl: 86_400 }],
  ["daily-command:invites:v1", { type: "set", value: ["a@x.com", "b@x.com"] }],
  ["daily-command:weird", { type: "zset", value: [] }],
  ["other-app:keep-out", { type: "string", value: "not ours" }],
]);
const source: MigrationSource = {
  scan: async (prefix) => [...data.keys()].filter((k) => k.startsWith(prefix)),
  type: async (k) => data.get(k)!.type,
  get: async (k) => (data.get(k) as { value: unknown }).value,
  lrange: async (k) => (data.get(k) as { value: unknown[] }).value,
  smembers: async (k) => (data.get(k) as { value: string[] }).value,
  ttl: async (k) => data.get(k)!.ttl ?? -1,
};

const fresh = () => kvFromLibsql(createClient({ url: "file::memory:" }));
{
  const target = fresh();
  const r = await migrateKv(source, target, { prefix: "daily-command:" });
  ok(G, r.copied.string === 2 && r.copied.list === 2 && r.copied.set === 1, `copied 2 strings, 2 lists, 1 set (${JSON.stringify(r.copied)})`);
  ok(G, r.skipped.length === 1 && r.skipped[0].key === "daily-command:weird" && r.skipped[0].type === "zset", "an unsupported type is reported as skipped, not dropped silently");
  ok(G, r.failed.length === 0, "no failures");
  ok(G, (await target.get("other-app:keep-out")) === null, "keys outside the prefix are never touched");
  ok(G, JSON.stringify(await target.get("daily-command:app-state:v1:u:aaa")) === JSON.stringify((data.get("daily-command:app-state:v1:u:aaa") as { value: unknown }).value), "string values are identical");
  ok(G, (await target.lrange("daily-command:jira-write-log:v1", 0, -1)).length === 3, "list items copied in order");
  ok(G, JSON.stringify(await target.lrange("daily-command:jira-write-log:v1", -1, -1)) === '[{"n":3}]', "order preserved");
  ok(G, (await target.smembers("daily-command:invites:v1")).sort().join() === "a@x.com,b@x.com", "set members copied");
  ok(G, r.verified === true, "verification (counts + string equality) passes");
  // TTL carried over: pretend a day passed
  const clocked = (() => { let t = Date.now(); const k = kvFromLibsql(createClient({ url: "file::memory:" }), { now: () => t }); return { k, advance: (ms: number) => { t += ms; } }; })();
  await migrateKv(source, clocked.k, { prefix: "daily-command:" });
  ok(G, (await clocked.k.lrange("daily-command:ai-usage:v1:2026-11-30", 0, -1)).length === 2, "a key with a TTL is readable right after the copy");
  clocked.advance(86_400_000 + 1_000);
  ok(G, (await clocked.k.lrange("daily-command:ai-usage:v1:2026-11-30", 0, -1)).length === 0 && (await clocked.k.get("daily-command:server-reports:v1")) !== null, "its TTL is carried over; keys without one stay");

  // re-run is idempotent (no duplicated list items / set members)
  await migrateKv(source, target, { prefix: "daily-command:" });
  ok(G, (await target.lrange("daily-command:jira-write-log:v1", 0, -1)).length === 3 && (await target.smembers("daily-command:invites:v1")).length === 2, "running it twice does not duplicate anything");
}
{
  const target = fresh();
  const r = await migrateKv(source, target, { prefix: "daily-command:", dryRun: true });
  ok(G, r.copied.string === 2 && r.dryRun === true && (await target.get("daily-command:server-reports:v1")) === null && (await target.lrange("daily-command:jira-write-log:v1", 0, -1)).length === 0, "dry-run counts what it would copy and writes nothing");
}
{
  const target = fresh();
  const broken: MigrationSource = { ...source, get: async (k) => { if (k.includes("server-reports")) throw new Error("boom"); return (data.get(k) as { value: unknown }).value; } };
  const r = await migrateKv(broken, target, { prefix: "daily-command:" });
  ok(G, r.failed.length === 1 && r.failed[0].key === "daily-command:server-reports:v1" && r.copied.string === 1 && r.verified === false, "one failing key is reported and the rest still migrate; verified is false");
}

// ---- --skip-existing: importing old data AFTER the new store has been in use must never overwrite newer data
{
  const target = fresh();
  await target.set("daily-command:app-state:v1:u:aaa", { updatedAtIso: "2026-12-05T00:00:00.000Z", newer: true });
  await target.rpush("daily-command:jira-write-log:v1", { n: 99 });
  await target.sadd("daily-command:invites:v1", "kept@x.com");
  const r = await migrateKv(source, target, { prefix: "daily-command:", skipExisting: true });
  ok(G, (await target.get<{ newer?: boolean }>("daily-command:app-state:v1:u:aaa"))?.newer === true, "skip-existing: a value already in the target is not overwritten");
  ok(G, JSON.stringify(await target.lrange("daily-command:jira-write-log:v1", 0, -1)) === '[{"n":99}]' && (await target.smembers("daily-command:invites:v1")).join() === "kept@x.com", "skip-existing: an existing list / set is left alone");
  ok(G, r.skippedExisting === 3, `skip-existing: the three existing keys are counted (${r.skippedExisting})`);
  ok(G, (await target.get("daily-command:server-reports:v1")) !== null && (await target.lrange("daily-command:ai-usage:v1:2026-11-30", 0, -1)).length === 2, "skip-existing: keys the target lacks are still copied");
  ok(G, r.verified === true, "skip-existing: verification covers only what was copied");
  const plain = await migrateKv(source, fresh(), { prefix: "daily-command:" });
  ok(G, plain.skippedExisting === 0, "without the flag nothing is counted as skipped-existing");
}
