// O1 — read-only access for the Office app (a separate product that draws this briefing as a pixel-art scene). Pure: no I/O, no
// "server-only", so it is testable offline. Three pieces: (1) a read-only token that only `GET briefing?view=office` accepts,
// (2) CORS for exactly one configured origin, (3) a text-free view of the stored snapshot (ticket keys and ages, never text).
// The route stays a thin wrapper (src/app/api/command-center/briefing/route.ts).

import { isAuthEnabled } from "./auth/auth-config";
import { bearerMatches } from "./secure-compare";
import type { BriefingRecord } from "./briefing";

type Env = Record<string, string | undefined>;

const clean = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

export type OfficeReadAccess =
  | { kind: "none" } // not a read-token request: the route behaves exactly as before
  | { kind: "deny"; status: 401 | 403 }
  | { kind: "allow"; uid?: string };

/**
 * Decide whether `Authorization: Bearer BRIEFING_READ_TOKEN` applies. A token that does not match is "none" (the normal auth
 * then decides). A matching token is valid only with view=office (else 403) and, when team sign-in is on, only with
 * BRIEFING_READ_UID set (a bare token has no member; without a uid the token path is closed -> 401).
 */
export function officeReadAccess(args: { authorization: string | null; viewOffice: boolean; env: Env }): OfficeReadAccess {
  const token = clean(args.env.BRIEFING_READ_TOKEN);
  if (!token || !bearerMatches(args.authorization, token)) return { kind: "none" };
  if (!args.viewOffice) return { kind: "deny", status: 403 };
  if (!isAuthEnabled(args.env)) return { kind: "allow" };
  const uid = clean(args.env.BRIEFING_READ_UID);
  return uid ? { kind: "allow", uid } : { kind: "deny", status: 401 };
}

/** The one allowed Office origin, normalised (no trailing slash). Undefined when unset or not an http(s) origin. */
export function officeOrigin(env: Env): string | undefined {
  const raw = clean(env.OFFICE_ORIGIN)?.replace(/\/+$/, "");
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === raw ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** CORS headers for exactly OFFICE_ORIGIN; {} for every other origin. Never a credentials header. */
export function officeCorsHeaders(origin: string | null, env: Env): Record<string, string> {
  const allowed = officeOrigin(env);
  if (!allowed || origin !== allowed) return {};
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export interface OfficeView {
  ok: true;
  kvConfigured: boolean;
  builtAt?: string | null;
  nba?: { key: string }[];
  slipHigh?: { key: string }[];
  awaiting?: { key: string; ageBusinessDays: number }[];
}

/** The text-free view: keys, ages and the build time only. No headline, reason, link, pref, sent-day or uid. */
export function toOfficeView(record: BriefingRecord | null, kvConfigured: boolean): OfficeView {
  if (!kvConfigured) return { ok: true, kvConfigured: false };
  const s = record?.snapshot;
  if (!s) return { ok: true, kvConfigured: true, builtAt: null };
  return {
    ok: true,
    kvConfigured: true,
    builtAt: s.builtAt,
    nba: s.nba.slice(0, 3).map((n) => ({ key: n.key })),
    slipHigh: s.slipHigh.slice(0, 30).map((n) => ({ key: n.key })),
    awaiting: s.awaiting.slice(0, 30).map((n) => ({ key: n.key, ageBusinessDays: n.ageBusinessDays })),
  };
}
