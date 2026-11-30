// BA/PO/PM Daily Command Center — core data model.
// Local-first: all working state lives in the browser (IndexedDB). A small server side exists for opt-in features only
// (KV: notify baseline, cross-device sync, daily snapshots, write log, AI usage; team sign-in is OFF unless AUTH_ENABLED=true).

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export type RiskLevel = "HIGH" | "MEDIUM" | "LOW";
export type WorkItemStatus = "Not Started" | "In Progress" | "Blocked" | "In Review" | "Done";
export type WorkItemType = "story" | "bug" | "task" | "production-issue" | "release";
// V1.2 §9 adds "recommended" | "accepted" | "in-progress" to the lifecycle (additive —
// existing code paths only ever produce "open"/"completed"/"deferred"/"snoozed"/"blocked").
export type ActionStatus = "open" | "recommended" | "accepted" | "in-progress" | "completed" | "deferred" | "snoozed" | "blocked";
export type CommAudience = "Client" | "Engineering" | "QA" | "Product" | "Management" | "Other";

export interface Client {
  id: string;
  name: string;
}

export interface Project {
  id: string;
  name: string;
  clientId: string;
  releaseDate?: string; // ISO date
  status: "on-track" | "at-risk" | "delayed" | "complete";
  // V1.3 §13 — source attribution (additive). Never fabricated: sourceUrl is only set
  // when a real base URL is configured, never guessed.
  sourceType?: EvidenceSourceType;
  sourceId?: string;
  sourceUrl?: string;
}

export interface Dependency {
  id: string;
  workItemId: string;
  description: string;
  dependsOnTeam: string;
  status: "unresolved" | "resolved";
  ownerId?: string;
  raisedDate: string; // ISO date
  resolvedDate?: string;
  /** W3 — the blocking issue's key and the Jira link type (additive; absent on data synced before V2.48 — the key is then read from `description`). */
  blockerKey?: string;
  linkType?: string;
}

export interface Requirement {
  id: string;
  projectId: string;
  title: string;
  status: "draft" | "approved" | "changed" | "deprecated";
  businessImpact: 1 | 2 | 3 | 4 | 5;
  testCoveragePct?: number; // 0-100, undefined = no coverage tracked
}

// V2.18 §7 — discriminates which of risk-detection.ts's rules produced an auto-detected
// risk. Absent on manually-logged/imported risks. This is the "rule/type" identity component
// a stable fingerprint needs — title text alone is neither reliably stable (R6's title embeds
// an age-in-days that changes daily even though the underlying condition hasn't) nor
// project-distinguishing (R6/R7/R10's titles carry no project/client token at all).
export type RiskRuleId =
  | "deadline-risk" // R1
  | "blocked-dependency" // R2
  | "no-owner" // R3
  | "stalled" // R4
  | "scope-unstable" // R5
  | "dependency-unresolved" // R6
  | "weak-test-coverage" // R7
  | "release-readiness" // R8
  | "production-no-followup" // R9
  | "owner-overload" // R10
  | "forecast-slip"; // R11 — P3.4: similar tickets suggest this one will miss its due date

export interface Risk {
  id: string;
  projectId: string;
  title: string;
  level: RiskLevel;
  reason: string;
  evidence: string[];
  potentialImpact: string;
  mitigation: string;
  status: "open" | "closed";
  confidence: number; // 0-1
  detectedAt: string; // ISO date
  sourceWorkItemIds: string[];
  auto?: boolean; // true = detected by the deterministic risk engine, not manually logged
  /** V2.18 §7 — which rule fired (auto risks only). Paired with identityKey below to build a
   *  stable cross-project/cross-day fingerprint (see risk-detection.ts's riskFingerprint) —
   *  never used for display. */
  ruleId?: RiskRuleId;
  /** V2.18 §7 — a rule-scoped stable natural key: whichever real-world thing (a WorkItem,
   *  Dependency, Requirement, Project id, or owner name) is genuinely the SAME thing across
   *  days for that rule. Distinct from sourceWorkItemIds, which stays a display/evidence
   *  field and can legitimately change membership day to day (e.g. R8/R10's item sets)
   *  without the underlying risk being "different". Never shown in the UI. Auto risks only. */
  identityKey?: string;
}

// V1.2 widens Decision status to a richer memory-tracking set while keeping the original
// two values valid — old persisted data and existing call sites keep working unchanged.
// V1.5 §5 adds a full decision lifecycle (additive — nothing removed). The system never
// automatically moves a decision into a terminal status (EFFECTIVE/INEFFECTIVE/SUPERSEDED);
// every transition here is a human-initiated store.updateDecision()/confirm*() call.
export type DecisionStatus =
  | "pending"
  | "made"
  | "ACTIVE"
  | "AT_RISK"
  | "SUPERSEDED"
  | "REVISIT_REQUIRED"
  | "PROPOSED"
  | "UNDER_REVIEW"
  | "DECIDED"
  | "IMPLEMENTING"
  | "VALIDATING"
  | "EFFECTIVE"
  | "INEFFECTIVE"
  | "UNKNOWN";

export interface Decision {
  id: string;
  projectId: string;
  clientId?: string;
  title: string;
  status: DecisionStatus;
  description: string;
  dueDate?: string;
  // V1.2 Decision Memory additions (all optional/additive — see BUILD REQUEST V1.2 §6):
  date?: string; // when the decision was made
  context?: string;
  decision?: string; // the decision text itself, distinct from the short `title`
  owner?: string;
  impact?: string;
  relatedWorkItemIds?: string[];
  evidenceIds?: string[];
  // V1.5 §4, §8-14 — Decision Loop additions. All optional; legacy decisions never require them.
  options?: DecisionOption[]; // the option set considered, persisted for inspectability (§43)
  selectedOption?: string; // the chosen option's label
  expectedOutcome?: string;
  reviewDate?: string;
  outcome?: string; // free-text observed-outcome note
  outcomeStatus?: DecisionEffectivenessClass;
  relatedActionIds?: string[];
  relatedRiskIds?: string[];
  relatedDependencyIds?: string[];
}

/** V1.5 §8 — one AI-generated option for a decision. Never invents numeric outcomes (§8). */
export interface DecisionOption {
  id: string; // "A" | "B" | "C" | "D"
  label: string;
  rationale: string;
  upside: string;
  downside: string;
  dependencies: string[];
  risks: string[];
  evidence: string[];
  confidence: number;
}

export type DecisionEffectivenessClass = "EFFECTIVE" | "PARTIALLY_EFFECTIVE" | "INEFFECTIVE" | "UNKNOWN";

export interface Action {
  id: string;
  title: string;
  why: string;
  relatedWorkItemId?: string;
  owner?: string;
  status: ActionStatus;
  estimateMinutes: number;
  dueDate?: string;
  note?: string;
  createdAt: string;
  completedAt?: string;
  snoozedUntil?: string;
  /** G1 — a deferred ticketless action comes back (is open again) on this local date. */
  deferredUntil?: string;
  /** G1 — why a ticketless action is blocked. */
  blockedReason?: string;
  /** G1 — when `status` last changed (ISO). Lets the ticket-state migration tell which of an
   *  action status and a TicketWorkState is newer. Absent on older records. */
  statusChangedAt?: string;
  outcome?: string; // V1.2 §9 — optional, recorded when the action is completed
  // V1.5 §17-19 — Action Loop additions. All optional/additive.
  expectedOutcome?: string;
  relatedDecisionId?: string;
  relatedRiskId?: string;
  relatedDependencyId?: string;
  outcomeDate?: string;
  outcomeStatus?: ActionOutcomeStatus;
  // V2.0 §8 — provenance, mirroring PersonalPlanItem.origin. Optional/additive: existing
  // persisted actions (created before this field existed) are simply undefined, which the
  // UI treats the same as "user" — never fabricated for pre-existing data.
  source?: "user" | "system-suggested";
}

/** V1.5 §18 — "What happened?" after completing an action. */
export type ActionOutcomeStatus = "RESOLVED" | "IMPROVED" | "PARTIALLY_IMPROVED" | "NO_CHANGE" | "WORSENED" | "UNKNOWN";

export interface Communication {
  id: string;
  workItemId?: string;
  audience: CommAudience;
  who: string;
  why: string;
  whatTheyNeedToKnow: string;
  suggestedMessage: string;
  status: "open" | "handled" | "snoozed";
  // V1.4 §17 additions — deterministic communication-priority ranking. Optional/additive.
  priority?: CommunicationPriority;
  when?: string;
}

export interface ChangeEvent {
  id: string;
  entityType: "WorkItem" | "Risk" | "Requirement" | "Project" | "Dependency";
  entityId: string;
  entityLabel: string;
  field: string;
  before: string;
  after: string;
  detectedAt: string;
  impact: string;
}

export interface WorkItem {
  id: string;
  key: string; // e.g. "JPMC-123"
  title: string;
  projectId: string;
  clientId: string;
  type: WorkItemType;
  status: WorkItemStatus;
  priority: "P1" | "P2" | "P3" | "P4";
  owner?: string;
  // V2.10 §1 — the real Jira accountId behind `owner` (only ever set for sourceType "jira";
  // never fabricated for demo/local-import data). Preferred over `owner` (a display name,
  // editable and non-unique across a multi-org Jira instance) for identity matching.
  ownerId?: string;
  dueDate?: string; // ISO date
  createdDate: string;
  lastUpdated: string; // ISO date
  // K2 — Jira's full `updated` datetime (lastUpdated keeps only the day). Jira items only;
  // undefined for data synced before V2.39 — compare with jira/updated-time.ts.
  updatedAt?: string;
  blocked: boolean;
  blockerReason?: string;
  dependencyIds: string[];
  riskIds: string[];
  // Optional (V1.3 §17): a real Jira issue may not carry a business-impact-equivalent
  // field. Never inferred from priority — undefined means "not provided", and every
  // read site must say so rather than fabricating a mid-range value.
  businessImpact?: 1 | 2 | 3 | 4 | 5;
  uatCompletionPct?: number; // 0-100, relevant for release-type work
  scopeChangeCount: number;
  // V1.3 additions — additive, all optional.
  labels?: string[]; // Jira labels
  fixVersion?: string; // Jira fix version — the only "release" grouping V1.3 uses (§19)
  sourceType?: EvidenceSourceType;
  sourceId?: string; // e.g. Jira issue key
  sourceUrl?: string; // never fabricated — only set when a real base URL is configured
  // V2.5 — the raw Jira status NAME (e.g. "Ready for UAT/Business Test"), distinct from the
  // collapsed `status` enum above. Only ever set for sourceType "jira" (never fabricated for
  // demo/local-import data); this is what jira/work-relevance.ts classifies against, since
  // the 5-value WorkItemStatus enum is too coarse to distinguish "In Progress" from
  // "Ready for UAT" — both map to "In Progress" today.
  jiraStatusName?: string;
  /** P3.1 — false when Jira gave no priority, or one this app does not recognise (mapPriority's "P3" is then only a
   *  placeholder). Score v2 contributes 0 for the Priority factor instead of trusting it. Absent = trusted (demo/import). */
  priorityKnown?: boolean;
  /** P3.1 — the priority name exactly as Jira returned it (e.g. "Highest"), for readable reasoning text. */
  jiraPriorityName?: string;
  // Sync provenance — ISO datetime of the Jira sync that first created this work item in the
  // local store. Stamped exactly once, by store.ts's runJiraSync() merge, at the moment the
  // item is new to the store; carried forward unchanged by every later sync. Undefined for
  // data that predates this field (or never came from a Jira sync) — every read site must
  // treat undefined as "unknown", never as "new".
  firstSeenAt?: string;
  // A3 — ISO datetime of the Jira sync that first observed this (already-known) work item's
  // owner change TO the configured identity (assignment-detection.ts's diff, run per sync in
  // store.ts). Carried forward while the owner stays the same; cleared when it changes away.
  // Undefined = never observed being reassigned to me (including: created already assigned
  // to me — that is a "New ticket", not an assignment).
  assignedToMeAt?: string;
  // B2 — Jira `resolutiondate` / `statuscategorychangedate` (raw ISO datetimes), so a ticket
  // closed on Saturday and first synced on Monday is reported on Saturday. Undefined when
  // Jira didn't send them (never fabricated).
  resolvedAt?: string;
  statusCategoryChangedAt?: string;
  // B5 — EVERY fix version the issue carries (fixVersion above keeps the first, for existing
  // readers). A release counts the item once in each of its versions.
  fixVersions?: string[];
  // B4 — the issue's sprint (active one when several), read from the user-configured sprint
  // custom field. Undefined when no field is configured or the issue has no sprint.
  sprint?: string;
}

/** One successful Jira sync's provenance summary, kept in StoreState.syncLog (bounded). Counts
 *  are the same created/updated numbers runJiraSync() already records on jiraSync — never
 *  recomputed. `newTicketKeys` lists only the tickets that sync CREATED locally. */
export interface SyncLogEntry {
  startedAt: string;
  completedAt: string;
  recordsCreated: number;
  recordsUpdated: number;
  newTicketKeys: string[];
}

export interface DailySnapshot {
  date: string; // ISO date, day the snapshot was taken
  workItems: WorkItem[];
  risks: Risk[];
  requirements: Requirement[];
  dependencies: Dependency[];
  projects: Project[];
  // V1.2 §3 — computed metrics captured at snapshot time. Optional so old snapshots
  // (persisted before this field existed) remain valid; consumers treat a missing
  // metrics block as "no historical metrics available" rather than crashing.
  metrics?: SnapshotMetrics;
}

export interface SnapshotMetrics {
  attentionCount: number; // CRITICAL + HIGH priority items
  criticalCount: number;
  highRiskCount: number;
  blockedCount: number;
  overdueCount: number;
  deliveryConfidence: number;
  openDecisionsCount: number;
  unresolvedDependenciesCount: number;
  majorRiskTitles: string[]; // top HIGH-risk titles at snapshot time — lightweight, not full objects
  unresolvedDependencyTeams: string[]; // for recurring-pattern detection
  meaningfulChangeCount: number;
  /** P3.1 — which scoring model produced the score-based fields (attention/critical counts, deliveryConfidence).
   *  Absent = "v1". Trend code never compares these across models. */
  scoringModel?: "v1" | "v2";
  /** D5 — severity classification rules used for criticalCount/attentionCount. Absent on v1 and on v2 snapshots written before V2.47. */
  severityRules?: "v2.1";
}

export interface PriorityFactor {
  name: string;
  contribution: number;
  max: number;
  detail: string;
  /** P3.3 — set on the learned factor ("LEARNED": derived from the user's own history, shows n). */
  trust?: "LEARNED";
}

export interface PriorityScoreResult {
  itemId: string;
  score: number;
  classification: Severity;
  factors: PriorityFactor[];
  confidence: number;
  reasoning: string;
  /** P3.3 — shadow mode only: what learning WOULD add (scores and order are untouched). */
  learnedShadow?: { delta: number; detail: string };
}

export interface CommandCenterData {
  clients: Client[];
  projects: Project[];
  workItems: WorkItem[];
  requirements: Requirement[];
  risks: Risk[];
  dependencies: Dependency[];
  decisions: Decision[];
  actions: Action[];
  communications: Communication[];
}

export function emptyData(): CommandCenterData {
  return {
    clients: [],
    projects: [],
    workItems: [],
    requirements: [],
    risks: [],
    dependencies: [],
    decisions: [],
    actions: [],
    communications: [],
  };
}

// ===== V1.1 — Evidence & reasoning-trace model (AI Intelligence Hardening) =====
// Additive to the V1 model above. Every AI-generated insight can point back to the
// concrete data it was computed from, so a user can always ask "why am I seeing this?"
// and get the underlying facts, not just a claim.

export type EvidenceSourceType = "demo" | "manual" | "json" | "csv" | "text" | "jira";

export interface Evidence {
  id: string;
  sourceType: EvidenceSourceType;
  sourceId?: string; // id of the WorkItem/Risk/Requirement/etc this evidence was read from
  title?: string;
  content: string; // a single human-readable fact, e.g. "Due date: 2026-09-03"
  timestamp?: string;
  metadata?: Record<string, unknown>;
}

/**
 * The shape every AI-generated explanation must conform to (BUILD REQUEST V1.1 §4, §7).
 * `facts` are deterministic values pulled straight from the data (never invented).
 * `inference` is what the AI concluded from those facts. `recommendation` is the
 * suggested next step. `confidence` must never be presented as certainty.
 * `insufficientEvidence` is set instead of guessing when the underlying data is too thin.
 */
export interface ReasoningTrace {
  facts: string[];
  evidence: Evidence[];
  inference: string;
  recommendation: string;
  confidence: number; // 0-1
  insufficientEvidence?: boolean;
}

// ===== V1.2 — Project Memory & Decision Intelligence =====
// Additive to V1/V1.1. Nothing here replaces the deterministic engines — it's a thin
// historical layer (snapshotHistory) plus a few narrow interpretation types.

export type TrendDirection = "improving" | "stable" | "deteriorating";

export interface MetricDelta {
  label: string;
  before: number;
  after: number;
  delta: number;
  direction: TrendDirection;
}

export interface HealthTrend {
  hasHistory: boolean;
  overall: TrendDirection;
  deltas: MetricDelta[];
  gettingBetter: string[]; // deterministic fact strings, e.g. "Blocked items: 6 → 4 (-2)"
  gettingWorse: string[];
  /** P3.1 — set when the two snapshots were scored by different models: the score-based deltas are left out. */
  modelChanged?: { from: "v1" | "v2" | "v2.1"; to: "v1" | "v2" | "v2.1"; note: string };
}

/** BUILD REQUEST V1.2 §5 — Claude's trend narration. Never invents historical facts;
 *  set insufficientHistory instead of guessing when there's nothing to compare against. */
export interface TrendInterpretation {
  whatChanged: string;
  whyItMatters: string;
  likelyImpact: string;
  recommendedResponse: string;
  confidence: number;
  insufficientHistory?: boolean;
}

/** BUILD REQUEST V1.2 §8 — deterministic preconditions for a possible decision conflict. */
export interface DecisionConflictCandidate {
  decision: Decision;
  reasons: string[]; // objective facts only, e.g. "2 blockers on related items"
  evidence: Evidence[];
}

/** Claude's narration of a conflict candidate — calibrated language only ("potential
 *  conflict" / "may need review"), never a flat assertion that a decision is invalid. */
export interface DecisionConflictAssessment {
  assessment: string;
  confidence: number;
  insufficientEvidence?: boolean;
}

/** BUILD REQUEST V1.2 §11 — a fully deterministic recurring-pattern finding. */
export interface RecurringPattern {
  id: string;
  kind: "risk" | "dependency-team" | "overdue-trend" | "scope-change";
  title: string;
  occurrences: number;
  evidence: Evidence[];
  confidence: number;
}

/** BUILD REQUEST V1.2 §10 — deterministic facts fed to analyzeActionOutcomes(). */
export interface FollowUpContext {
  yesterdayRecommendation: string;
  actionTaken: string;
  outcome: string;
  currentStateFacts: string[];
}

// ===== V1.3 — Live Project Intelligence (Jira as a data source) =====
// Jira is a SOURCE, normalized into the model above — nothing here duplicates WorkItem/
// Project. This section only adds the app-level concepts needed to manage that source:
// which one is active, sync bookkeeping, filters, release rollups, and the AI context
// builder's output shape.

export type DataSourceType = "demo" | "local-import" | "jira";

export type JiraErrorKind =
  | "not-configured"
  | "invalid-url"
  | "auth-failure"
  | "permission-failure"
  | "rate-limited"
  | "network-error"
  | "malformed-response"
  // V2.10 §4 — distinct from "auth-failure": this route was never reached by Jira at all.
  // It's this app's own CRON_SECRET gate rejecting the request (see sync/route.ts), most
  // commonly the in-app "Sync Now" button when CRON_SECRET is configured on the deployment
  // — the browser can't safely hold that secret, so it never sends the header. Kept separate
  // so the UI never blames Jira credentials for something Jira never saw.
  | "cron-unauthorized"
  // V2.54.1 — the member's Jira connection is stored in KV and KV is over quota / unreachable.
  | "kv-unavailable"
  | "unknown";

/** V1.3 §35 — lightweight sync observability, not a heavy platform.
 *  V1.7 §8, §29 additions — durationMs/scopeChangesDetected/warnings are all optional so
 *  pre-V1.7 persisted state loads unchanged; `warnings` is populated only for real,
 *  specific conditions (e.g. result-set truncation), never a generic catch-all.
 *  V1.8 §17 additions — pages/changelogRequests/previousDataPreserved, same optionality
 *  guarantee for pre-V1.8 state. Raw Jira responses are never persisted here or anywhere.
 *  V2.3 §9, §20 additions — scopeMode/focusedProjectCount/focusedProjects record what
 *  Focus Project Scope (see JiraProjectScope below) this sync actually ran under, so the
 *  report is never mistaken for "everything was synced" when only a focused subset was. */
export interface JiraSyncState {
  lastSyncStartedAt?: string;
  lastSyncCompletedAt?: string;
  // V2.18 §5 — "partial" is a confirmed-real, distinct state (not just a warnings[] string):
  // the sync reached JIRA_MAX_ISSUES before it reached the real end of matching issues.
  // Every existing `=== "success"` / `=== "failed"` check keeps compiling and behaving
  // identically — this is a purely additive third state.
  lastSyncStatus: "never" | "success" | "partial" | "failed";
  lastSyncError?: string;
  lastSyncErrorKind?: JiraErrorKind;
  /** C2 (R5) — false while the first (bootstrap-windowed) sync is unfinished because it hit the issue cap; undefined = true (existing installs). */
  initialSyncComplete?: boolean;
  recordsFetched?: number;
  recordsCreated?: number;
  recordsUpdated?: number;
  recordsUnchanged?: number;
  durationMs?: number;
  scopeChangesDetected?: number;
  projectsDiscovered?: number;
  warnings?: string[];
  pages?: number;
  changelogRequests?: number;
  /** true only on a FAILED sync — confirms existing local data was left untouched (§16). */
  previousDataPreserved?: boolean;
  scopeMode?: JiraProjectScopeMode;
  focusedProjectCount?: number;
  focusedProjects?: string[];
}

// ===== V2.3 — Focus Project Scope =====
// A user-controlled allowlist of Jira projects that Daily Command Center should ingest and
// analyze. Additive/backward-compatible: `mode` defaults to "ALL" whenever no scope has been
// configured, which reproduces exactly the pre-V2.3 behavior (every discoverable Jira
// project is synced) — nothing about existing sync/normalize/intelligence code changes for a
// user who never opens the new "Jira Project Scope" setting. FOCUSED with an empty
// `projectKeys` is a distinct, deliberately restrictive state (never silently reinterpreted
// as ALL) — see jira/project-scope.ts.
export type JiraProjectScopeMode = "ALL" | "FOCUSED";

/** Stored identifier is the Jira project KEY (e.g. "JPMC") — already the stable identifier
 *  this codebase uses throughout (Project.sourceId, WorkItem.projectId, the JIRA_PROJECT_KEYS
 *  env var, buildIssuesJql's `project in (...)` clause), so no second identity scheme is
 *  introduced for the same concept. */
export interface JiraProjectScope {
  mode: JiraProjectScopeMode;
  projectKeys: string[];
  updatedAt?: string;
}

/** One row from live Jira project discovery (GET /api/command-center/jira/projects) — never
 *  persisted wholesale; only the selected `projectKeys` above are saved. */
export interface JiraProjectSummary {
  id?: string;
  key: string;
  name: string;
}

// ===== V2.5 — Work Relevance & Jira Status Policy =====
// A Jira workflow status is delivery/process state, not automatically "work the user needs
// to do". This is a deterministic semantic layer over the existing Jira ingestion — no new
// task system, no new scoring engine, no AI classification.
//
// V2.11 §1 — GLOBAL policy (explicit product decision, overriding the V2.6/V2.7 per-project
// design): one status→relevance map, shared identically across every Jira project/site. The
// map is keyed directly by the raw Jira status NAME exactly as observed (e.g. "Ready for
// UAT/Business Test") — never normalized/fuzzy-matched. A status absent from the map is
// UNKNOWN, not guessed. See jira/work-relevance.ts for enforcement/parsing/migration.
export type WorkRelevance = "ACTIONABLE" | "WAITING" | "OBSERVE" | "COMPLETED" | "EXCLUDED" | "UNKNOWN";

/** Every classification the user can explicitly choose in Data & Settings, plus the
 *  system-computed UNKNOWN state for anything not yet classified — UNKNOWN is never a
 *  selectable option (it simply means "no explicit choice has been made"). */
export const WORK_RELEVANCE_VALUES: WorkRelevance[] = ["ACTIONABLE", "WAITING", "OBSERVE", "COMPLETED", "EXCLUDED", "UNKNOWN"];

/** V2.11 §1 — the global policy map itself: raw Jira status name -> classification. */
export type JiraWorkRelevancePolicyMap = Record<string, WorkRelevance>;

/** V2.11 §1 — one-time migration notice for an install upgrading from the pre-V2.11
 *  per-project policy shape. Shown once in Data & Settings, then dismissed (see
 *  store.ts's dismissWorkRelevancePolicyMigrationNotice). `collapsedStatuses` are the
 *  statuses where different projects had genuinely disagreeing classifications and one had
 *  to be deterministically chosen — see jira/work-relevance.ts's parseWorkRelevancePolicyMap
 *  for the exact tiebreak rule. */
export interface WorkRelevancePolicyMigrationNotice {
  fromProjectCount: number;
  collapsedStatuses: string[];
  migratedAt: string;
}

/** V1.3 §9 — the compact global context filter. All fields undefined = "All". */
export interface GlobalFilters {
  clientId?: string;
  projectId?: string;
  fixVersion?: string;
  timeRangeDays?: 1 | 7 | 14 | 30;
}

export type Freshness = "fresh" | "aging" | "stale" | "unknown";

/** V1.3 §20 — deterministic release readiness. Thresholds live in release-health.ts,
 *  documented there; Claude may explain this but never override it (§20). */
export type ReleaseReadiness = "READY" | "AT_RISK" | "NOT_READY";

export interface ReleaseHealth {
  fixVersion: string;
  totalItems: number;
  completedItems: number;
  completionPct: number;
  blockedCount: number;
  overdueCount: number;
  unresolvedDependenciesCount: number;
  highPriorityIncompleteCount: number;
  avgUatCompletionPct?: number;
  deliveryConfidence: number;
  readiness: ReleaseReadiness;
  topRiskTitle?: string;
  // B5 — additive detail. Release truth counts only Jira Done / Work-Relevance COMPLETED as
  // done, and leaves EXCLUDED items out of the denominator (excludedItems says how many).
  excludedItems?: number;
  remainingByStatus?: { status: string; items: ReleaseItemRef[] }[];
  blockers?: ReleaseItemRef[];
  overdue?: ReleaseItemRef[];
}

export interface ReleaseItemRef {
  key: string;
  title: string;
  url?: string;
  status: string;
  assignee?: string;
  dueDate?: string;
  blockerReason?: string;
}

// C1 — the V1.3 §23 `AIContext` shape (and its builder, ai-context.ts) was removed: no AI call
// ever used it. Every AI task builds its own task-scoped prompt from deterministic facts (see
// ai/prompts/*), over the same scope-filtered data every page uses — one global context blob
// would have meant more tokens per call, not fewer.

/** V1.3 §26 — one query, one grounded answer. Not a chat transcript. */
export interface QueryAnswer {
  answer: string;
  evidence: Evidence[];
  recommendedAction: string;
  confidence: number;
  insufficientEvidence?: boolean;
}

// ===== V1.4 — Proactive Delivery Intelligence =====
// Additive to V1/V1.1/V1.2/V1.3. Every concept below is computed by a deterministic
// engine (see delivery-drift.ts, risk-escalation.ts, dependency-radar.ts, decision-radar.ts,
// action-effectiveness.ts, stakeholder-radar.ts, release-drift.ts, client-attention-map.ts,
// attention-queue.ts, first-30-minutes.ts, memory-events.ts). Claude only narrates these
// facts (see ai/prompts/proactive-assessment.ts, ai/prompts/project-story.ts) — it never
// computes a level, score, or classification itself.

export type DriftLevel = "STABLE" | "WATCH" | "DRIFTING" | "SEVERE";
export type TrajectoryLevel = "ON_TRACK" | "WATCH" | "DRIFTING" | "CRITICAL" | "INSUFFICIENT_HISTORY";
export type TrendQuality = "insufficient" | "early-signal" | "moderate" | "strong";

export interface DriftFactor {
  name: string;
  contribution: number; // signed — positive worsens drift, negative improves it
  detail: string;
}

/** V1.4 §4 — deterministic delivery-drift score. Weighting documented in delivery-drift.ts. */
export interface DeliveryDrift {
  level: DriftLevel;
  score: number; // 0-100, higher = more drift
  factors: DriftFactor[];
  evidence: string[];
  trend: TrendDirection;
  confidence: number;
  trendQuality: TrendQuality;
  snapshotsUsed: number;
}

/** V1.4 §6-7 — multi-point trajectory classification over available snapshotHistory. */
export interface DeliveryTrajectory {
  level: TrajectoryLevel;
  trendQuality: TrendQuality;
  snapshotsUsed: number;
}

/** V1.4 §8-9 — risk escalation + aging, reconstructed from snapshotHistory. */
export interface RiskEscalation {
  riskId: string;
  riskTitle: string;
  currentSeverity: RiskLevel;
  previousSeverity?: RiskLevel;
  daysOpen: number;
  evidenceCount: number;
  trend: "worsening" | "stable" | "improving";
  escalationReason?: string;
  reopened: boolean;
}

export type DependencyHeat = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/** V1.4 §10-11 — Dependency Radar + Dependency Heat. */
export interface DependencyRadarItem {
  dependencyId: string;
  description: string;
  dependsOnTeam: string;
  ownerId?: string;
  ageDays: number;
  blockedItemCount: number;
  blockedHighPriorityCount: number;
  releaseProximity?: { fixVersion: string; daysToRelease: number };
  linkedRiskLevel?: RiskLevel;
  heat: DependencyHeat;
  recommended: string;
  evidence: string[];
}

/** V1.4 §12-13 — Decision Radar. Wraps DecisionConflictCandidate with staleness.
 *  V1.5 §6-7 adds reviewUrgency/whyReview/confidence — richer signal, same never-touches-
 *  status guarantee. */
export interface DecisionRadarItem {
  decisionId: string;
  decision: Decision;
  reasons: string[];
  stalenessDays: number;
  newEvidenceCount: number;
  needsAttention: boolean;
  evidence: Evidence[];
  // V1.5 additions — items in this array always need at least REVIEW (NO_REVIEW_NEEDED
  // decisions are simply absent, same filtering convention as V1.4's needsAttention).
  reviewUrgency: "REVIEW" | "URGENT_REVIEW";
  whyReview: string[];
  confidence: number;
}

export type ActionEffectivenessClass = "EFFECTIVE" | "PARTIALLY_EFFECTIVE" | "INEFFECTIVE" | "UNKNOWN";

/** V1.4 §14-15 — Action Effectiveness / Action Loop Health. */
export interface ActionEffectivenessResult {
  actionId: string;
  actionTitle: string;
  classification: ActionEffectivenessClass;
  evidence: string[];
}

export type StakeholderRole = "OWNER" | "DECISION_MAKER" | "DEPENDENCY_OWNER" | "ACTION_OWNER";

/** V1.4 §16 — lightweight stakeholder intelligence, not a CRM. No inferred hierarchy. */
export interface StakeholderAttentionItem {
  ownerKey: string; // owner name, or "unassigned"
  ownerLabel: string;
  role: StakeholderRole;
  reason: string;
  relatedIds: string[];
}

export type CommunicationPriority = "URGENT" | "IMPORTANT" | "INFORM" | "NO_ACTION";

/** V1.4 §17 — deterministic WHO/WHY/WHAT/WHEN communication ranking. */
export interface CommunicationPriorityResult {
  communicationId: string;
  priority: CommunicationPriority;
  who: string;
  why: string;
  what: string;
  when: string;
}

// V2.10 §2 — MENTION and ASSIGNMENT are appended, never inserted: the original six
// categories keep their exact identity and CATEGORY_ORDER position in attention-queue.ts.
// V2.25 Task 3 — STALE appended the same way: a work item assigned to the configured identity
// with no observable activity for N business days (personal-staleness.ts) — a distinct signal
// from every existing category (not a risk, not a dependency, not an ineffective action), so a
// dedicated category rather than folding into ACTION keeps its filter/label honest.
export type AttentionCategory = "RISK" | "DRIFT" | "DEPENDENCY" | "DECISION" | "ACTION" | "COMMUNICATION" | "MENTION" | "ASSIGNMENT" | "STALE";
export type AttentionSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
// V2.14 §1 — "Is this mine to act on?" A second, orthogonal classification from
// AttentionCategory/FocusCategory (see personal-relation.ts's top comment): those answer
// "what kind of signal, how urgent for the engine's own ranking"; this answers a
// display/filter question the user reads directly, "what is this ticket's relationship to
// me". UNKNOWN means no identity is configured at all — never guessed.
export type PersonalRelation = "ASSIGNED" | "MENTIONED" | "ASSIGNED_AND_MENTIONED" | "FOLLOWING" | "UNKNOWN";
/** V1.4 §39, extended V1.5 §22 — attention lifecycle is deliberately separate from Jira
 *  issue status; it represents "does the user still need to pay attention?", not the
 *  underlying record's own status field. RE_ESCALATED (V1.5) fires only when a real new
 *  signal (severity increase) appears on an already-acknowledged/snoozed item — never
 *  simply because time passed (§23). */
export type AttentionLifecycle = "NEW" | "ACTIVE" | "ACKNOWLEDGED" | "SNOOZED" | "RESOLVED" | "REOPENED" | "RE_ESCALATED";

/** V1.5 §25 — points an attention item back at the real underlying record so a UI action
 *  (e.g. "What Should I Do?") can look the entity up again. `id` is the entity's own
 *  stable identifier (risk title, dependency id, decision id, action id, or fix version —
 *  never the volatile attention-item id itself). */
export interface AttentionSourceRef {
  // V2.10 §2 — "workItem" is appended for MENTION/ASSIGNMENT items, which point at the real
  // Jira WorkItem the comment/reassignment happened on, rather than at a Risk/Decision/etc.
  type: "risk" | "dependency" | "decision" | "action" | "release" | "communication" | "workItem";
  id: string;
}

/** V1.4 §22-26 — one consolidated, deduplicated attention item. `id` is deterministic
 *  (`${category}:${entityId}`) so the same underlying problem never appears twice. */
export interface AttentionItem {
  id: string;
  category: AttentionCategory;
  severity: AttentionSeverity;
  what: string;
  why: string; // "WHY NOW?" — §25
  impact: string;
  nowWhat: string;
  evidence: string[];
  lifecycle: AttentionLifecycle;
  firstSeenDate: string;
  lastSeenDate: string;
  snoozedUntil?: string;
  // V1.5 additions — both optional/additive.
  sourceRef?: AttentionSourceRef;
  relatedDecisionId?: string; // §25 — "this is fundamentally a decision, not just a risk"
  // V2.10 §2 — set ONLY by attention-queue.ts for MENTION/ASSIGNMENT items, always to `true`
  // (a mention/new-assignment IS an explicit personal signal by construction — see
  // jira/mentions.ts and assignment-detection.ts, which only ever operate on the configured
  // identity's own accountId). Left undefined for all six pre-existing categories, whose
  // ownership is still resolved the original way, entirely in personal-focus.ts.
  ownershipExplicit?: boolean;
  // V2.13 §4 (bug fix) — resolved post-construction (see proactive.ts, reusing
  // personal-focus.ts's resolveAttentionEntity so this is never a second implementation) from
  // the item's sourceRef -> the real underlying WorkItem, when there is exactly one relevant.
  // Never fabricated: undefined whenever no single work item is resolvable, or the item has
  // no sourceUrl (Demo/Local Import) — same "never invent a link" discipline as TicketLink.
  ticketKey?: string;
  ticketUrl?: string;
  // V2.14 §1 — resolved the same way as ticketKey/ticketUrl above (proactive.ts, from the
  // same single-related-WorkItem resolution): undefined whenever no single work item is
  // resolvable, same "never fabricate a fact about a ticket that isn't clearly THE ticket"
  // discipline as ticketKey.
  relation?: PersonalRelation;
  // V2.26 — set only on an ASSIGNMENT item whose ticket the user had already Daily-Command-
  // completed (assignment-detection.ts), so the queue shows "↺ Reactivated" instead of
  // presenting it as a brand-new assignment.
  reactivation?: TaskReactivation;
}

/** Persisted per attention item, keyed by AttentionItem.id — see store.ts StoreState.attentionState. */
export interface AttentionItemState {
  lifecycle: AttentionLifecycle;
  firstSeenDate: string;
  lastSeenDate: string;
  snoozedUntil?: string;
  acknowledgedAt?: string;
  // V1.5 §22-24 additions — both optional/additive. `lastSeverity` is the re-escalation
  // baseline: comparison only happens when a prior value is known, so pre-V1.5 persisted
  // state (no lastSeverity recorded) never re-escalates until it's observed once.
  lastSeverity?: AttentionSeverity;
  snoozedAt?: string;
  snoozeReason?: string;
  // Bugfix — distinguishes a user-initiated Resolve (evidence may still be ongoing; treat
  // like ACKNOWLEDGED and persist until a real severity increase) from the auto-resolve
  // pass, which only fires once the underlying evidence has genuinely disappeared (any later
  // reappearance is then a real REOPENED). See attention-queue.ts's RESOLVED branch.
  resolvedManually?: boolean;
}

/** V1.4 §34 — Release Drift, extends Release Health with a snapshot-over-snapshot delta. */
export interface ReleaseDrift {
  fixVersion: string;
  level: DriftLevel;
  completionDelta: number;
  blockedDelta: number;
  confidenceDelta: number;
  scopeDelta: number;
  drivers: string[];
  // B5 — which tickets joined / left the release since the previous snapshot.
  scopeAdded?: string[];
  scopeRemoved?: string[];
}

/** V1.4 §35 — Client Attention Map. A prioritization view, not portfolio management. */
export interface ClientAttentionRow {
  clientId: string;
  clientName: string;
  deliveryConfidence: number;
  trend: TrendDirection;
  topRiskTitle?: string;
  openDecisionsCount: number;
  criticalDependenciesCount: number;
}

/** V2.4 §17 — Executive Mode "Portfolio View": one row per in-scope Jira project, using the
 *  exact same deliveryConfidence formula as ClientAttentionRow above (scoreAllWorkItems +
 *  computeDeliveryConfidence), just grouped by Project instead of Client. Deliberately NOT a
 *  blended "Portfolio Health" score — each project's own number stands alone (§17). */
export interface ProjectAttentionRow {
  projectId: string;
  projectName: string;
  jiraKey: string;
  deliveryConfidence: number;
  status: "healthy" | "manageable" | "at risk" | "critical";
}

/** V1.4 §41-42 — a meaningful, human-readable Project Memory event. Not every recomputed
 *  UI value — only transitions worth remembering. */
export interface MemoryEvent {
  id: string;
  date: string;
  kind:
    | "drift-transition"
    | "risk-escalation"
    | "dependency-escalation"
    | "decision-review"
    | "action-outcome"
    | "reopened"
    | "release-drift"
    // V1.5 §44 — decision/action-loop events, emitted at the point of action (store.ts),
    // not reconstructed from snapshots (decisions/actions were never snapshotted).
    | "DECISION_MADE"
    | "ACTION_STARTED"
    | "ACTION_COMPLETED"
    | "ACTION_OUTCOME"
    | "DECISION_OUTCOME"
    | "LOOP_STALLED"
    | "LOOP_COMPLETED"
    | "RE_ESCALATED"
    // P3.3 — the user pressed "Reset learning" (Data & Settings).
    | "LEARNING_RESET"
    // V1.6 §22 — Personal Delivery Memory. Only meaningful transitions, never every click.
    | "FOCUS_STARTED"
    | "FOCUS_COMPLETED"
    | "FOCUS_BLOCKED"
    | "FOCUS_SKIPPED"
    | "DAILY_PLAN_CREATED"
    | "DAILY_PLAN_UPDATED"
    | "DAILY_FOCUS_REVIEWED"
    // V2.25 Task 2 — a work item detected as newly completed IN JIRA during a sync (native
    // status or Work Relevance Policy COMPLETED/EXCLUDED), independent of any in-app action.
    // See jira-completion-detection.ts and daily-report.ts's "Completed in Jira" vs "Completed
    // via Daily Command" label split.
    | "JIRA_STATUS_COMPLETED"
    // B2 — a ticket that moved into a Work-Relevance EXCLUDED status: "removed from scope",
    // never reported as completed.
    | "JIRA_REMOVED_FROM_SCOPE"
    // B1 — ticket-level Daily Command actions (store.ts's complete/skip/block setters), so the
    // most-used buttons reach Daily/Weekly reports.
    | "TICKET_COMPLETED"
    | "TICKET_REOPENED"
    | "TICKET_SKIPPED"
    | "TICKET_BLOCKED"
    | "TICKET_UNBLOCKED"
    | "TICKET_REACTIVATED"
    // Canonical ticket work state (ticket-work-state.ts) — the two statuses the Daily Command
    // maps never had.
    | "TICKET_STARTED"
    | "TICKET_DEFERRED"
    // P3.6 — Next Best Action feedback ("Useful" / "Not now"): ticketKey + the card kind (evidence[0]) + reason (impact).
    | "NBA_ACCEPTED"
    | "NBA_DISMISSED";
  title: string;
  impact: string;
  evidence: string[];
  // V2.4 §14 — the internal Project.id this event can be safely traced to via an explicit,
  // already-present foreign key (Risk.projectId, Dependency.workItemId -> WorkItem.projectId,
  // Decision.projectId, Action.relatedWorkItemId -> WorkItem.projectId). Never inferred from
  // title/text — left undefined (rendered as Global/Unscoped) when no such FK exists, e.g.
  // portfolio-wide drift or personal-plan events. See jira/project-scope.ts.
  projectId?: string;
  // V2.17 Task 2 — captured at the point each event is recorded (store.ts), never resolved
  // later from live WorkItem/Project/Client state: a Daily/Weekly Report about a past day must
  // reflect what was true THEN (ticket title, project/client name as they stood that day), not
  // whatever the ticket looks like whenever the report happens to be read. Left undefined
  // exactly when the underlying fact doesn't exist for that event (e.g. no related work item),
  // never guessed.
  ticketKey?: string;
  projectName?: string;
  clientName?: string;
  outcomeNote?: string;
  // B1/B2 — more point-in-time ticket context, same capture-at-write discipline as above.
  ticketTitle?: string;
  ticketUrl?: string;
  /** Skip/Block reason, as recorded. */
  reason?: string;
  /** The ticket's Jira assignee when the event was recorded — splits "My work" / "Team work". */
  assigneeId?: string;
  assigneeName?: string;
  /** B2 — Jira-detected events: `date` is the resolution day when Jira sent one ("resolution"),
   *  otherwise the sync day it was noticed ("detection" — reports say "detected <date>"). */
  datedBy?: "resolution" | "detection";
  detectedOn?: string;
  /** B4 — the ticket's sprint when the event was recorded (configured sprint field only). */
  sprint?: string;
}

/** V2.17 Task 2 — an immutable, point-in-time Daily Report: exactly the subset of that day's
 *  `memoryEvents` captured at generation time, never re-derived from current/live state
 *  afterward. `events` is a plain copy (not a reference into the live, still-growing
 *  memoryEvents array) so a later mutation of memoryEvents elsewhere can never retroactively
 *  change a report about a day that has already passed — same point-in-time discipline as
 *  `snapshotHistory` entries. Display/markdown-export logic (daily-report.ts) groups/formats
 *  these events at render time; that's a pure, read-only pass over already-frozen data. */
export interface DailyReportSnapshot {
  date: string;
  generatedAt: string;
  events: MemoryEvent[];
  // B3 — the standup state AS OF generation (in progress, blocked, skipped, new, mentions…),
  // frozen with the report like `events`, so a past day reads what was true then. Absent on
  // reports generated before B3 and on past days regenerated later (reports/build fall back
  // to the events alone).
  standup?: import("./reports").StandupState;
  // E4 — the server-side (cron) snapshot for this day, when one was written: Jira-derived
  // sections only. Recorded next to — never instead of — the client's own events/standup.
  server?: import("./server-report-merge").ServerDailyStandup;
}

/** V1.4 §32-33 — a single labeled Jira changelog field change. Never used to infer actual
 *  business scope — always surfaced as "Scope-related Jira change detected." */
export interface ScopeSignal {
  workItemId: string;
  field: string;
  before: string;
  after: string;
  detectedAt: string;
}

/** V1.4 §27 — the general shape for every proactive AI narration (drift, risk aging,
 *  dependency radar). ASSESSMENT / IMPACT / RECOMMENDATION / CONFIDENCE, never a bare fact. */
export interface ProactiveAssessment {
  assessment: string;
  impact: string;
  recommendation: string;
  confidence: number;
  insufficientEvidence?: boolean;
}

/** V1.4 §43 — the AI-narrated Project Story. Every sentence must trace to evidence;
 *  insufficientHistory is set rather than inventing a narrative arc. */
export interface ProjectStoryResult {
  narrative: string;
  confidence: number;
  insufficientHistory?: boolean;
}

// ===== V1.5 — Decision & Action Intelligence =====
// Additive to V1-V1.4. The central closed loop: OBSERVE -> DETECT -> UNDERSTAND -> DECIDE
// -> ACT -> MEASURE -> LEARN. Every engine here is deterministic (delivery-loops.ts,
// decision-effectiveness.ts, outcome-scorecard.ts); Claude only explains options and
// interprets outcomes (ai/prompts/decision-options.ts, ai/prompts/outcome-interpretation.ts)
// — it never selects an option, never marks a decision effective, never executes anything.

export type LoopHealth = "HEALTHY" | "AT_RISK" | "STALLED" | "COMPLETED" | "UNKNOWN";

/** V1.5 §26-29 — one visible Decision -> Action -> Outcome management loop. */
export interface DeliveryLoop {
  id: string;
  issue: string;
  decision?: { id?: string; title: string; status: DecisionStatus | "Under review" };
  action?: { id: string; title: string; status: ActionStatus };
  outcomeStatus?: DecisionEffectivenessClass | ActionEffectivenessClass;
  health: LoopHealth;
  why: string;
  nowWhat: string;
}

/** V1.5 §14-16 — deterministic decision-effectiveness classification. Every sentence in
 *  `observedChanges` uses causality-safe wording ("X changed after the decision was
 *  implemented"), never a causal claim ("the decision caused X") — §16. */
export interface DecisionEffectivenessResult {
  decisionId: string;
  classification: DecisionEffectivenessClass;
  observedChanges: string[];
  evidence: string[];
}

/** V1.5 §32-34 — pure arithmetic, no AI (§32). `didTodayHelp` and `controlEffectiveness`
 *  are observations, never causal claims (§33). Never used to rank people (§34). */
export interface OutcomeScorecard {
  risksDelta: number;
  blockersDelta: number;
  confidenceDelta: number;
  dependenciesDelta: number;
  actionsCompleted: number;
  actionsEffective: number;
  actionsIneffective: number;
  didTodayHelp: "YES" | "MIXED" | "NO" | "UNKNOWN";
  controlEffectiveness: string;
}

/** V1.5 §40 — AI Decision Schema: Claude proposes options, the human selects one. */
export interface DecisionOptionsResult {
  summary: string;
  options: DecisionOption[];
  recommendedOptionId?: string;
  tradeoffs: string;
  confidence: number;
  insufficientEvidence?: boolean;
}

/** V1.5 §41 — AI Outcome Schema. Explicitly prohibited from causal claims (§16, §42). */
export interface OutcomeInterpretation {
  summary: string;
  observedChanges: string[];
  limitations: string;
  assessment: string;
  recommendation: string;
  confidence: number;
}

// ===== V1.6 — Personal Delivery Copilot =====
// Additive to V1-V1.5. Turns project intelligence into a focused personal agenda without
// creating a second task/project-management system — every PersonalFocusCandidate/
// PersonalPlanItem below is a reference (sourceType + sourceId) back to an existing
// AttentionItem/DeliveryLoop/Decision/Action, never a copy. The ranking/categorization
// engine (personal-focus.ts) is fully deterministic (§59 — no per-item AI calls); the one
// AI capability (generateDailyGuidance) is on-demand and narrates already-computed facts.

export type FocusCategory = "DO_NOW" | "DO_TODAY" | "WATCH" | "DEFER" | "BLOCKED" | "DONE";

/** §6 — every ranking dimension is documented and can be explicitly unavailable (never a
 *  silently-assumed default). Weights are constants in personal-focus.ts, summing to 100. */
export interface PersonalFocusFactor {
  name: string;
  contribution: number;
  max: number;
  available: boolean;
  detail: string;
}

export type PersonalFocusSourceType = "attention" | "loop";

/** §5, §8, §27 — one ranked, evidence-backed candidate for personal focus. Never a copy of
 *  the underlying record — `sourceType`/`sourceId` always point back to the real
 *  AttentionItem or DeliveryLoop it was derived from. */
export interface PersonalFocusCandidate {
  id: string; // deterministic: `focus:${sourceType}:${sourceId}`
  sourceType: PersonalFocusSourceType;
  sourceId: string;
  title: string;
  projectId?: string;
  projectName?: string;
  why: string; // WHY NOW
  nowWhat: string; // YOUR NEXT MOVE
  evidence: string[];
  category: FocusCategory;
  score: number;
  factors: PersonalFocusFactor[];
  estimatedMinutes: number; // §10 — always a documented heuristic, never a measured fact
  ownershipExplicit: boolean;
  ownerLabel?: string;
  // V1.7 §15 — set when the candidate's underlying record(s) carry more than one distinct
  // explicit owner (e.g. a decision touching several work items with different owners).
  // An ambiguous item can never be ownershipExplicit, regardless of whether one of the
  // disagreeing owners happens to match the configured identity (§13 — no guessing).
  ownerAmbiguous?: boolean;
  whyOnMyList: string; // §27
  severity: AttentionSeverity;
  // V1.7 §20 — resolved only from an explicit field (WorkItem.dueDate / Decision.reviewDate);
  // never invented when absent (§20 "Do NOT invent due dates").
  dueDate?: string;
  // Reuse hooks (§19) — set when the candidate resolves to a real Action/Decision, so
  // Focus Session's [COMPLETE] can call the existing V1.5 flow instead of a new one.
  actionId?: string;
  decisionId?: string;
  attentionItemId?: string;
  // V2.13 §4 (bug fix) — same resolution as AttentionItem.ticketKey/ticketUrl above, from the
  // primary related WorkItem (when there's exactly one) already resolved in personal-focus.ts.
  ticketKey?: string;
  ticketUrl?: string;
  // V2.14 §1 — always computed (never omitted, unlike AttentionItem.relation above): every
  // candidate resolves to at least a relation-less stub when no work item is related, and
  // classifyPersonalRelation itself always returns a real value (down to UNKNOWN/FOLLOWING).
  relation: PersonalRelation;
  /** Every signal behind this row once candidates are deduped by ticketKey (personal-focus.ts):
   *  one entry per merged candidate, highest-priority first. Absent on a ticketless candidate. */
  signals?: FocusSignal[];
  /** Ids of the candidates folded into this row by the per-ticket dedupe. */
  mergedCandidateIds?: string[];
}

/** One reason a ticket is in Your Delivery Focus — rendered as a chip (Mention, Stale, Risk…). */
export interface FocusSignal {
  /** Attention category (MENTION, STALE, RISK…) or "LOOP". */
  kind: string;
  label: string;
  candidateId: string;
  attentionItemId?: string;
  score: number;
  /** How many signals of this kind are on the ticket (e.g. two risks) — one chip, "Risk ×2". */
  count?: number;
}

/** §29 — a workload observation, never an emotional/psychological inference. */
export interface FocusOverload {
  doNowCount: number;
  totalMinutes: number;
  reason: string;
  nowWhat: string;
}

/** §32 — descriptive only, never a productivity judgment. */
export interface ContextSwitchWarning {
  itemCount: number;
  projectCount: number;
  recommendation: string;
}

/** §31 — "Attention by project", descriptive only, never labeled "performance". */
export interface ProjectFocusShare {
  projectId: string;
  projectName: string;
  itemCount: number;
  pct: number;
}

export interface PersonalFocusResult {
  candidates: PersonalFocusCandidate[]; // one row per ticket (deduped, signals as chips), sorted by score desc
  /** Every candidate before the per-ticket dedupe — one per signal. For diagnostics and tests;
   *  lists render `candidates`. Optional so hand-built results stay valid. */
  allCandidates?: PersonalFocusCandidate[];
  top3: PersonalFocusCandidate[];
  thirtyMinutePlan: PersonalFocusCandidate[];
  thirtyMinutePlanTotalMinutes: number;
  byCategory: Record<FocusCategory, PersonalFocusCandidate[]>;
  overload: FocusOverload | null;
  contextSwitch: ContextSwitchWarning | null;
  projectBalance: ProjectFocusShare[];
  // V1.7 §20 — null only means "no explicit-due-date items form a real conflict"; a
  // present-but-insufficientEvidence result distinguishes that from "not enough due-date
  // data to tell" (see deadline-conflict.ts).
  deadlineConflict: DeadlineConflict | null;
}

/** §18 — Focus Session's own ephemeral execution state. READY/CANCELLED are never
 *  persisted; the other four map 1:1 onto PersonalPlanItem.status transitions. */
export type FocusSessionState = "READY" | "IN_PROGRESS" | "BLOCKED" | "COMPLETED" | "SKIPPED" | "DEFERRED" | "CANCELLED";

/** §13 — deliberately minimal: a reference plus planning metadata, never a copy of the
 *  source object. Existing project state (via sourceType+sourceId) remains the source of
 *  truth for everything else (title, evidence, severity, etc — re-derived at read time). */
export type PersonalPlanItemStatus = "planned" | "in-progress" | "completed" | "blocked" | "skipped" | "deferred";

/** V1.7 §18 — planning metadata only, never a task status. Purely descriptive of how the
 *  item entered the plan. */
export type PlanItemOrigin = "system-suggested" | "user-added" | "carried-forward";

/** V1.7 §22 — a minimal snapshot of the live candidate at the moment it was planned, kept
 *  only so reconciliation can detect a *meaningful* change (became urgent, became blocked,
 *  changed project, ownership changed) without re-deriving a guess. Still just metadata —
 *  never a copy of the underlying source object (§12). */
export interface PersonalPlanItemSnapshot {
  category: FocusCategory;
  projectId?: string;
  ownershipExplicit: boolean;
}

export interface PersonalPlanItem {
  id: string;
  sourceType: PersonalFocusSourceType;
  sourceId: string;
  priority: number; // rank at time of planning, for "Why this order?" (§35)
  position: number; // user-controlled order within plannedDate (§34 — human control wins)
  plannedDate: string; // ISO date
  status: PersonalPlanItemStatus;
  estimatedMinutes: number;
  addedAt: string; // ISO datetime
  completedAt?: string;
  note?: string;
  // V1.7 additions — all optional so pre-V1.7 persisted plan items remain valid (§41).
  origin?: PlanItemOrigin;
  pinned?: boolean; // §17 — a pinned item is never silently displaced or removed
  snapshot?: PersonalPlanItemSnapshot;
  // V2.0 §7 — captured when a Focus Session item is marked Blocked. Both optional/additive;
  // a blocked item with neither set (pre-V2.0 data, or a user who skipped the capture step)
  // remains valid — the UI just shows no reason rather than inventing one.
  blockedReason?: string;
  blockedNote?: string;
  /** The Jira ticket this plan item is about, when it resolves to exactly one. Set when created
   *  from a candidate that has one; backfilled on hydrate (ticket-work-state.ts). A plan item
   *  with a ticketKey takes its displayed status from TicketWorkState, never its own `status`. */
  ticketKey?: string;
  /** Free-text defer date (local YYYY-MM-DD) recorded with a ticket-level Defer. */
  deferredUntil?: string;
}

/** §50 — plan reconciliation verdict for one persisted PersonalPlanItem. */
export type PlanReconciliationAction = "KEEP" | "UPDATE" | "REMOVE" | "REVIEW";

export interface PlanReconciliationEntry {
  planItemId: string;
  action: PlanReconciliationAction;
  reason: string;
  // V1.7 §23 — a pinned item that would otherwise be REMOVEd instead reports REVIEW with
  // this flag set, so the UI can require an explicit [REMOVE]/[KEEP ANYWAY] choice rather
  // than folding it into a bulk "Clean Up" — a pinned item is never silently removed.
  pinnedNeedsReview?: boolean;
}

/** §51-52 — an unfinished plan item from a previous day that is still relevant today. */
export interface CarryForwardSuggestion {
  planItem: PersonalPlanItem;
  candidate: PersonalFocusCandidate;
  reason: string;
}

/** §23 — deterministic personal pattern detection. Evidence-first, descriptive only —
 *  never a trait/performance judgment (e.g. "3 high-priority items were deferred this
 *  week", never "you are bad at prioritization"). */
export type PersonalPatternKind = "repeatedly-skipped" | "repeatedly-blocked" | "repeatedly-deferred-decisions" | "project-concentration" | "important-items-deferred";

export interface PersonalPattern {
  id: string;
  kind: PersonalPatternKind;
  title: string;
  occurrences: number;
  evidence: string[];
}

/** §46-49 — "My Delivery Review". Every number here is arithmetic over PersonalPlanItem
 *  history + existing V1.4/V1.5 outcome classifications — never a productivity score (§46). */
export interface PersonalDeliveryReviewFacts {
  windowDays: number;
  plannedCount: number;
  completedCount: number;
  blockedCount: number;
  skippedCount: number;
  deferredCount: number;
  projectsWorkedIn: string[];
  effectiveActionsCount: number;
  ineffectiveActionsCount: number;
  decisionsReviewedCount: number;
  patterns: PersonalPattern[];
  stillRelevantSkipped: { title: string; sourceType: PersonalFocusSourceType; sourceId: string }[];
  noLongerRelevantSkipped: string[];
}

/** §38-39 — AI Daily Guidance. Strict schema; narrates only what it's given (§40 AI safety). */
export interface DailyGuidanceResult {
  summary: string;
  topFocus: string[];
  watch: string[];
  recommendation: string;
  evidenceReferences: string[];
  confidence: number;
  insufficientEvidence?: boolean;
}

// ===== V1.7 — Real-World Delivery Copilot Hardening =====
// Additive to V1-V1.6. No new intelligence engine — every module here hardens an existing
// one (Jira conformance, ownership, plan reconciliation, AI trust) rather than computing a
// new kind of fact.

/** V1.7 §11 — a lightweight local identity, never an auth/account system. `id` is a stable
 *  locally-generated identifier (not a Jira accountId); ownership matching compares against
 *  `displayName` exactly, same as V1.6's ownerName, just structured for future extension (§13).
 *  V2.10 §1 — `accountId`, when configured, is the real Jira `accountId` (stable, unique,
 *  never edited by a user, unlike a display name) and is preferred over `displayName` for
 *  ownership matching everywhere identity is resolved; `displayName` remains the fallback for
 *  installations that never set it, so pre-V2.10 behavior is unchanged when `accountId` is
 *  absent. */
export interface PersonalIdentity {
  id: string;
  displayName: string;
  email?: string;
  accountId?: string;
}

/** V2.10 §2 — one real comment mention of the configured identity's Jira accountId, found by
 *  jira/mentions.ts. `excerpt` is evidence, capped at ~200 characters — never a full
 *  reproduction of the comment. Never fabricated: only ever produced from a real comment
 *  Jira returned that structurally mentions the configured account (see
 *  jira/mentions.ts's commentMentionsAccount — the JQL match alone is never trusted).
 *  V2.17 §1a — `commentId` is this mention's stable per-COMMENT identity (Jira's real comment
 *  `id`, or a deterministic fallback when Jira omits one — see mentions.ts's
 *  mentionCommentId), not merely the issue it's on. Before this field existed, store.ts could
 *  only dedupe/persist mentions per-ISSUE, which meant a resolved mention could never truly
 *  stay resolved (the same issue-level record kept getting recomputed on every sync) and a
 *  genuinely new comment on an already-handled issue silently overwrote the old one instead of
 *  being recognized as new. attention-queue.ts now builds one attention item per `commentId`,
 *  not per `issueKey`, so each comment gets its own independent NEW->ACKNOWLEDGED->RESOLVED
 *  lifecycle. */
export interface MentionEvent {
  issueKey: string;
  commentId: string;
  commentAuthor?: string;
  excerpt: string;
  commentUrl?: string;
  mentionedAt: string;
}

/** V1.7 §7 — SUPPORTED/PARTIALLY_SUPPORTED/UNSUPPORTED are properties of this app's Jira
 *  integration code, not of any one sync's data — computed once, not per-sync. UNKNOWN is
 *  reserved for a field this report doesn't yet classify. */
export type JiraFieldSupportLevel = "SUPPORTED" | "PARTIALLY_SUPPORTED" | "UNSUPPORTED" | "UNKNOWN";

export interface JiraFieldSupport {
  field: string;
  level: JiraFieldSupportLevel;
  detail: string;
}

/** V1.7 §4 — one conformance capability check, run against fixtures (or, when a live Jira
 *  is configured, the same code path against the real API — see jira/conformance.ts).
 *  V1.9 §5 — extended to a 5-way classification so a check can honestly report something
 *  short of a clean PASS/FAIL: PARTIAL (works, but coverage is incomplete — e.g. changelog
 *  enrichment only covering a prioritized subset), UNSUPPORTED (the environment genuinely
 *  doesn't provide the capability, not a defect), UNKNOWN (capability could not be
 *  established at all, e.g. a probe request itself was rejected). Never collapsed into
 *  PASS — §5 "Do not turn PARTIAL or UNKNOWN into PASS." NOT_RUN is kept for any check that
 *  legitimately never executes in a given mode (e.g. a live-only check during fixture mode). */
export type JiraConformanceStatus = "PASS" | "PARTIAL" | "UNSUPPORTED" | "FAIL" | "UNKNOWN" | "NOT_RUN";

export interface JiraConformanceCheck {
  capability: string;
  status: JiraConformanceStatus;
  detail: string;
}

/** V1.8 §5 — cursor-based (nextPageToken) vs classic (startAt) Jira search pagination.
 *  Capability cannot be known without asking the instance; UNKNOWN is a first-class,
 *  honestly-reported outcome, never silently assumed either way. */
export type JiraSearchCapability = "SUPPORTED" | "UNSUPPORTED" | "UNKNOWN";

export interface JiraCapabilityResult {
  capability: JiraSearchCapability;
  detail: string;
}

/** V1.8 §6 — the Jira Data Contract: per-sync, per-field classification of what the
 *  CURRENTLY FETCHED SAMPLE actually contains — distinct from JiraFieldSupport above,
 *  which describes the app's CODE capability regardless of any one sync's data.
 *  MISSING_IN_SAMPLE means "Jira can return this field, but none of the current sample
 *  populated it" — never converted into false completeness (§6). */
export type JiraDataContractLevel = "SUPPORTED" | "PARTIALLY_SUPPORTED" | "UNSUPPORTED" | "MISSING_IN_SAMPLE";

export interface JiraDataContractFieldResult {
  field: string;
  level: JiraDataContractLevel;
  detail: string;
}

export interface JiraDataContractReport {
  generatedAt: string;
  sampleSize: number;
  fields: JiraDataContractFieldResult[];
}

/** V1.9 §7 — Real Data Shape Discovery. Never changes a mapping decision itself — purely
 *  observational evidence about what a fetched sample's field VALUES actually look like. */
export type ShapeCategory = "EXPECTED" | "NEW_VARIATION" | "UNSUPPORTED" | "AMBIGUOUS" | "BUG";

export interface ShapeObservation {
  field: string;
  observedValue: string;
  occurrences: number;
  category: ShapeCategory;
  detail: string;
}

export interface ShapeDiscoveryReport {
  generatedAt: string;
  sampleSize: number;
  observations: ShapeObservation[];
}

/** V1.9 §8 — Mapping Drift Report. Per observed source value: current mapping and whether
 *  it hit an explicit rule (SUPPORTED) or the documented fallback default (UNKNOWN). */
export type MappingConfidence = "SUPPORTED" | "UNKNOWN";

export interface MappingDriftValue {
  observedValue: string;
  occurrences: number;
  mappedTo: string;
  confidence: MappingConfidence;
  reason?: string;
}

export interface MappingDriftFieldReport {
  field: "Priority" | "Status" | "Issue type";
  values: MappingDriftValue[];
}

export interface MappingDriftReport {
  generatedAt: string;
  sampleSize: number;
  fields: MappingDriftFieldReport[];
}

/** V1.7 §6 — the Jira Conformance Report. `source` distinguishes a fixture-driven run
 *  (always available, no credentials needed) from a live run (only possible when a real
 *  Jira is configured) — the UI must never present a fixture run as live validation.
 *  V1.8 §4 additions are all optional so a pre-V1.8 stored/cached report shape still
 *  loads unchanged; never a credential-bearing field among them (§4, §30). */
// V2.1 §7 — "live" is NEVER inferred merely because credentials/config were passed in; it
// requires an actual successful HTTP round-trip that proves a real Jira environment was
// reached. "live-failed" is the honest third state: credentials were configured and a live
// attempt was genuinely made, but the round-trip itself failed — this must never be
// reported as "fixtures" (fixtures were never used) nor as "live" (nothing was verified).
export type JiraConformanceSource = "fixtures" | "live" | "live-failed";

export interface JiraConformanceReport {
  source: JiraConformanceSource;
  // V2.1 §7 — explicit execution metadata, additive to `source`/`generatedAt`.
  mode: "FIXTURE" | "LIVE";
  startedAt: string;
  completedAt: string;
  generatedAt: string;
  checks: JiraConformanceCheck[];
  fieldSupport: JiraFieldSupport[];
  credentialSafety: string;
  modeLabel?: "FIXTURE MODE" | "LIVE JIRA MODE" | "LIVE ATTEMPT FAILED";
  liveAttemptFailed?: boolean;
  jiraHostname?: string;
  projectsDiscovered?: number;
  issuesFetched?: number;
  paginationBehavior?: string;
  changelogBehavior?: string;
  durationMs?: number;
  truncated?: boolean;
  cursorCapability?: JiraCapabilityResult;
  dataContract?: JiraDataContractReport;
  shapeDiscovery?: ShapeDiscoveryReport;
  mappingDrift?: MappingDriftReport;
  // V2.3 §19 — honest scope reporting: the report must never imply every discovered project
  // was checked when only a focused subset was actually requested.
  scopeMode?: JiraProjectScopeMode;
  focusedProjectCount?: number;
  focusedProjectKeys?: string[];
}

/** V1.7 §20-21 — a deterministic observation, never a productivity judgment (§21). Only
 *  produced from explicit due dates/review dates — never invented (§20). */
export interface DeadlineConflict {
  windowHours: number;
  itemCount: number;
  totalEstimatedMinutes: number;
  availableBudgetMinutes: number;
  reason: string;
  nowWhat: string;
  insufficientEvidence?: boolean;
}

/** V1.7 §24-26 — deterministic, non-AI evaluation of an already-produced AI response. This
 *  is static analysis of text/shape, never a second model call (§24 "do not add more AI
 *  capabilities — evaluate existing ones"). */
export type AiEvaluationDimension =
  | "SCHEMA_VALIDITY"
  | "EVIDENCE_COVERAGE"
  | "CAUSAL_LANGUAGE"
  | "OWNERSHIP_INFERENCE"
  | "UNSUPPORTED_CLAIMS"
  | "CONFIDENCE_CONSISTENCY"
  | "INSUFFICIENT_EVIDENCE_HANDLING";

/** V1.8 §10-11 — a real quality gate, not just pass/fail: OVERCONFIDENT_OUTPUT and similar
 *  borderline conditions warrant a WARN rather than forcing a binary choice between "fine"
 *  and "reject". `pass` is kept for backward compatibility (`pass = severity !== "FAIL"`). */
export type AiEvaluationSeverity = "PASS" | "WARN" | "FAIL";

export interface AiEvaluationFinding {
  dimension: AiEvaluationDimension;
  pass: boolean;
  severity: AiEvaluationSeverity;
  detail: string;
  evidence?: string;
}

export interface AiEvaluationResult {
  task: string;
  findings: AiEvaluationFinding[];
  passCount: number;
  warnCount: number;
  failCount: number;
}

/** V1.8 §13 — AI fallback transparency tri-state. Distinct from `mode` (which only says
 *  which provider produced THIS result): REAL_CLAUDE and MOCK_FALLBACK both have
 *  ANTHROPIC_API_KEY configured, but MOCK_FALLBACK means this specific call still fell back
 *  (network/schema/malformed-output failure); CLAUDE_UNAVAILABLE means no key is configured
 *  at all, so every call in this session is expected to be Mock. The UI must never make
 *  Mock output look like real Claude output (§13).
 *
 *  V2.1 §6, §14 — CALL_FAILED and VALIDATION_FAILED split the two genuinely distinct
 *  failure reasons that used to be collapsed into MOCK_FALLBACK: CALL_FAILED means the
 *  request itself failed (network error, non-200, or the API reported an error) — Claude
 *  was never meaningfully consulted; VALIDATION_FAILED means a response WAS received but
 *  didn't pass schema validation. Never show "Claude error" when the real state is simply
 *  "not configured" (CLAUDE_UNAVAILABLE) — these five states must stay distinguishable. */
export type AiProviderState = "REAL_CLAUDE" | "MOCK_FALLBACK" | "CLAUDE_UNAVAILABLE" | "CALL_FAILED" | "VALIDATION_FAILED" | "BUDGET_EXHAUSTED" | "GROUNDING_REJECTED";

/** V1.7 §27 — one AI call's trace. Never persists the raw prompt/credentials — just enough
 *  to answer "did this call use Claude or Mock, and did its output pass validation?".
 *  V1.8 §13 — `providerState` is additive/optional so a pre-V1.8 trace entry shape is
 *  unaffected. */
export interface AiCallTrace {
  id: string;
  timestamp: string;
  task: string;
  mode: "mock" | "claude";
  schemaValid: boolean;
  fallbackUsed: boolean;
  evidenceReferenceCount: number;
  providerState?: AiProviderState;
}

/** V1.8 §7 — actionable data-health remediation. One entry per dimension that has
 *  something to remediate; a fully healthy dimension produces no entry. `affectedItemIds`
 *  always points at real WorkItem ids already in the domain model — never invented work. */
export interface DataHealthRemediationItem {
  dimension: string;
  what: string;
  whyItMatters: string;
  whatToDo: string;
  affectedItemIds: string[];
}

/** V1.7 §30-31 — Data Health. Explicit dimensions, never a single blended score (§31).
 *  V1.8 §7 — `remediation` is additive/optional so a pre-V1.8 caller/shape is unaffected. */
export interface DataHealth {
  freshness: Freshness;
  sourceType: DataSourceType;
  ownershipCoveragePct: number;
  dueDateCoveragePct: number;
  releaseCoveragePct: number;
  scopeHistoryCoverage: "full" | "partial" | "none";
  totalWorkItems: number;
  remediation?: DataHealthRemediationItem[];
  // V2.5 — count of distinct (project, Jira status) pairs currently UNKNOWN under the Work
  // Relevance Policy, among in-scope open Jira work items. Optional/additive; undefined for
  // non-Jira sources where the concept doesn't apply. Surfaced as its own remediation entry,
  // never blended into any other dimension (§19 "do not reduce Delivery Confidence").
  unclassifiedJiraStatusCount?: number;
}

// ===== V2.2 — Evidence -> Delivery Artifact (the COMMUNICATE layer) =====
// Additive to every prior version. An Artifact is a rendering/assembly of facts the
// deterministic engines already computed (see communicate.ts) plus, optionally, AI-drafted
// wording and user edits — never a new source of truth. §5 "never merge these silently":
// every section is a list of typed segments so CALCULATED/EVIDENCE/AI_DRAFT/USER_INPUT/
// UNKNOWN are always visually and structurally distinct, never fused into one blob.

export type ArtifactType = "STATUS_UPDATE" | "STAKEHOLDER_UPDATE" | "RELEASE_UPDATE" | "DECISION_BRIEF";

export type ArtifactSegmentKind = "CALCULATED" | "EVIDENCE" | "AI_DRAFT" | "USER_INPUT" | "UNKNOWN";

export interface ArtifactSegment {
  kind: ArtifactSegmentKind;
  text: string;
  evidenceIds?: string[]; // ids into ArtifactDraft.evidence — backs the Evidence Drawer (§14)
}

export interface ArtifactSection {
  heading: string;
  segments: ArtifactSegment[];
}

/** Points a saved artifact back at the live inputs it can be rebuilt from, for the §17
 *  staleness check. Only the cheap-to-rebuild-from-live-data source kinds are covered
 *  (rebuilding a Decision Brief would require a fresh AI call, which staleness detection
 *  must never trigger on its own) — anything else is simply reported as "not checkable"
 *  rather than faked (see communicate.ts rebuildDraftFromSourceRef). */
export type ArtifactSourceRef =
  | { type: "status" }
  | { type: "todays-update" }
  | { type: "attention"; itemId: string }
  | { type: "release"; fixVersion: string };

/** A freshly-assembled, not-yet-saved artifact. Pure output of communicate.ts — no AI call
 *  has necessarily happened yet (AI_DRAFT segments are absent until the user asks). */
export interface ArtifactDraft {
  type: ArtifactType;
  sourceContext: string; // e.g. "Control Tower", "Decision Radar: <title>", "Meeting Mode"
  sections: ArtifactSection[];
  evidence: Evidence[];
  evidenceVersion: string; // from ai/ai-cache.ts's makeEvidenceVersion — staleness basis (§17)
  sourceRef?: ArtifactSourceRef;
}

/** A saved artifact (§16 Artifact History). `editedText` is the user's own edited plain
 *  text once they've touched the textarea — first-class, never overwritten silently. */
export interface ArtifactRecord extends ArtifactDraft {
  id: string;
  createdAt: string; // ISO
  aiDraftText?: string;
  aiDraftMode?: "mock" | "claude";
  editedText?: string;
}

// ===== V2.14 §4 — "My action items only" per-page toggle =====
// Moved here (from store.ts, where it was originally defined) in V2.15 so app-state.ts (the
// cross-device sync contract) can reference it without an import cycle with store.ts.
export interface MyActionItemsOnlyByPage {
  attention: boolean;
  myDay: boolean;
  priorities: boolean;
}

// ===== V2.19 — Daily Command Completion =====
// A Daily Command Completion is a distinct execution fact from Jira Completion (the Jira
// issue's own Work Relevance) and from Action Completion (a user-created Action's own
// `status`, see Action.completedAt above): the user has told Daily Command "I'm done with
// this ticket here", independent of whether Jira's own status ever changes and independent of
// any one specific Action/Mention/attention signal tied to it. Keyed by the Jira issue KEY
// (never an internal WorkItem.id, which is source-specific and would break across a re-sync
// — see jira/normalize.ts's `jira-${issue.key}` id derivation) so the same identity used by
// WorkItem.key, MentionEvent.issueKey, AttentionItem.ticketKey, and
// PersonalFocusCandidate.ticketKey applies here too, with no second identity scheme. Never
// mutates Jira, never mutates an existing Action — see personal-focus.ts/assigned-work.ts/
// recent-mentions.ts for where this suppresses a ticket from active surfaces, and
// recent-mentions.ts's own comment for the one deliberate exception (a genuinely new mention
// after `completedAt` still reactivates the ticket into Recently Mentioned, never into an
// Action).
export interface DailyCommandCompletion {
  ticketKey: string;
  completedAt: string; // ISO datetime (not just a date — same precision as MentionEvent.mentionedAt, needed for reactivation comparisons)
  completedBy?: string; // PersonalIdentity.displayName at the moment of completion, when configured
  // A1 — last-writer-wins clock for cross-device merge (execution-state-merge.ts). Optional:
  // pre-A1 records fall back to completedAt.
  updatedAt?: string;
  // A4 — "jira" when the record was created automatically because a skipped/blocked ticket
  // was closed in Jira (store.ts's runJiraSync). Undefined = recorded by the user ("daily-command").
  source?: "daily-command" | "jira";
  /** A4 — local YYYY-MM-DD the Jira close was detected, for "Closed in Jira on <date>". */
  closedInJiraOn?: string;
  /** A4 — the skip/block this completion replaced, kept so the history isn't lost. */
  previousState?: { kind: "skipped" | "blocked"; at: string; reason?: string };
}

// ===== V2.23 — Skipped Work & Personal Execution Boundary =====
// A Daily Command Skip is a PERSONAL EXECUTION STATE, distinct from both Work Relevance
// EXCLUDED (a policy/project-truth concept — "this work is outside my operational relevance")
// and Daily Command Completion (types.ts's DailyCommandCompletion just above — "I finished my
// personal execution responsibility"). SKIPPED means "the work is still relevant/visible, but
// I have intentionally chosen not to execute it right now" (e.g. another team owns it). Keyed
// by Jira issue KEY, exactly like DailyCommandCompletion, for the same identity reasons (see
// that type's own comment) — never a second identity scheme. Never mutates Jira, never mutates
// an existing Action/WorkItem. A ticketKey can be in AT MOST ONE of dailyCommandSkips /
// dailyCommandCompletions at any time — store.ts's skipTicketInDailyCommand/
// completeTicketInDailyCommand each clear the other map's entry for the same ticketKey, so
// "Completed + Skipped" is never a representable combination.
export type SkipReason = "Team is handling it" | "Not my action" | "Waiting on another team" | "Not relevant right now" | "Other";
/** E3 — the one Skip reason list (TaskRow and Focus Session both render it). */
export const SKIP_REASONS: SkipReason[] = ["Team is handling it", "Not my action", "Waiting on another team", "Not relevant right now", "Other"];

export interface DailyCommandSkip {
  ticketKey: string;
  skippedAt: string; // ISO datetime — same precision/purpose as DailyCommandCompletion.completedAt (reactivation-by-mention comparisons)
  skippedBy?: string;
  reason?: SkipReason; // optional — never required to skip an item
  updatedAt?: string; // A1 — LWW clock, falls back to skippedAt
  /** A4 — local YYYY-MM-DD; on/after it the ticket surfaces in Daily Review's "Due for
   *  re-check today". It stays skipped until the user acts. */
  revisitOn?: string;
}

// ===== V2.26 — Blocked as a universal per-ticket state =====
// A Daily Command Block is a PERSONAL EXECUTION STATE alongside DailyCommandSkip and
// DailyCommandCompletion: "this ticket is NOT done — I can't move it right now because I'm
// waiting on something outside my control" (a reply from X, another ticket landing first).
// Unlike completion it is not finished, and unlike skip it isn't "I chose not to do this" —
// it is paused, still mine, and belongs in its own visible Blocked bucket
// (assigned-work.ts's getBlockedAssignedWorkItems), never folded into Done/Excluded (Work
// Relevance's isWorkItemOperationallyOpen is deliberately unaware of it). Keyed by Jira issue
// KEY, same identity reasons as the other two. A ticketKey is in AT MOST ONE of
// dailyCommandCompletions / dailyCommandSkips / dailyCommandBlocks at any time — every
// setter in store.ts clears the other two maps for the same key.
//
// `reason` is free text (trimmed, bounded — see store.ts's MAX_BLOCK_REASON_LENGTH), NOT a
// fixed union like SkipReason: what blocks a ticket is specific ("waiting on Anna's API
// answer", "depends on JPMC-412"), and SkipReason's categories ("Team is handling it", "Not my
// action") describe a different concept entirely. The UI offers quick-fill suggestions
// (BLOCK_REASON_SUGGESTIONS) but any text is valid.
export interface DailyCommandBlock {
  ticketKey: string;
  blockedAt: string; // ISO datetime, same precision as DailyCommandSkip.skippedAt
  blockedBy?: string;
  reason?: string;
  updatedAt?: string; // A1 — LWW clock, falls back to blockedAt
  revisitOn?: string; // A4 — same as DailyCommandSkip.revisitOn
  /** D5 — local YYYY-MM-DD to ping whoever this waits on; surfaces in Daily Review's
   *  "Follow-ups to send" and (when configured) as a Slack reminder. */
  pingOn?: string;
}

// ===== V2.30 (Prompt D) — opt-in/out features =====
/** Each D feature can be switched off in Data & Settings. All default ON except
 *  `staleUseMyActivity` (it needs changelog/comment coverage Jira doesn't always give). */
export interface FeatureToggles {
  morningBrief: boolean;
  keyboardTriage: boolean;
  syncHistory: boolean;
  mentionReplyTracking: boolean;
  followUpReminders: boolean;
  staleUseMyActivity: boolean;
  reportExport: boolean;
  /** E1 — weekly "download a backup" reminder while cross-device sync is off. */
  backupReminder: boolean;
  /** F1 — guided Morning Mode on /my-work as the first-open-of-the-day landing. */
  morningMode: boolean;
  /** F2 — blocked-row age, "Ask" follow-ups and the blocker SLA. */
  blockerFollowUp: boolean;
  /** F4 — optional Jira write-back (comment/flag on Block, transition on Done). OFF by default;
   *  also needs the project in the allow-list and a confirmation for every write. */
  jiraWriteBack: boolean;
  /** F5 — deterministic summary paragraph + Blocked aging / Needs decision from in reports. */
  reportSummaries: boolean;
  /** V2.36 H — task-level AI on one ticket's content (requirement check). OFF by default; also
   *  needs the ticket's project in the AI allow-list (Data & Settings). */
  ticketAi: boolean;
  /** V2.37 I1 — "Brief" on every ticket row (allow-listed projects). OFF by default. */
  ticketBrief: boolean;
  /** V2.37 I2 — AI triage suggestions in Morning Mode step 2. OFF by default. */
  smartTriage: boolean;
  /** V2.37 I3 — "Draft reply" on mention rows (allow-listed projects). OFF by default. */
  mentionReplyDrafter: boolean;
  /** V2.37 I4 — "Rewrite for…" audiences in Reports. OFF by default. */
  audienceReports: boolean;
  /** V2.38 J1 — BA requirement check (AC checklist, questions, gaps) on Story/Task rows. OFF. */
  baRequirementCheck: boolean;
  /** V2.38 J2 — AI-drafted blocker follow-ups next to "Ask". OFF. */
  aiBlockerFollowUp: boolean;
  /** V2.38 J3 — Release Go/No-Go brief on Release Health cards. OFF. */
  releaseGoNoGo: boolean;
  /** V2.38 J4 — Meeting notes → decisions/actions in Meeting Mode. OFF. */
  meetingNotesActions: boolean;
  /** V2.38 J5 — natural-language commands in the Command Bar. OFF. */
  nlCommands: boolean;
  /** V2.38 J6 — AI weekly insights in Weekly Review (and optionally the weekly report). OFF. */
  weeklyInsights: boolean;
  /** P3.6 — let the daily-guidance AI task phrase the Next Best Action text (at most one call a day; off by default). */
  nextBestActionAi: boolean;
  /** V2.50 R1 — "Improve with AI" on the Report narrative (the calculated narrative is always shown). OFF by default. */
  reportNarrativeAi: boolean;
}

export const DEFAULT_FEATURE_TOGGLES: FeatureToggles = {
  morningBrief: true,
  keyboardTriage: true,
  syncHistory: true,
  mentionReplyTracking: true,
  followUpReminders: true,
  staleUseMyActivity: false,
  reportExport: true,
  backupReminder: true,
  morningMode: true,
  blockerFollowUp: true,
  jiraWriteBack: false,
  reportSummaries: true,
  ticketAi: false,
  ticketBrief: false,
  smartTriage: false,
  mentionReplyDrafter: false,
  audienceReports: false,
  baRequirementCheck: false,
  aiBlockerFollowUp: false,
  releaseGoNoGo: false,
  meetingNotesActions: false,
  nlCommands: false,
  weeklyInsights: false,
  nextBestActionAi: false,
  reportNarrativeAi: false,
};

/** F1 — one finished Morning Mode triage, per local day. */
export interface MorningTriageRecord {
  day: string;
  startedAt: string;
  finishedAt: string;
  /** Tickets acted on in the triage + re-check steps. */
  handled: number;
}

/** F4 — Jira write-back settings (Data & Settings). Never consulted unless
 *  features.jiraWriteBack is on. */
export interface JiraWriteBackSettings {
  /** Project keys writes are allowed for. Empty = none. */
  projects: string[];
  /** Also set Jira's Flag on Block (needs flagFieldId). */
  setFlag: boolean;
  /** The "Flagged" custom field id on this Jira instance, e.g. customfield_10021. */
  flagFieldId?: string;
  /** Per project: the transition NAME to offer on Done (ids differ per workflow). */
  doneTransitions: Record<string, string>;
}

export const DEFAULT_JIRA_WRITE_BACK_SETTINGS: JiraWriteBackSettings = { projects: [], setFlag: false, doneTransitions: {} };

/** F4 — one Jira write attempt, kept as history (newest last). */
export interface JiraWriteLogEntry {
  id: string;
  at: string;
  ticketKey: string;
  kind: "comment" | "flag" | "transition";
  /** What was sent (comment text, "Flagged", transition name). */
  detail: string;
  ok: boolean;
  error?: string;
  /** The ticket action that triggered it ("reply" — V2.37 I3 posting a drafted mention reply). */
  trigger: "block" | "done" | "reply" | "comment";
}

/** D3 — one day's roll-up of successful Jira syncs (kept 90 days). */
export interface DailySyncSummary {
  date: string;
  syncs: number;
  newTickets: number;
  assignedToMe: number;
  closed: number;
  lastSyncAt?: string;
}

/** D4 — a mention the user has answered: marked by hand, or detected from their own later
 *  comment on the same issue during a sync. */
export interface MentionReply {
  commentId: string;
  issueKey: string;
  repliedAt: string;
  source: "manual" | "jira";
}

/** D4/D6 — the configured user's own latest activity on an issue, as far as the sync could
 *  see it (their comments on comment-checked issues; their changelog entries on the issues
 *  whose changelog was fetched). Absent = unknown, never "no activity". */
export interface MyTicketActivity {
  lastCommentAt?: string;
  lastActivityAt?: string;
}

/** A1 — a removal from one of the three Daily Command maps (reopen/reactivate/unblock, or the
 *  mutual-exclusion clear when another state is set). Kept beside the maps — never inside
 *  them, so every existing `key in map` reader stays correct — so a cross-device merge can
 *  tell "removed here after you set it there" from "never seen here", and never resurrects a
 *  removed record. Pruned after TOMBSTONE_RETENTION_DAYS (execution-state-merge.ts). */
export interface DailyCommandTombstone {
  ticketKey: string;
  deletedAt: string;
}

export interface DailyCommandTombstones {
  completions: Record<string, DailyCommandTombstone>;
  skips: Record<string, DailyCommandTombstone>;
  blocks: Record<string, DailyCommandTombstone>;
}

/** A3 — the user explicitly acknowledged a Daily Review "New" row ("Seen" / "Mark all
 *  reviewed"). A row stays hidden only while every reason it is new is at or before this. */
export interface DailyReviewAck {
  ticketKey: string;
  reviewedAt: string;
}

/** V2.26 — why a ticket the user had already Completed/Skipped/Blocked in Daily Command is
 *  showing up again: a genuinely new mention (recent-mentions.ts) or a fresh reassignment
 *  (assignment-detection.ts) that happened AFTER the user's own record. Lets every surface
 *  render "↺ Reactivated — …" instead of presenting the ticket as brand new. */
export interface TaskReactivation {
  reason:
    | "new-mention-after-completion"
    | "new-mention-after-skip"
    | "new-mention-after-block"
    | "reassigned-after-completion"
    | "reassigned-after-skip"
    | "reassigned-after-block";
  // ISO datetime of the mention that caused it. Undefined for a reassignment: detection only
  // knows the ownership changed somewhere between two snapshots, so no exact time is claimed.
  reactivatedAt?: string;
}

/** E3 — the ONE Block reason vocabulary (quick-fill; any text is valid), rendered by TaskRow and
 *  Focus Session alike through ReasonPickers.tsx. "Not enough time today" (Focus Session's old
 *  list) is not a block — that is Defer. Records that already carry it are kept and shown
 *  as-is (LEGACY_BLOCK_REASONS), never rewritten. */
export const BLOCK_REASON_SUGGESTIONS = ["Waiting for a reply", "Depends on another ticket", "Waiting on environment/access", "Waiting on client decision"] as const;
/** Reasons older versions offered for Block and no longer do. Kept only so their meaning stays
 *  documented; parsing never rewrites them. */
export const LEGACY_BLOCK_REASONS = ["Not enough time today", "Waiting on someone else", "Missing information", "Dependency not resolved"] as const;

// V2.22 §3-4 — Pilot Trust Model + Pilot Observability. A lightweight, local-only feedback
// record — three simple 0/1/2 questions, never a productivity score, never sent anywhere.
// `context` is a deterministic SNAPSHOT of state already computed elsewhere at the moment of
// submission (freshness, scope, assigned-work/mentions/waiting-for/attention counts) — this is
// the entire "pilot observability" mechanism: no new tracking, no new instrumentation, just
// capturing values every one of those existing engines already produces, alongside the
// person's own answer, so a later reviewer can correlate "did I trust it" with "was the data
// actually fresh / in the right scope" for that specific day.
export interface PilotFeedbackContext {
  freshness: Freshness | "not-jira";
  projectScopeMode: "ALL" | "FOCUSED";
  focusedProjectCount?: number;
  assignedWorkActiveCount: number;
  recentMentionsCount: number;
  waitingForCount: number;
  attentionQueueActiveCount: number;
}

export interface PilotFeedbackEntry {
  id: string;
  date: string; // ISO date this feedback is about
  submittedAt: string; // ISO datetime
  usefulness: 0 | 1 | 2; // "Did Daily Command help me understand what matters today?"
  nextActionClarity: 0 | 1 | 2; // "Did it make the next action obvious?"
  trust: 0 | 1 | 2; // "Did I trust the information enough to act on it?"
  note?: string;
  context: PilotFeedbackContext;
}

export const DATA_SCHEMA_VERSION = 5;

// ===== Canonical per-ticket work state (single source of truth) =====
// One record per Jira ticket KEY for "what am I doing about this ticket": the only place a
// ticket's personal status lives. Replaces the three Daily Command maps (which are now a
// derived, deprecated projection — see ticket-work-state.ts) and drives plan items, actions and
// attention items linked to the ticket. Jira's own status is NEVER stored here: it stays a
// read-only overlay shown next to this status. TODO is implicit — no record means TODO; a
// record with status TODO exists only after a ticket came back to TODO, so its history (and
// the cross-device "it was cleared" fact) survives.
export type TicketWorkStatus = "TODO" | "IN_PROGRESS" | "BLOCKED" | "SKIPPED" | "DEFERRED" | "DONE";

/** Where a status change came from — recorded in history, never used for logic. */
export type TicketStatusSurface =
  | "command-center"
  | "my-work"
  | "focus-session"
  | "my-day"
  | "daily-review"
  | "priorities"
  | "action-plan"
  | "attention"
  | "recent-mentions"
  | "related-ticket"
  | "keyboard"
  // V2.37 I1/I2 — a change the user applied from an AI suggestion (always a click).
  | "ai-brief"
  | "ai-triage"
  // V2.38 J4/J5 — applied from a reviewed meeting-notes extraction / a Command Bar command.
  | "ai-meeting"
  | "ai-command"
  | "jira-sync"
  | "migration"
  | "other";

export interface TicketStatusTransition {
  from: TicketWorkStatus;
  to: TicketWorkStatus;
  at: string;
  reason?: string;
  surface: TicketStatusSurface;
}

export interface TicketWorkState {
  ticketKey: string;
  status: TicketWorkStatus;
  /** Block/skip/defer reason, free text (trimmed, bounded). */
  reason?: string;
  /** DEFERRED/SKIPPED/BLOCKED revisit date, local YYYY-MM-DD. */
  until?: string;
  /** When the ticket entered its current status — also the cross-device LWW clock. */
  updatedAt: string;
  updatedBy?: string;
  /** Newest last, capped at TICKET_HISTORY_CAP. */
  history: TicketStatusTransition[];
  /** BLOCKED — D5 "ping on <date>" follow-up reminder. */
  pingOn?: string;
  /** DONE — "jira" when a skipped/blocked ticket was closed in Jira (A4). */
  source?: "user" | "jira";
  closedInJiraOn?: string;
  /** D4 — reminder bookkeeping for a BLOCKED / SKIPPED / DEFERRED ticket. The date itself stays in `until` (BLOCKED: also `pingOn`). Absent on old records. */
  reminder?: TicketReminderMeta;
}

/** D4 — see reminder-model.ts. */
export interface TicketReminderMeta {
  /** Snoozed: nothing is sent before this local date. */
  snoozedUntil?: string;
  /** Level of the LAST reminder sent (0 = first message, 1-3 = escalations). Meaningful only with lastRemindedOn. */
  level: number;
  /** Local date the last reminder was sent. */
  lastRemindedOn?: string;
  /** The user chose "No reminder (I'll find it myself)". */
  noReminder?: boolean;
  setAt: string;
}

export const TICKET_HISTORY_CAP = 50;

