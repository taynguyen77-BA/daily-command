// V2.55 — automatic retention: history older than N days (default 45, DATA_RETENTION_DAYS) is deleted once a day from the
// cron. Only history families are touched (per-day server reports, the Jira write log, expired rows); accounts, profiles,
// invites, secrets, the synced app state and the notify baseline are never purged.
import fs from "node:fs";
import { createClient } from "@libsql/client";
import { ok } from "./harness.mts";
import { createInMemoryKv } from "../../src/lib/command-center/kv/kv.ts";
import { kvFromLibsql } from "../../src/lib/command-center/kv/turso-adapter.ts";
import { APP_STATE_KEY, JIRA_WRITE_LOG_KEY, NOTIFY_STATE_KEY, SERVER_REPORTS_KEY, createKvJiraWriteLogStore, createKvServerReportStore } from "../../src/lib/command-center/kv/kv-stores.ts";
import { trimSyncedAppState, DEFAULT_RETENTION_DAYS, resolveRetentionDays, retentionCutoffDate, runRetention, RETENTION_MARKER_KEY } from "../../src/lib/command-center/retention.ts";
import { createUserDirectory } from "../../src/lib/command-center/auth/users.ts";

const G = "retention";

// ---- configuration
ok(G, DEFAULT_RETENTION_DAYS === 45 && resolveRetentionDays({}) === 45, "default is 45 days");
ok(G, resolveRetentionDays({ DATA_RETENTION_DAYS: "30" }) === 30 && resolveRetentionDays({ DATA_RETENTION_DAYS: " 90 " }) === 90, "configurable");
ok(G, resolveRetentionDays({ DATA_RETENTION_DAYS: "0" }) === null && resolveRetentionDays({ DATA_RETENTION_DAYS: "off" }) === null && resolveRetentionDays({ DATA_RETENTION_DAYS: "never" }) === null, "0 / off / never turn it off");
ok(G, resolveRetentionDays({ DATA_RETENTION_DAYS: "abc" }) === 45 && resolveRetentionDays({ DATA_RETENTION_DAYS: "-5" }) === 45 && resolveRetentionDays({ DATA_RETENTION_DAYS: "2.5" }) === 45, "junk falls back to the default (never to 'delete everything')");
ok(G, resolveRetentionDays({ DATA_RETENTION_DAYS: "3" }) === 7 && resolveRetentionDays({ DATA_RETENTION_DAYS: "99999" }) === 3650, "clamped to 7..3650 days");
ok(G, retentionCutoffDate(new Date("2026-12-01T03:00:00.000Z"), 45) === "2026-10-17", "cutoff = the UTC day 45 days back");

// ---- the stores' own purge
const day = (d: string) => ({ date: d, generatedAt: `${d}T18:00:00.000Z`, newAssigned: [], newMentions: [], closedInJira: [], openAssigned: [] }) as never;
const dayList = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00.000Z`) + i * 86_400_000).toISOString().slice(0, 10));
{
  const kv = createInMemoryKv();
  const reports = createKvServerReportStore(kv);
  for (const d of dayList("2026-10-01", 10)) await reports.putDay!(d, day(d));
  const n = await reports.purgeBefore!("2026-10-06");
  ok(G, n === 5 && Object.keys((await reports.get())!.reports).join() === dayList("2026-10-06", 5).join(), "reports: days before the cutoff are deleted, the rest stay");
  ok(G, (await reports.purgeBefore!("2026-10-06")) === 0, "and a second purge deletes nothing");
  // legacy single blob
  const kv2 = createInMemoryKv();
  await kv2.set(SERVER_REPORTS_KEY, { baseline: { assignedOpenKeys: [], assignedAllKeys: [], seenMentionCommentIds: ["c"], lastRunIso: "2026-10-09T00:00:00.000Z" }, reports: Object.fromEntries(dayList("2026-10-01", 10).map((d) => [d, day(d)])) });
  const legacy = createKvServerReportStore(kv2);
  ok(G, (await legacy.purgeBefore!("2026-10-06")) === 5, "reports: a legacy blob is purged too");
  const left = (await legacy.get())!;
  ok(G, Object.keys(left.reports).length === 5 && left.baseline?.seenMentionCommentIds[0] === "c", "...and its baseline is kept");
  const none = createKvServerReportStore(createInMemoryKv());
  ok(G, (await none.purgeBefore!("2026-10-06")) === 0, "nothing stored -> 0");
}
{
  const kv = createInMemoryKv();
  const log = createKvJiraWriteLogStore(kv);
  for (const d of dayList("2026-10-01", 10)) await log.append({ at: `${d}T10:00:00.000Z`, issueKey: "P-1", action: "comment", outcome: "ok" });
  const n = await log.purgeBefore!("2026-10-06T00:00:00.000Z");
  ok(G, n === 5 && (await log.list(50)).length === 5 && (await log.list(1))[0].at.startsWith("2026-10-10"), "write log: entries older than the cutoff are dropped, the newest stay");
  ok(G, (await log.purgeBefore!("2026-10-06T00:00:00.000Z")) === 0, "a second purge deletes nothing");
}

// ---- the daily run, on Turso, with data that must survive
{
  let t = Date.parse("2026-12-01T03:00:00.000Z");
  const kv = kvFromLibsql(createClient({ url: "file::memory:" }), { now: () => t });
  const reports = createKvServerReportStore(kv);
  for (const d of dayList("2026-10-02", 60)) await reports.putDay!(d, day(d)); // 60 = the hard cap on stored days
  const log = createKvJiraWriteLogStore(kv);
  for (const d of dayList("2026-09-01", 91)) await log.append({ at: `${d}T10:00:00.000Z`, issueKey: "P-1", action: "comment", outcome: "ok" });
  await kv.set("short-lived", "x"); await kv.expire("short-lived", 1);
  // things that must never be purged, however old
  const dir = createUserDirectory(kv);
  await dir.addInvite("old-invite@x.com");
  await dir.setProfile("u_" + "a".repeat(24), { jira: { mode: "personal", tokenEnc: "enc", email: "a@x.com" }, slack: { mode: "none" }, notifyEnabled: true, dailySnapshotEnabled: true } as never);
  await kv.set(APP_STATE_KEY, { updatedAtIso: "2025-01-01T00:00:00.000Z" });
  await kv.set(NOTIFY_STATE_KEY, { lastCheckedAtIso: "2025-01-01T00:00:00.000Z", assignedIssueKeys: [], notifiedCommentIds: [] });
  await kv.set("daily-command:ai-provider:default", { sealed: "k" });

  t += 5_000;
  const r = await runRetention({ kv, now: new Date(t), days: 45, scopes: [undefined] });
  ok(G, r.ran === true && r.cutoff === "2026-10-17", "the run reports its cutoff");
  if (r.ran) {
    ok(G, r.reportsDeleted === 15, `15 report days older than the cutoff deleted (${r.reportsDeleted})`);
    ok(G, r.logEntriesDeleted === 46, `46 old write-log entries deleted (${r.logEntriesDeleted})`);
    ok(G, r.expiredRows >= 1, "expired rows were purged");
  }
  const remaining = Object.keys((await reports.get())!.reports);
  ok(G, remaining.length === 45 && remaining[0] === "2026-10-17" && remaining[remaining.length - 1] === "2026-11-30", "exactly the newest 45 days remain");
  ok(G, (await dir.listInvites()).join() === "old-invite@x.com" && (await dir.getProfile("u_" + "a".repeat(24))).jira.tokenEnc === "enc", "invites and member profiles (incl. the encrypted Jira token) are untouched");
  ok(G, (await kv.get<{ updatedAtIso: string }>(APP_STATE_KEY))?.updatedAtIso === "2025-01-01T00:00:00.000Z" && (await kv.get(NOTIFY_STATE_KEY)) !== null && (await kv.get("daily-command:ai-provider:default")) !== null, "app state, notify baseline and provider secrets are untouched, however old");

  const again = await runRetention({ kv, now: new Date(t + 3_600_000), days: 45, scopes: [undefined] });
  ok(G, again.ran === false && again.reason === "recent", "a second call within a day does nothing (once-a-day gate)");
  const next = await runRetention({ kv, now: new Date(t + 25 * 3_600_000), days: 45, scopes: [undefined] });
  ok(G, next.ran === true && next.reportsDeleted === 1, "the next day it runs again and removes the one day that aged out");
  ok(G, (await runRetention({ kv, now: new Date(t + 80 * 3_600_000), days: null, scopes: [undefined] })).ran === false, "days = null (disabled) never deletes");
  ok(G, !!(await kv.get(RETENTION_MARKER_KEY)), "the last-run marker is stored");

  // per-member scopes
  const kv2 = createInMemoryKv();
  const A = "u_" + "a".repeat(24), B = "u_" + "b".repeat(24);
  for (const u of [A, B]) for (const d of dayList("2026-10-02", 60)) await createKvServerReportStore(kv2, u).putDay!(d, day(d));
  const team = await runRetention({ kv: kv2, now: new Date("2026-12-01T03:00:00.000Z"), days: 45, scopes: [A, B] });
  ok(G, team.ran && team.reportsDeleted === 30 && Object.keys((await createKvServerReportStore(kv2, B).get())!.reports).length === 45, "team mode: every member's history is purged in their own scope");
}

// ---- the synced app state: old daily reports are not stored (the device keeps its own copy)
{
  const dr = Object.fromEntries(dayList("2026-09-01", 91).map((d) => [d, { date: d }]));
  const state = { updatedAtIso: "2026-12-01T00:00:00.000Z", decisions: [{ id: "d1" }], memoryEvents: [{ id: "e1" }], dailyReports: dr } as never;
  const trimmed = trimSyncedAppState(state, "2026-10-17") as { dailyReports: Record<string, unknown>; decisions: unknown[]; memoryEvents: unknown[] };
  const keys = Object.keys(trimmed.dailyReports);
  ok(G, keys.length === 45 && keys[0] === "2026-10-17", "daily reports older than the cutoff are dropped from the stored blob");
  ok(G, trimmed.decisions.length === 1 && trimmed.memoryEvents.length === 1, "decisions and memory events (the app's learning history) are never trimmed");
  ok(G, Object.keys((state as unknown as { dailyReports: object }).dailyReports).length === 91, "the input object is not mutated");
  const clean = { updatedAtIso: "x", dailyReports: { "2026-12-01": {} } } as never;
  ok(G, trimSyncedAppState(clean, "2026-10-17") === clean, "nothing to drop -> the same object (no copy)");
  ok(G, trimSyncedAppState({ updatedAtIso: "x" } as never, "2026-10-17") !== null, "a blob without dailyReports passes through");
  ok(G, Object.keys((trimSyncedAppState({ dailyReports: { "not-a-date": {}, "2026-12-01": {} } } as never, "2026-10-17") as { dailyReports: object }).dailyReports).join() === "not-a-date,2026-12-01", "a key that is not a date is kept (never guessed)");
}

// ---- wiring (static)
const stateRoute = fs.readFileSync("src/app/api/command-center/state/route.ts", "utf8");
ok(G, /trimSyncedAppState\(/.test(stateRoute) && /resolveRetentionDays\(/.test(stateRoute), "POST state trims old daily reports before storing");
const cron = fs.readFileSync("src/app/api/command-center/jira/sync/route.ts", "utf8");
ok(G, /runRetention\(/.test(cron) && /resolveRetentionDays\(/.test(cron), "the cron GET runs the retention pass");
