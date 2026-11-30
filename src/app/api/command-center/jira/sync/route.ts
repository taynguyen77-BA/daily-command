// V1.3 §4, §10-12 — the only route that ever talks to Jira. Credentials never leave this
// file. Returns the freshly normalized dataset; the client (store.ts syncJira()) is
// responsible for diffing it against existing local state and merging — this route is
// stateless per request, same pattern as the AI route.

import { NextResponse } from "next/server";
import { z } from "zod";
import {
  fetchIssueComments,
  fetchJiraIssueChangelog,
  fetchJiraIssues,
  fetchJiraProjects,
  fetchMentionedIssues,
  fetchRecentComments,
  getConfiguredProjectKeys,
  getJiraConfig,
  getJiraTimezoneOffsetMinutes,
  getJiraTimeZone,
  getProjectClientMap,
} from "@/lib/server/jira-client";
import { createServerReportStore } from "@/lib/server/server-report-store";
import { isServerDailyReportConfigured, reportSnapshotHourLocal } from "@/lib/command-center/server-daily-report";
import { createNotifyStore } from "@/lib/server/notify-store";
import { isNotifyStoreConfigured } from "@/lib/command-center/notify-state";
import { runCronForMembers, runCronTickWithHeartbeat } from "@/lib/command-center/jira/cron-tick";
import { createHeartbeatStore } from "@/lib/server/heartbeat-store";
import { createDigestStore, createNotifyPrefsStore } from "@/lib/server/notify-prefs-store";
import { createReminderIndexStore } from "@/lib/server/reminder-index-store";
import { createBriefingStore } from "@/lib/server/briefing-store";
import { createCronProgressStore } from "@/lib/server/cron-progress-store";
import { buildHeartbeat } from "@/lib/command-center/health";
import { isAuthEnabled } from "@/lib/command-center/auth/auth-config";
import { effectiveAccountId } from "@/lib/command-center/auth/principal";
import { planCronMembers } from "@/lib/command-center/auth/cron-plan";
import { isAppStateStoreConfigured } from "@/lib/command-center/app-state";
import { authSettings, encryptionKey, principalError, principalJira, requestPrincipal, userDirectory } from "@/lib/server/auth";
import { checkSyncRequestAuth } from "@/lib/command-center/jira/sync-auth";
import { normalizeIssues, normalizeProjects } from "@/lib/command-center/jira/normalize";
import { buildMentionEvents, latestOwnCommentAt, selectRecentMentionCandidates } from "@/lib/command-center/jira/mentions";
import { changelogToScopeSignals, selectPrioritizedIssueKeys } from "@/lib/command-center/jira/scope-drift";
import { mapWithConcurrency, jiraBootstrapDays, jiraConcurrency } from "@/lib/command-center/jira/concurrency";
import type { ConversationState } from "@/lib/command-center/conversation-state";
import { conversationEnrichCap } from "@/lib/command-center/conversation-select";
import { enrichConversations } from "@/lib/command-center/conversation-enrich";
import { formatJqlSince, computeResumeCursor, isValidCustomFieldId, JIRA_MAX_ISSUES, JIRA_PAGE_SIZE } from "@/lib/command-center/jira/http";
import { resolveEffectiveProjectKeys } from "@/lib/command-center/jira/project-scope";
import type { MentionEvent, MyTicketActivity } from "@/lib/command-center/types";
import { kvBreaker, vercelKv } from "@/lib/server/kv-client";
import { resolveRetentionDays, runRetention, type RetentionResult } from "@/lib/command-center/retention";
import { isKvConfigured } from "@/lib/command-center/kv/kv-credentials";

export const runtime = "nodejs";
// P2.1 — Vercel function ceiling for the sync (the optional enrichments stop at SYNC_DEADLINE_MS, before it).
// Plan caveat: Hobby caps functions at 10-60 s depending on config; raising this needs a plan that allows it.
export const maxDuration = 60;
const SYNC_DEADLINE_MS = 50_000;

const syncRequestSchema = z.object({
  sinceIso: z.string().optional(),
  /** C2 (R5) — the first sync was truncated: keep the bootstrap window while resuming. */
  bootstrapPending: z.boolean().optional(),
  // V2.3 §7 — Focus Project Scope, enforced BEFORE issue ingestion (never fetch-then-filter).
  scopeMode: z.enum(["ALL", "FOCUSED"]).optional(),
  projectKeys: z.array(z.string()).optional(),
  // V2.10 §2 — the configured PersonalIdentity's Jira accountId, sent by the client only
  // when one is set (see store.ts syncJira). Optional: absent means "mention tracking is not
  // configured for this installation", never an error — same contract as every other
  // optional Jira capability in this app.
  accountId: z.string().optional(),
  // B4 — the sprint custom field id configured in Data & Settings. Only Jira's own
  // `customfield_<digits>` form is accepted; anything else is ignored, never sent to Jira.
  sprintFieldId: z.string().optional(),
  // P3.2 — the client's cached conversation states as key -> the issue `updated` they were computed at (no content):
  // a ticket whose `updated` is unchanged is not fetched again.
  conversationCache: z.record(z.string(), z.string()).refine((o) => Object.keys(o).length <= 2000, "too many cached tickets").optional(),
});

/**
 * V2.10 §4 — automated cron requests (see vercel.json / .github/workflows/sync.yml) carry
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * V2.15 §2 — CRON_SECRET alone made the in-app "Sync Now" button 401 (a browser can never
 * safely hold CRON_SECRET). This also accepts `Authorization: Bearer <APP_STATE_SECRET>` —
 * the same paired secret the browser holds for Cross-Device Sync (see device-pairing.ts) —
 * so a paired browser's manual Sync Now works even while CRON_SECRET locks down the
 * unattended path. The two secrets are never merged into one trust level (see sync-auth.ts's
 * own comment); this function just accepts either.
 *
 * V2.18 §4 — this route is a real, unauthenticated-internet-reachable endpoint that fetches
 * live Jira data using this server's own credentials; see sync-auth.ts's own comment for why
 * "neither secret configured" is now a 503 (not available), never open.
 */
function authorizeSyncRequest(req: Request): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  return checkSyncRequestAuth(req.headers.get("authorization"), process.env.CRON_SECRET, process.env.APP_STATE_SECRET);
}

export async function POST(req: Request) {
  const auth = authorizeSyncRequest(req);
  // L2 — sign-in on: the signed-in member (CRON_SECRET only on the cron GET below).
  const principal = await requestPrincipal(req, { legacy: auth });
  if (principal.kind === "error") {
    return NextResponse.json({ ok: false, error: principal.error, errorKind: principal.status === 503 && principal.missing ? "not-configured" : "cron-unauthorized", ...(principal.missing ? { missing: principal.missing } : {}) }, { status: principal.status });
  }

  // L3 — a member syncs with their own Jira connection; their verified accountId is authoritative.
  const memberJira = principal.kind === "user" ? await principalJira(principal) : null;
  if (memberJira && !memberJira.ok) return NextResponse.json({ ok: false, error: memberJira.error, errorKind: memberJira.errorKind }, { status: memberJira.status });
  const config = memberJira?.ok ? memberJira.config : getJiraConfig();
  if (!config) {
    return NextResponse.json({ ok: false, error: "Jira is not configured on the server.", errorKind: "not-configured" }, { status: 503 });
  }

  let body: unknown = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    return NextResponse.json({ ok: false, error: "Malformed request body.", errorKind: "malformed-response" }, { status: 400 });
  }
  const parsedRequest = syncRequestSchema.safeParse(body);
  if (!parsedRequest.success) {
    return NextResponse.json({ ok: false, error: "Request did not match the expected shape.", errorKind: "malformed-response" }, { status: 400 });
  }

  const scopeMode = parsedRequest.data.scopeMode ?? "ALL";
  // §23 — a FOCUSED request with zero project keys must never be reinterpreted as
  // unrestricted. The client (store.ts syncJira) already refuses to call this route in that
  // state, but the route itself must not trust that — an empty `project in ()` clause would
  // be invalid JQL anyway, so this is refused explicitly with an honest error rather than
  // silently falling through to an unbounded sync.
  if (scopeMode === "FOCUSED" && (!parsedRequest.data.projectKeys || parsedRequest.data.projectKeys.length === 0)) {
    return NextResponse.json(
      { ok: false, error: "No Focus Projects selected. Select at least one project in Data & Settings before syncing.", errorKind: "not-configured" },
      { status: 400 }
    );
  }

  const syncStartedAt = Date.now();
  const deadline = syncStartedAt + SYNC_DEADLINE_MS;
  const concurrency = jiraConcurrency();
  const today = new Date().toISOString().slice(0, 10);
  const projectKeys = resolveEffectiveProjectKeys(getConfiguredProjectKeys(), { mode: scopeMode, projectKeys: parsedRequest.data.projectKeys ?? [] });
  // §7 — the same "never send an unbounded query when a real restriction was intended" logic
  // as above, this time for the merged (env ∩ focus) case: an operator-configured
  // JIRA_PROJECT_KEYS with zero overlap against the user's focus selection is a real,
  // reportable misconfiguration, not silently treated as "no restriction".
  if (scopeMode === "FOCUSED" && projectKeys && projectKeys.length === 0) {
    return NextResponse.json(
      { ok: false, error: "The selected Focus Projects have no overlap with this server's configured JIRA_PROJECT_KEYS restriction.", errorKind: "not-configured" },
      { status: 400 }
    );
  }

  const projectsResult = await fetchJiraProjects(config);
  if (!projectsResult.ok) {
    return NextResponse.json({ ok: false, error: projectsResult.error, errorKind: projectsResult.errorKind }, { status: 502 });
  }

  // V1.7 §10 — the client sends the raw lastSyncCompletedAt ISO datetime; only this route
  // knows any configured JIRA_TIMEZONE_OFFSET_MINUTES, so the actual JQL cursor is computed
  // here. See jira/http.ts buildIncrementalSinceParam for the safety reasoning.
  const jqlSinceIso = parsedRequest.data.sinceIso ? formatJqlSince(parsedRequest.data.sinceIso, getJiraTimezoneOffsetMinutes(), getJiraTimeZone()) : undefined;

  const sprintFieldId = isValidCustomFieldId(parsedRequest.data.sprintFieldId) ? parsedRequest.data.sprintFieldId : undefined;
  const keepBootstrap = !!jqlSinceIso && parsedRequest.data.bootstrapPending === true;
  const bootstrapDays = jqlSinceIso && !keepBootstrap ? 0 : jiraBootstrapDays();
  const issuesResult = await fetchJiraIssues(config, { sinceIso: jqlSinceIso, projectKeys, extraFields: sprintFieldId ? [sprintFieldId] : undefined, bootstrapDays, ...(keepBootstrap ? { keepBootstrap } : {}) });
  if (!issuesResult.ok) {
    return NextResponse.json({ ok: false, error: issuesResult.error, errorKind: issuesResult.errorKind }, { status: 502 });
  }

  // V2.18 §5 — truncated is now observed directly by the pagination loop itself (see
  // jira/http.ts), not inferred here from recordsFetched >= JIRA_MAX_ISSUES (which would
  // false-positive on a genuine result of exactly JIRA_MAX_ISSUES issues). resumeSinceIso is
  // the boundary the NEXT sync must ask for — see store.ts's syncJira, which advances its
  // incremental cursor to this instead of syncedAt whenever a sync is partial, so a truncated
  // sync can never silently skip whatever it didn't fetch.
  const truncated = issuesResult.truncated === true;
  const resumeSinceIso = computeResumeCursor(issuesResult.data, truncated);
  const warnings: string[] = [];
  if (bootstrapDays > 0) warnings.push(`Initial sync limited to open tickets + last ${bootstrapDays} days (JIRA_BOOTSTRAP_DAYS; 0 disables).`);
  if (truncated) {
    warnings.push(`Result set reached the ${JIRA_MAX_ISSUES}-issue safety cap — this sync is partial. It will automatically resume from where it stopped on the next sync.`);
  }

  const options = { baseUrl: config.baseUrl, projectToClient: getProjectClientMap(), today, sprintFieldId };
  const jiraProjects = projectKeys ? projectsResult.data.filter((p) => projectKeys.includes(p.key)) : projectsResult.data;
  const { projects, clients } = normalizeProjects(jiraProjects, options);
  const { workItems, dependencies } = normalizeIssues(issuesResult.data, options);

  // V1.4 §32-33 — best-effort Scope Drift: changelog is fetched only for a small
  // prioritized set of issues, never all of them. A per-issue failure here never fails
  // the sync — those items simply keep the documented scopeChangeCount: 0 limitation.
  const prioritizedKeys = selectPrioritizedIssueKeys(workItems.map((w) => ({ key: w.key, priority: w.priority, blocked: w.blocked, dueDate: w.dueDate, fixVersion: w.fixVersion })));
  const scopeChangeCounts = new Map<string, number>();
  // D4/D6 — the configured user's own latest comment / changelog entry per issue, from the
  // comments and changelogs this sync fetches anyway (no extra Jira calls).
  const myActivity: Record<string, MyTicketActivity> = {};
  const noteMine = (key: string, field: "lastCommentAt" | "lastActivityAt", at: string | undefined) => {
    if (!at) return;
    const cur = (myActivity[key] ??= {});
    if (!cur[field] || at > cur[field]!) cur[field] = at;
    if (field === "lastCommentAt" && (!cur.lastActivityAt || at > cur.lastActivityAt)) cur.lastActivityAt = at;
  };
  const requestAccountId = effectiveAccountId(memberJira?.ok ? memberJira.accountId : undefined, parsedRequest.data.accountId);
  let skippedEnrichments = 0;
  const changelogRun = await mapWithConcurrency(prioritizedKeys, concurrency, async (key) => {
      try {
        const result = await fetchJiraIssueChangelog(config, key);
        if (result.ok && requestAccountId) {
          for (const h of result.data) if (h.author?.accountId === requestAccountId) noteMine(key, "lastActivityAt", h.created);
        }
        if (result.ok) scopeChangeCounts.set(key, changelogToScopeSignals(`jira-${key}`, result.data).length);
      } catch {
        // best-effort — a changelog failure never fails the sync
      }
  }, { deadline });
  skippedEnrichments += changelogRun.skipped.length;
  const enrichedWorkItems = scopeChangeCounts.size === 0 ? workItems : workItems.map((w) => (scopeChangeCounts.has(w.key) ? { ...w, scopeChangeCount: scopeChangeCounts.get(w.key)! } : w));
  const scopeChangesDetected = Array.from(scopeChangeCounts.values()).reduce((s, n) => s + n, 0);

  // V2.10 §2 — "who mentioned me in a comment?" A second, separate search — never bulk
  // comment fetching (see jira/http.ts's own comment on why). Best-effort: a failure here
  // never fails the sync, same discipline as the changelog enrichment above; the client
  // simply keeps whatever mentionEvents it already had from the previous sync.
  let mentionEvents: MentionEvent[] | undefined;
  const accountId = requestAccountId;
  if (accountId) {
    try {
      // V2.18 §6 — same projectKeys the main issue fetch above uses, so a FOCUSED sync never
      // even fetches a mention outside the current Focus Project Scope (see
      // fetchMentionedIssuesWith's own comment).
      const mentionedResult = await fetchMentionedIssues(config, accountId, jqlSinceIso, projectKeys);
      if (mentionedResult.ok) {
        const events: MentionEvent[] = [];
        const checkedKeys = new Set<string>();
        const mentionRun = await mapWithConcurrency(mentionedResult.data, concurrency, async (issue) => {
            checkedKeys.add(issue.key);
            try {
              const commentsResult = await fetchIssueComments(config, issue.key);
              if (commentsResult.ok) {
                events.push(...buildMentionEvents(issue.key, commentsResult.data, accountId, { baseUrl: config.baseUrl, today }));
                noteMine(issue.key, "lastCommentAt", latestOwnCommentAt(commentsResult.data, accountId));
              }
            } catch {
              // best-effort — a single issue's comment fetch failure never fails the sync
            }
        }, { deadline });
        skippedEnrichments += mentionRun.skipped.length;

        // V2.17 — recency fallback: Jira's comment-search JQL above has a real indexing lag
        // for brand-new comments, so a very recent mention can be undiscoverable through it
        // for a while — see selectRecentMentionCandidates's own comment for the full
        // reasoning and the real-instance evidence behind it.
        const recentCandidates = selectRecentMentionCandidates(issuesResult.data, checkedKeys, Date.now());
        const recentRun = await mapWithConcurrency(recentCandidates, concurrency, async (issue) => {
            try {
              const commentsResult = await fetchIssueComments(config, issue.key);
              if (commentsResult.ok) {
                events.push(...buildMentionEvents(issue.key, commentsResult.data, accountId, { baseUrl: config.baseUrl, today }));
                noteMine(issue.key, "lastCommentAt", latestOwnCommentAt(commentsResult.data, accountId));
              }
            } catch {
              // best-effort — a single issue's comment fetch failure never fails the sync
            }
        }, { deadline });
        skippedEnrichments += recentRun.skipped.length;

        mentionEvents = events;
      }
    } catch {
      // best-effort — mention tracking never fails the sync
    }
  }

  // P3.2 — whose turn is it? At most CONVERSATION_ENRICH_CAP open tickets (mine / blocked / mentioned / top-scored),
  // newest 5 comments each, through the bounded pool and inside the same deadline. Tickets whose `updated` is
  // unchanged since the client's cached state cost no request. No accountId -> skipped entirely, as before.
  let conversation: Record<string, ConversationState> | undefined;
  if (requestAccountId) {
    const issueUpdatedByKey = Object.fromEntries(issuesResult.data.map((i) => [i.key, i.fields.updated]));
    const assigneeByKey = new Map(issuesResult.data.map((i) => [i.key, i.fields.assignee?.accountId]));
    const enriched = await enrichConversations(
      {
        workItems,
        accountId: requestAccountId,
        mentionedKeys: Array.from(new Set((mentionEvents ?? []).map((e) => e.issueKey))),
        topKeys: prioritizedKeys,
        issueUpdatedByKey,
        cache: parsedRequest.data.conversationCache,
        cap: conversationEnrichCap(),
        assigneeByKey,
        today,
        concurrency,
        deadline,
      },
      (key) => fetchRecentComments(config, key, 5)
    );
    if (enriched.requested + enriched.skipped > 0) conversation = enriched.conversation;
    skippedEnrichments += enriched.skipped;
  }

  // P2.1 — the core issue data is always returned; enrichments that did not start before the
  // deadline make the sync `partial` (they are best-effort and refreshed by the next sync).
  const partial = skippedEnrichments > 0;
  if (partial) warnings.push(`Sync time budget reached — ${skippedEnrichments} optional enrichment request(s) (changelogs / mention comments) were skipped; the issue data is complete.`);
  return NextResponse.json({
    ok: true,
    ...(partial ? { partial: true } : {}),
    data: { clients, projects, workItems: enrichedWorkItems, dependencies },
    recordsFetched: issuesResult.recordsFetched,
    syncedAt: new Date().toISOString(),
    durationMs: Date.now() - syncStartedAt,
    scopeChangesDetected,
    projectsDiscovered: jiraProjects.length,
    mentionEvents,
    ...(conversation ? { conversation } : {}),
    ...(requestAccountId ? { myActivity } : {}),
    warnings,
    // V2.18 §5 — truncated/resumeSinceIso let the client (store.ts syncJira) distinguish a
    // genuinely complete sync from a partial one and advance its incremental cursor safely.
    truncated,
    resumeSinceIso,
    // V1.8 §17 — pages is derived from the same page size the connector actually used
    // (jira/http.ts), never a separately-tracked/duplicated counter.
    pages: Math.ceil(issuesResult.recordsFetched / JIRA_PAGE_SIZE) || (issuesResult.recordsFetched === 0 ? 0 : 1),
    changelogRequests: prioritizedKeys.length,
    // V2.3 §9, §20 — honest scope diagnostics: exactly what this sync actually requested,
    // never implying every discovered project was fetched when scope narrowed it.
    scopeMode,
    focusedProjectCount: scopeMode === "FOCUSED" ? projectKeys?.length ?? 0 : undefined,
    focusedProjects: scopeMode === "FOCUSED" ? projectKeys : undefined,
  });
}

/**
 * V2.10 §4 — Vercel Cron Jobs (see vercel.json) and the GitHub Actions fallback always issue a
 * GET. K3 (V2.39) — the GET no longer runs the POST sync above: a cron has no browser to merge
 * a full dataset into, so that sync (every issue, changelogs, mention comments) was fetched and
 * thrown away. It now runs only the server-side steps that persist something (jira/cron-tick.ts):
 *
 * V2.13 §2 — the notify check, when PERSONAL_JIRA_ACCOUNT_ID and Vercel KV are configured
 * (notify-state.ts/notify-store.ts).
 *
 * E4 — the day's server-side standup snapshot, when Vercel KV + APP_STATE_SECRET +
 * PERSONAL_JIRA_ACCOUNT_ID are configured (server-daily-report.ts), so a Daily Report exists
 * even for a day the app was never opened.
 *
 * Without an account id (or with neither step configured) the cron makes no Jira call at all.
 * The browser's Sync Now keeps using POST, unchanged.
 */
/** V2.55 — once a day, delete history older than DATA_RETENTION_DAYS (default 45; see retention.ts). Best effort: a failure
 *  never fails the cron, and it only runs when KV is configured. */
async function retentionPass(): Promise<{ retention: RetentionResult } | Record<string, never>> {
  try {
    const days = resolveRetentionDays(process.env);
    if (days === null || !isKvConfigured(process.env)) return {};
    const scopes = isAuthEnabled(process.env) ? [undefined, ...((await userDirectory()?.listUsers())?.map((u) => u.uid) ?? [])] : [undefined];
    return { retention: await runRetention({ kv: vercelKv, now: new Date(), days, scopes }) };
  } catch {
    return {};
  }
}

/** V2.54 — KV over quota / unreachable: skip this tick quietly (HTTP 200, so the scheduler does not turn red) instead of
 *  hammering the store; the next tick after the cooldown runs normally. Only ever answered AFTER the caller is authorized. */
const kvSkipResponse = () => NextResponse.json({ ok: true, cron: true, ran: { notify: false, snapshot: false }, warnings: ["Cloud storage is unavailable (usage limit or outage) — this run was skipped and will resume on its own."], skipped: "kv-unavailable" });

export async function GET(req: Request) {
  const auth = authorizeSyncRequest(req);
  // L4 — sign-in on: CRON_SECRET only, and one run per member (their Jira, stores, Slack, timezone).
  if (isAuthEnabled(process.env)) return memberCron(req);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error, errorKind: "cron-unauthorized" }, { status: auth.status });
  }
  if (kvBreaker.isOpen()) return kvSkipResponse();
  const config = getJiraConfig();
  if (!config) {
    return NextResponse.json({ ok: false, error: "Jira is not configured on the server.", errorKind: "not-configured" }, { status: 503 });
  }
  const accountId = process.env.PERSONAL_JIRA_ACCOUNT_ID;
  if (!accountId) {
    const warnings = ["PERSONAL_JIRA_ACCOUNT_ID is not set — the cron has nothing to do (notify and the daily snapshot both need it)."];
    // P2.2 — still a heartbeat, so the health chip says why instead of "never ran".
    const store = createHeartbeatStore();
    try {
      await store.set(buildHeartbeat({ startedAt: Date.now(), finishedAt: Date.now(), notified: 0, warnings, previous: await store.get() }));
    } catch {
      // best-effort
    }
    return NextResponse.json({ ok: true, cron: true, ran: { notify: false, snapshot: false }, warnings, ...(await retentionPass()) });
  }
  const result = await runCronTickWithHeartbeat(fetch, config, accountId, {
    notifyStore: isNotifyStoreConfigured() ? createNotifyStore() : undefined,
    timezoneOffsetMinutes: getJiraTimezoneOffsetMinutes(),
    ...(getJiraTimeZone() ? { timeZone: getJiraTimeZone() } : {}),
    smartNotify: { prefsStore: createNotifyPrefsStore(), digestStore: createDigestStore() },
    ...(isNotifyStoreConfigured() ? { reminders: { store: createReminderIndexStore() }, briefing: { store: createBriefingStore(), remindersStore: createReminderIndexStore() } } : {}),
    snapshot: isServerDailyReportConfigured(process.env)
      ? { store: createServerReportStore(), now: new Date(), timezoneOffsetMinutes: getJiraTimezoneOffsetMinutes(), snapshotHourLocal: reportSnapshotHourLocal(process.env) }
      : undefined,
  }, createHeartbeatStore());
  return NextResponse.json({ ...result, ...(await retentionPass()) });
}

/** L4 — the cron with team sign-in on: notify + snapshot for every member who turned them on
 *  and has a usable Jira connection, sequentially within a time budget; one member's failure
 *  never stops the others. */
async function memberCron(req: Request) {
  const principal = await requestPrincipal(req, { allowCron: true });
  if (principal.kind === "error") return principalError(principal);
  if (principal.kind !== "cron") return NextResponse.json({ ok: false, error: "The cron run needs Authorization: Bearer <CRON_SECRET>.", errorKind: "cron-unauthorized" }, { status: 401 });
  if (kvBreaker.isOpen()) return kvSkipResponse();
  const directory = userDirectory();
  if (!directory) return NextResponse.json({ ok: false, error: "Sign-in needs Vercel KV.", errorKind: "not-configured" }, { status: 503 });
  const { plans, skipped } = await planCronMembers(directory, process.env, encryptionKey(), authSettings().allowSharedJira, (uid) => createCronProgressStore(uid).get());
  const budget = Number(process.env.CRON_RUN_BUDGET_MS);
  const result = await runCronForMembers(fetch, plans, {
    storesFor: (uid) => ({ notifyStore: isNotifyStoreConfigured() ? createNotifyStore(uid) : undefined, reportStore: isAppStateStoreConfigured() ? createServerReportStore(uid) : undefined, reminderStore: isNotifyStoreConfigured() ? createReminderIndexStore(uid) : undefined, briefingStore: isNotifyStoreConfigured() ? createBriefingStore(uid) : undefined }),
    heartbeatFor: (uid) => createHeartbeatStore(uid),
    smartNotifyFor: (uid) => ({ prefsStore: createNotifyPrefsStore(uid), digestStore: createDigestStore(uid) }),
    progressFor: (uid) => createCronProgressStore(uid),
    now: () => new Date(),
    snapshotHourLocal: reportSnapshotHourLocal(process.env),
    budgetMs: Number.isFinite(budget) && budget > 0 ? budget : 50_000,
  });
  return NextResponse.json({ ...result, skipped: [...skipped, ...result.skipped], ...(await retentionPass()) });
}
