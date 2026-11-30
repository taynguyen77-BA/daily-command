// P2.4 — which Redis/KV credentials this deployment has. Pure (env in, answer out): no SDK.
// Vercel's KV integration injects KV_REST_API_URL / KV_REST_API_TOKEN; a Redis (Upstash) integration
// injects UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN. The first COMPLETE pair wins (KV_* first,
// so existing deployments keep exactly the store they already use); a half-set pair is ignored.

export interface KvCredentials {
  url: string;
  token: string;
  source: "KV_REST_API" | "UPSTASH_REDIS_REST";
}

export function resolveKvCredentials(env: Record<string, string | undefined> = process.env): KvCredentials | null {
  const pairs: [string, string, KvCredentials["source"]][] = [
    ["KV_REST_API_URL", "KV_REST_API_TOKEN", "KV_REST_API"],
    ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "UPSTASH_REDIS_REST"],
  ];
  for (const [u, t, source] of pairs) {
    const url = env[u]?.trim();
    const token = env[t]?.trim();
    if (url && token) return { url, token, source };
  }
  return null;
}

export interface TursoCredentials {
  url: string;
  authToken: string;
}

/** V2.55 — Turso (libSQL): TURSO_DATABASE_URL + TURSO_AUTH_TOKEN, both required (a half-set pair is ignored). */
export function resolveTursoCredentials(env: Record<string, string | undefined> = process.env): TursoCredentials | null {
  const url = env.TURSO_DATABASE_URL?.trim();
  const authToken = env.TURSO_AUTH_TOKEN?.trim();
  return url && authToken ? { url, authToken } : null;
}

export type KvBackend = "upstash" | "turso";

/** V2.55 — which store this deployment uses. KV_BACKEND=upstash|turso picks explicitly (and never falls back to the other
 *  one: an explicit choice without its credentials is "unconfigured"). Unset: Upstash when its credentials are complete —
 *  so existing deployments keep exactly the store they use, even with Turso credentials added for a migration — else
 *  Turso when its credentials are complete, else none. */
export function resolveKvBackend(env: Record<string, string | undefined> = process.env): KvBackend | null {
  const choice = env.KV_BACKEND?.trim().toLowerCase();
  if (choice === "turso") return resolveTursoCredentials(env) ? "turso" : null;
  if (choice === "upstash") return resolveKvCredentials(env) ? "upstash" : null;
  if (resolveKvCredentials(env)) return "upstash";
  if (resolveTursoCredentials(env)) return "turso";
  return null;
}

export function isKvConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return resolveKvBackend(env) !== null;
}
