// V2.55 — automatic retention. Once a day (from the cron) history older than N days is deleted from KV so the store does
// not grow without bound. N is DATA_RETENTION_DAYS (default 45; 0 / off / never turns it off; clamped to 7..3650).
//
// Deliberately NOT a blanket "delete anything not touched for N days": a member who has been away for two months must not
// lose their Jira connection, profile or settings. Only HISTORY families are purged:
//   - per-day server reports (server-reports:v2:<date>, or the legacy blob's old days)
//   - the Jira write log (the oldest entries)
//   - rows whose TTL has passed (Turso expires lazily; the AI usage ledger relies on TTLs)
// Never purged: user records, profiles (incl. the encrypted Jira token and Slack webhook), invites, provider secrets, the
// synced app state, the notify baseline, preferences, briefing and reminders.
// (The browser's own local copy of reports is not touched either — this frees server storage only.)

import { createKvJiraWriteLogStore, createKvServerReportStore } from "./kv/kv-stores";
import type { KvLike } from "./kv/kv";

export const DEFAULT_RETENTION_DAYS = 45;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 3650;
export const RETENTION_MARKER_KEY = "daily-command:retention:last-run:v1";
const MIN_INTERVAL_MS = 20 * 3_600_000;

/** Days to keep, or null when retention is switched off. Junk never means "delete everything": it means the default. */
export function resolveRetentionDays(env: Record<string, string | undefined>): number | null {
  const raw = env.DATA_RETENTION_DAYS?.trim().toLowerCase();
  if (raw === undefined || raw === "") return DEFAULT_RETENTION_DAYS;
  if (raw === "0" || raw === "off" || raw === "never" || raw === "false") return null;
  if (!/^\d+$/.test(raw)) return DEFAULT_RETENTION_DAYS;
  return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, Number(raw)));
}

/** The UTC calendar day `days` before `now`: history dated before it is deleted. */
export function retentionCutoffDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

/** The synced app-state blob holds `dailyReports` (up to 730 days on a device) — by far its biggest part. The server stores
 *  only the days from `cutoff` on; each device keeps its own full copy (the sync merge never deletes local days), so nothing
 *  is lost where the reports are actually read. Decisions, memory events and everything else are left whole. Returns the
 *  SAME object when there is nothing to drop; keys that are not YYYY-MM-DD are kept. */
export function trimSyncedAppState<T extends { dailyReports?: Record<string, unknown> }>(state: T, cutoff: string): T {
  const reports = state.dailyReports;
  if (!reports || typeof reports !== "object") return state;
  const kept = Object.fromEntries(Object.entries(reports).filter(([k]) => !/^\d{4}-\d{2}-\d{2}$/.test(k) || k >= cutoff));
  return Object.keys(kept).length === Object.keys(reports).length ? state : { ...state, dailyReports: kept };
}

export type RetentionResult =
  | { ran: true; days: number; cutoff: string; reportsDeleted: number; logEntriesDeleted: number; expiredRows: number }
  | { ran: false; reason: "disabled" | "recent" };

export async function runRetention(args: { kv: KvLike; now: Date; days: number | null; scopes: (string | undefined)[]; force?: boolean }): Promise<RetentionResult> {
  if (args.days === null) return { ran: false, reason: "disabled" };
  if (!args.force) {
    const last = await args.kv.get<{ at?: string }>(RETENTION_MARKER_KEY).catch(() => null);
    const at = last?.at ? Date.parse(last.at) : NaN;
    if (Number.isFinite(at) && args.now.getTime() - at >= 0 && args.now.getTime() - at < MIN_INTERVAL_MS) return { ran: false, reason: "recent" };
  }
  const cutoff = retentionCutoffDate(args.now, args.days);
  const cutoffIso = `${cutoff}T00:00:00.000Z`;
  let reportsDeleted = 0;
  let logEntriesDeleted = 0;
  for (const uid of args.scopes) {
    reportsDeleted += (await createKvServerReportStore(args.kv, uid).purgeBefore?.(cutoff)) ?? 0;
    logEntriesDeleted += (await createKvJiraWriteLogStore(args.kv, uid).purgeBefore?.(cutoffIso)) ?? 0;
  }
  const expiredRows = (await args.kv.purgeExpired?.().catch(() => 0)) ?? 0;
  await args.kv.set(RETENTION_MARKER_KEY, { at: args.now.toISOString(), days: args.days, reportsDeleted, logEntriesDeleted, expiredRows });
  return { ran: true, days: args.days, cutoff, reportsDeleted, logEntriesDeleted, expiredRows };
}
