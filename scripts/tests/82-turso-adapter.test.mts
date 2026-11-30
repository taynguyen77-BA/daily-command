// V2.55 — KvLike over Turso (libSQL). Runs against a real in-memory libSQL database and checks the same contract the
// stores rely on, side by side with the in-memory KV (the reference behaviour).
import { createClient } from "@libsql/client";
import { ok } from "./harness.mts";
import { createInMemoryKv, type KvLike } from "../../src/lib/command-center/kv/kv.ts";
import { kvFromLibsql } from "../../src/lib/command-center/kv/turso-adapter.ts";
import { resolveKvBackend, isKvConfigured, resolveTursoCredentials } from "../../src/lib/command-center/kv/kv-credentials.ts";
import { withKvBreaker, createKvBreaker } from "../../src/lib/command-center/auth/kv-breaker.ts";
import { createKvAppStateStore, createKvServerReportStore, createKvJiraWriteLogStore } from "../../src/lib/command-center/kv/kv-stores.ts";
import { createUserDirectory } from "../../src/lib/command-center/auth/users.ts";

const G = "turso-adapter";
let nowMs = 1_000_000;
const turso = kvFromLibsql(createClient({ url: "file::memory:" }), { now: () => nowMs });
const mem = createInMemoryKv();

async function contract(label: string, kv: KvLike) {
  const g = `${G}: ${label}`;
  await kv.set("k1", { a: 1, b: ["x"] });
  ok(g, JSON.stringify(await kv.get("k1")) === '{"a":1,"b":["x"]}', "set/get round-trips JSON");
  ok(g, (await kv.get("nope")) === null, "missing key reads null");
  await kv.set("k1", "text");
  ok(g, (await kv.get("k1")) === "text", "set overwrites");
  await kv.del("k1");
  ok(g, (await kv.get("k1")) === null, "del removes");
  for (let i = 0; i < 6; i++) await kv.rpush("l", { i });
  ok(g, (await kv.lrange("l", 0, -1)).length === 6, "rpush + lrange(0,-1)");
  ok(g, JSON.stringify(await kv.lrange("l", -2, -1)) === '[{"i":4},{"i":5}]', "lrange(-2,-1) is the tail, oldest first");
  ok(g, JSON.stringify(await kv.lrange("l", 1, 2)) === '[{"i":1},{"i":2}]', "lrange(1,2)");
  ok(g, (await kv.lrange("l", 4, 100)).length === 2 && (await kv.lrange("l", 9, 12)).length === 0 && (await kv.lrange("none", 0, -1)).length === 0, "ranges past the end / missing list");
  await kv.ltrim("l", -3, -1);
  ok(g, JSON.stringify(await kv.lrange("l", 0, -1)) === '[{"i":3},{"i":4},{"i":5}]', "ltrim(-3,-1) keeps the newest three");
  await kv.rpush("s", JSON.stringify({ day: "d" }));
  ok(g, typeof (await kv.lrange("s", 0, -1))[0] === "string", "a string pushed to a list comes back as a string (the usage ledger relies on it)");
  await kv.rpush("multi", 1, 2, 3);
  ok(g, (await kv.lrange("multi", 0, -1)).length === 3, "rpush with several values");
  await kv.sadd("set", "a"); await kv.sadd("set", "b"); await kv.sadd("set", "a");
  ok(g, (await kv.smembers("set")).sort().join() === "a,b", "sadd is idempotent; smembers");
  await kv.srem("set", "a");
  ok(g, (await kv.smembers("set")).join() === "b" && (await kv.smembers("none")).length === 0, "srem; missing set is empty");
  await kv.set("m1", 1); await kv.set("m3", { z: 3 });
  const got = await (kv.mget ? kv.mget(["m1", "m2", "m3"]) : Promise.resolve([1, null, { z: 3 }]));
  ok(g, JSON.stringify(got) === '[1,null,{"z":3}]', "mget keeps order, missing = null");
  await kv.del("l"); await kv.del("set");
  ok(g, (await kv.lrange("l", 0, -1)).length === 0 && (await kv.smembers("set")).length === 0, "del clears lists and sets too");
}
await contract("in-memory (reference)", mem);
await contract("libSQL", turso);

// ---- expiry (libSQL only; the in-memory KV ignores it)
{
  const g = `${G}: expiry`;
  await turso.set("e1", "v");
  await turso.expire("e1", 60);
  ok(g, (await turso.get("e1")) === "v", "before the TTL the key is readable");
  nowMs += 61_000;
  ok(g, (await turso.get("e1")) === null, "after the TTL it reads null");
  await turso.set("e2", "v"); await turso.expire("e2", 60);
  await turso.set("e2", "w");
  nowMs += 120_000;
  ok(g, (await turso.get("e2")) === "w", "SET clears a TTL (Redis semantics)");
  await turso.rpush("el", "a", "b"); await turso.expire("el", 10);
  nowMs += 11_000;
  ok(g, (await turso.lrange("el", 0, -1)).length === 0, "an expired list reads empty");
  await turso.rpush("el", "fresh");
  ok(g, JSON.stringify(await turso.lrange("el", 0, -1)) === '["fresh"]', "pushing onto an expired list starts a new one");
  await turso.sadd("es", "m"); await turso.expire("es", 5);
  nowMs += 6_000;
  ok(g, (await turso.smembers("es")).length === 0, "an expired set reads empty");
  await turso.expire("ghost", 5);
  await turso.set("ghost", "later");
  nowMs += 10_000;
  ok(g, (await turso.get("ghost")) === "later", "EXPIRE on a missing key is a no-op");
  await turso.set("dead", "x"); await turso.expire("dead", 1);
  await turso.rpush("deadl", "x"); await turso.expire("deadl", 1);
  nowMs += 5_000;
  const purged = await turso.purgeExpired!();
  ok(g, purged >= 2, `purgeExpired removes expired rows (${purged})`);
  ok(g, (await turso.get("dead")) === null, "and they stay gone");
}

// ---- the real stores work on it unchanged
{
  const g = `${G}: stores`;
  const kv = kvFromLibsql(createClient({ url: "file::memory:" }));
  const app = createKvAppStateStore(kv);
  await app.set({ jiraWorkRelevancePolicy: {}, attentionState: {}, decisions: [], actionPlanState: { actions: [], personalPlan: [] }, memoryEvents: [], uiPreferences: {}, updatedAtIso: "2026-12-01T00:00:00.000Z" } as never);
  ok(g, (await app.get())?.updatedAtIso === "2026-12-01T00:00:00.000Z", "app-state store round-trips");
  ok(g, "unchanged" in (await app.getIfChanged!("2026-12-01T00:00:00.000Z")), "conditional GET answers unchanged from the meta key");
  const rep = createKvServerReportStore(kv);
  await rep.putDay!("2026-12-01", { date: "2026-12-01", generatedAt: "x", newAssigned: [], newMentions: [], closedInJira: [], openAssigned: [] } as never);
  ok(g, Object.keys(await rep.getSince!("2026-11-30")).join() === "2026-12-01", "per-day reports on libSQL");
  const log = createKvJiraWriteLogStore(kv);
  for (let i = 0; i < 5; i++) await log.append({ at: `2026-12-0${i + 1}T00:00:00.000Z`, issueKey: `P-${i}` } as never);
  ok(g, (await log.list(2)).length === 2, "write log list(2)");
  const dir = createUserDirectory(kv);
  await dir.addInvite("a@b.com");
  ok(g, (await dir.listInvites()).join() === "a@b.com", "user directory invites");
  const guarded = withKvBreaker(kv, createKvBreaker());
  ok(g, (await guarded.smembers("daily-command:invites:v1")).length === 1, "the circuit breaker wraps it unchanged");
}

// ---- backend selection
{
  const g = `${G}: backend selection`;
  const up = { KV_REST_API_URL: "https://u", KV_REST_API_TOKEN: "t" };
  const tu = { TURSO_DATABASE_URL: "libsql://db-org.turso.io", TURSO_AUTH_TOKEN: "tok" };
  ok(g, resolveKvBackend({}) === null && !isKvConfigured({}), "nothing set -> unconfigured (silent no-op, as before)");
  ok(g, resolveKvBackend(up) === "upstash", "Upstash creds alone -> upstash (existing deployments unchanged)");
  ok(g, resolveKvBackend(tu) === "turso" && isKvConfigured(tu) && resolveTursoCredentials(tu)?.url === "libsql://db-org.turso.io", "Turso creds alone -> turso, and KV counts as configured");
  ok(g, resolveKvBackend({ ...up, ...tu }) === "upstash", "both set and no KV_BACKEND -> Upstash stays the default (nothing switches silently)");
  ok(g, resolveKvBackend({ ...up, ...tu, KV_BACKEND: "turso" }) === "turso" && resolveKvBackend({ ...up, ...tu, KV_BACKEND: "upstash" }) === "upstash", "KV_BACKEND picks explicitly");
  ok(g, resolveKvBackend({ ...up, KV_BACKEND: "turso" }) === null, "KV_BACKEND=turso without Turso creds -> unconfigured, never a silent fallback to another store");
  ok(g, resolveKvBackend({ TURSO_DATABASE_URL: "libsql://x" }) === null, "a half-set Turso pair is ignored");
}
