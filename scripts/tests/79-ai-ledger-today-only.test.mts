// V2.53.1 — the AI budget checks read the whole 7-day usage ledger (every record) up to 3x per AI request. The cap is a
// per-UTC-day number, so only today's list is needed; the 7-day read stays for the usage panel.
import fs from "node:fs";
import { ok } from "./harness.mts";
import { lastSevenDays, summarizeUsage, todayOnly, type AiUsageRecord } from "../../src/lib/command-center/ai/usage-ledger.ts";

const G = "ai-ledger-today";
const now = new Date("2026-11-30T10:00:00.000Z");
ok(G, todayOnly(now).length === 1 && todayOnly(now)[0] === "2026-11-30" && lastSevenDays(now)[6] === "2026-11-30", "todayOnly = the current UTC day (the last of the seven)");

const rec = (day: string, n: number): AiUsageRecord => ({ at: `${day}T09:00:00.000Z`, day, task: "t", model: "m", tier: "fast", inputTokens: n, outputTokens: n, cacheReadTokens: 0, cacheWriteTokens: 0, cached: false, outcome: "ok" }) as never;
const all = [rec("2026-11-26", 500), rec("2026-11-29", 700), rec("2026-11-30", 40), rec("2026-11-30", 60)];
const a = summarizeUsage(all, 1000, now, "kv");
const b = summarizeUsage(all.filter((r) => r.day === "2026-11-30"), 1000, now, "kv");
ok(G, a.remainingToday === b.remainingToday && a.today.totalTokens === b.today.totalTokens && a.selftestTokensToday === b.selftestTokensToday, "remainingToday / today totals are identical from today's records alone");

for (const f of ["src/lib/command-center/ai/server-runner.ts", "src/lib/command-center/ai/selftest-handler.ts"]) {
  const src = fs.readFileSync(f, "utf8");
  ok(G, !/listDays\(lastSevenDays/.test(src) && /listDays\(todayOnly/.test(src), `${f.split("/").pop()}: budget checks read today only`);
}
const usage = fs.readFileSync("src/app/api/command-center/ai/usage/route.ts", "utf8");
ok(G, /listDays\(lastSevenDays/.test(usage), "the usage panel still reads the 7 days");
