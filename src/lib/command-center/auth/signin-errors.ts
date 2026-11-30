// V2.54 — the text the sign-in page shows for an `?error=` code. NextAuth puts a thrown error's own message into the code
// for failures it does not recognise (that is how a raw Upstash message reached the page), so a quota-looking message is
// translated and nothing provider-specific is ever shown.

import { isKvQuotaError } from "./kv-breaker";

const KNOWN: Record<string, string> = {
  AccessDenied: "This email isn't allowed to sign in. Ask an admin to invite you (or to add your email or domain).",
  Disabled: "This account has been disabled. Ask an admin.",
  OAuthAccountNotLinked: "Sign in with the same provider you used before.",
  DirectoryUnavailable: "The member directory is temporarily unavailable, so invited sign-ins are paused. People listed by the admin can still sign in; others should try again in a few minutes.",
};

const QUOTA_TEXT = "Cloud storage has reached its usage limit, so this sign-in can't be completed right now. Try again later, or ask an admin — people listed in the server settings can still sign in.";

export function signInErrorMessage(code: string): string {
  if (KNOWN[code]) return KNOWN[code];
  if (isKvQuotaError(code)) return QUOTA_TEXT;
  return "Sign-in failed. Try again, or ask an admin.";
}
