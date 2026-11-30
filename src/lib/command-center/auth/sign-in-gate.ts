// V2.54 — the sign-in access decision, env first. Anyone named in AUTH_ADMIN_EMAILS / AUTH_ALLOWED_EMAILS /
// AUTH_ALLOWED_DOMAINS is allowed WITHOUT needing KV; the user directory (invites, the disabled flag, the user record) is
// consulted with a timeout and only enriches the decision. If the directory is down, an env-listed person still signs in
// (their identity travels in the signed session token) and everyone else is refused with a clear reason — never a
// generic failure. Trade-off, documented in docs/CONFIG.md: while KV is unreachable a member's "disabled" flag cannot be read.

import { isEmailAllowed, isEmailShaped, type AuthSettings } from "./auth-config";
import type { UserDirectory } from "./users";

export type GateResult = { ok: true; degraded?: boolean } | { ok: false; error: "AccessDenied" | "Disabled" | "DirectoryUnavailable" };

export async function gateSignIn(args: {
  email: string | null | undefined;
  name?: string | null;
  settings: Pick<AuthSettings, "adminEmails" | "allowedEmails" | "allowedDomains">;
  directory: Pick<UserDirectory, "signIn"> | null;
  now: Date;
  timeoutMs?: number;
}): Promise<GateResult> {
  const email = args.email?.trim();
  if (!email || !isEmailShaped(email)) return { ok: false, error: "AccessDenied" };
  const envAllowed = isEmailAllowed(email, args.settings, []);
  if (!args.directory) return envAllowed ? { ok: true, degraded: true } : { ok: false, error: "AccessDenied" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("user directory timed out")), args.timeoutMs ?? 4000);
    });
    const decision = await Promise.race([args.directory.signIn(email, args.name ?? undefined, args.settings, args.now), timeout]);
    if (decision.ok) return { ok: true };
    return { ok: false, error: decision.reason === "disabled" ? "Disabled" : "AccessDenied" };
  } catch {
    return envAllowed ? { ok: true, degraded: true } : { ok: false, error: "DirectoryUnavailable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
