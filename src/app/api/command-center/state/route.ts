// V2.15 §2 — the Cross-Device Sync state endpoint. Unlike jira/sync/route.ts (whose data is
// entirely re-derivable from Jira and stays open when unconfigured), this synced slice is
// genuinely private — decision content, personal identity, interaction history — so both GET
// and POST require `Authorization: Bearer <APP_STATE_SECRET>`, and an UNCONFIGURED
// APP_STATE_SECRET means sync is treated as unavailable (503), never silently open. See
// checkAppStateAuth in ../../../../lib/command-center/app-state.ts for the pure decision this
// route just applies, and device-pairing.ts for how a browser comes to hold this secret (a
// one-time paste into that device's own localStorage — never a NEXT_PUBLIC_* env var, never
// bundled at build time).

import { NextResponse } from "next/server";
import { checkAppStateAuth, isStatusProbe, syncedAppStateSchema, type SyncedAppState } from "@/lib/command-center/app-state";
import { createAppStateStore, isAppStateStoreConfigured } from "@/lib/server/app-state-store";
import { principalError, requestPrincipal, scopeOf } from "@/lib/server/auth";
import { kvBreaker } from "@/lib/server/kv-client";
import { resolveRetentionDays, retentionCutoffDate, trimSyncedAppState } from "@/lib/command-center/retention";

// V2.54 — while the KV breaker is open (quota / outage) answer 503 instead of a fake "nothing stored" / "saved".
const kvUnavailable = () => NextResponse.json({ ok: false, error: "Cloud storage is temporarily unavailable.", errorKind: "kv-unavailable" }, { status: 503, headers: { "Retry-After": "300" } });

export const runtime = "nodejs";
// Same reasoning as jira/status/route.ts and notify/route.ts's GET: without this, Next.js
// would statically optimize this route at build time and serve a frozen response forever.
export const dynamic = "force-dynamic";

// L2 — sign-in off: the paired APP_STATE_SECRET, as before. Sign-in on: the signed-in member,
// whose blob lives under their own key (L4) — one member can never read or overwrite another's.
async function authorize(req: Request) {
  const auth = checkAppStateAuth(req.headers.get("authorization"), process.env.APP_STATE_SECRET);
  const p = await requestPrincipal(req, { legacy: auth });
  if (p.kind === "error" && p.status === 503 && !auth.ok) {
    // §2 — "do not silently allow open access; log a clear warning" instead.
    console.warn("[command-center] APP_STATE_SECRET is not configured — Cross-Device Sync is unavailable on this deployment.");
  }
  return p;
}

export async function GET(req: Request) {
  const p = await authorize(req);
  if (p.kind === "error") return principalError(p);
  if (!isAppStateStoreConfigured()) {
    return NextResponse.json({ ok: false, error: "Vercel KV is not configured on this server." }, { status: 503 });
  }
  // V2.52.2 — status checks need only the auth/config answer; never read the (large) blob for them.
  if (isStatusProbe(req.url)) return NextResponse.json({ ok: true, probe: true, state: null });
  if (kvBreaker.isOpen()) return kvUnavailable();
  const store = createAppStateStore(scopeOf(p));
  // V2.53 — `?knownUpdatedAt=<ISO>`: answer `{ ok, unchanged: true }` without the blob when the caller is current.
  const known = new URL(req.url).searchParams.get("knownUpdatedAt") ?? undefined;
  if (known && store.getIfChanged) {
    const r = await store.getIfChanged(known);
    if ("unchanged" in r) return NextResponse.json({ ok: true, unchanged: true });
    return NextResponse.json({ ok: true, state: r.state });
  }
  const state = await store.get();
  return NextResponse.json({ ok: true, state });
}

export async function POST(req: Request) {
  const p = await authorize(req);
  if (p.kind === "error") return principalError(p);
  if (!isAppStateStoreConfigured()) {
    return NextResponse.json({ ok: false, error: "Vercel KV is not configured on this server." }, { status: 503 });
  }

  if (kvBreaker.isOpen()) return kvUnavailable();
  let body: unknown;
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : undefined;
  } catch {
    return NextResponse.json({ ok: false, error: "Malformed request body." }, { status: 400 });
  }
  const parsed = syncedAppStateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Request did not match the expected shape." }, { status: 400 });
  }

  // V2.55 — the server keeps only the last N days of daily reports (DATA_RETENTION_DAYS); the device keeps its own copy.
  const days = resolveRetentionDays(process.env);
  const data = parsed.data as unknown as SyncedAppState;
  await createAppStateStore(scopeOf(p)).set(days === null ? data : trimSyncedAppState(data, retentionCutoffDate(new Date(), days)));
  return NextResponse.json({ ok: true });
}
