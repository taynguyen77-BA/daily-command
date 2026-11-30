// V2.54 — who a session is, without requiring KV. The signed session token (NextAuth JWT) carries the member's uid, email
// and name; the stored record (KV) adds the disabled flag, role changes and the Jira-write grant. If KV cannot be read the
// token alone is enough for a person who is listed in the env (admin / allowed email / allowed domain) — their role is
// recomputed from the env, never taken from the token. Someone who is only in the KV invite list is NOT let through
// without KV (fail closed).

import { isAdminEmail, isEmailAllowed, userIdForEmail, type AuthSettings } from "./auth-config";
import type { UserRecord } from "./users";

export interface SessionClaims {
  uid?: string;
  email?: string | null;
  name?: string | null;
}

type Allow = Pick<AuthSettings, "adminEmails" | "allowedEmails" | "allowedDomains">;

export function userFromClaims(claims: SessionClaims, settings: Allow): UserRecord | null {
  const email = claims.email?.trim();
  if (!email || !claims.uid) return null;
  if (claims.uid !== userIdForEmail(email)) return null;
  if (!isEmailAllowed(email, settings, [])) return null;
  const admin = isAdminEmail(email, settings);
  return { uid: claims.uid, email: email.toLowerCase(), ...(claims.name ? { name: claims.name } : {}), role: admin ? "admin" : "member", canWriteJira: admin, disabled: false, createdAt: new Date(0).toISOString() };
}

export async function resolveSessionUser(args: { claims: SessionClaims; settings: Allow; getUser: (uid: string) => Promise<UserRecord | null> }): Promise<{ user: UserRecord | null; degraded: boolean }> {
  const uid = args.claims.uid;
  if (!uid) return { user: null, degraded: false };
  try {
    const record = await args.getUser(uid);
    if (record) return { user: record, degraded: false };
    return { user: userFromClaims(args.claims, args.settings), degraded: false };
  } catch {
    return { user: userFromClaims(args.claims, args.settings), degraded: true };
  }
}
