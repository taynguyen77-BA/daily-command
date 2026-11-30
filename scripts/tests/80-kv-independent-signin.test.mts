// V2.54 — sign-in no longer depends on KV. Env-listed people get in (and stay in) while KV is down or over quota;
// everyone else is refused with a clear reason; a circuit breaker stops hammering a dead store; /me degrades.
import fs from "node:fs";
import { ok } from "./harness.mts";
import { createInMemoryKv } from "../../src/lib/command-center/kv/kv.ts";
import { isKvQuotaError, createKvBreaker, withKvBreaker, KvUnavailableError } from "../../src/lib/command-center/auth/kv-breaker.ts";
import { gateSignIn } from "../../src/lib/command-center/auth/sign-in-gate.ts";
import { resolveSessionUser, userFromClaims } from "../../src/lib/command-center/auth/session-user.ts";
import { signInErrorMessage } from "../../src/lib/command-center/auth/signin-errors.ts";
import { readAuthSettings, userIdForEmail } from "../../src/lib/command-center/auth/auth-config.ts";
import { createUserDirectory, type UserDirectory, type UserRecord } from "../../src/lib/command-center/auth/users.ts";
import { handleMeGet, type AccountContext } from "../../src/lib/command-center/auth/account-handlers.ts";

const G = "kv-independent-signin";
const QUOTA = new Error('ERR This database has reached current Fixed plan limits. Please upgrade manually or enable auto upgrade on Upstash Console, command was: ["smembers","daily-command:invites:v1"]');
const settings = readAuthSettings({ AUTH_ENABLED: "true", NEXTAUTH_SECRET: "s".repeat(32), AUTH_DEV_LOGIN: "true", AUTH_ADMIN_EMAILS: "lead@acme.com", AUTH_ALLOWED_EMAILS: "dev@acme.com", AUTH_ALLOWED_DOMAINS: "corp.com", NODE_ENV: "test" });
const NOW = new Date("2026-11-30T10:00:00.000Z");

// ---- quota detection + breaker
ok(G, isKvQuotaError(QUOTA) && isKvQuotaError(new Error("ERR max daily request limit exceeded")) && isKvQuotaError(new Error("bandwidth limit reached")), "Upstash quota messages are recognised");
ok(G, !isKvQuotaError(new Error("fetch failed")) && !isKvQuotaError("x"), "other errors are not quota errors");
{
  let t = 1_000;
  const breaker = createKvBreaker({ now: () => t, quotaCooldownMs: 300_000, errorCooldownMs: 20_000 });
  let calls = 0;
  const failing = async () => { calls++; throw QUOTA; };
  let threw = false;
  try { await breaker.run(failing); } catch { threw = true; }
  ok(G, threw && breaker.isOpen() && breaker.state().reason === "quota" && calls === 1, "a quota error trips the breaker");
  let fast = false;
  try { await breaker.run(failing); } catch (e) { fast = e instanceof KvUnavailableError; }
  ok(G, fast && calls === 1, "while open, calls fail fast and never reach KV (no more bandwidth burned)");
  t += 299_000;
  ok(G, breaker.isOpen(), "still open before the cooldown ends");
  t += 2_000;
  ok(G, !breaker.isOpen(), "closed after the cooldown");
  ok(G, (await breaker.run(async () => "fine")) === "fine" && !breaker.isOpen(), "a success keeps it closed");
  try { await breaker.run(async () => { throw new Error("fetch failed"); }); } catch { /* */ }
  ok(G, breaker.isOpen() && breaker.state().reason === "error" && breaker.state().retryAt! - t === 20_000, "a generic failure trips it for the shorter cooldown");
}
{
  const inner = createInMemoryKv();
  await inner.set("a", { n: 1 });
  const breaker = createKvBreaker();
  const kv = withKvBreaker(inner, breaker);
  ok(G, JSON.stringify(await kv.get("a")) === '{"n":1}' && (await kv.smembers("s")).length === 0, "a healthy KV passes through unchanged");
  const broken = withKvBreaker({ ...inner, get: async () => { throw QUOTA; } } as never, createKvBreaker());
  let msg = "";
  try { await broken.get("a"); } catch (e) { msg = String((e as Error).message); }
  ok(G, /quota|limit/i.test(msg), "the original error still surfaces on the tripping call");
}

// ---- sign-in gate
const downDir: Pick<UserDirectory, "signIn"> = { signIn: async () => { throw QUOTA; } };
const hangDir: Pick<UserDirectory, "signIn"> = { signIn: () => new Promise(() => undefined) };
const upDir = createUserDirectory(createInMemoryKv());
for (const [label, email] of [["admin", "lead@acme.com"], ["listed email", "dev@acme.com"], ["listed domain", "anyone@corp.com"]] as const) {
  const r = await gateSignIn({ email, name: "N", settings, directory: downDir, now: NOW });
  ok(G, r.ok === true && r.degraded === true, `${label}: signs in while KV is over quota`);
}
ok(G, (await gateSignIn({ email: "lead@acme.com", name: "N", settings, directory: hangDir, now: NOW, timeoutMs: 30 })).ok === true, "a hanging KV times out and an env-listed person still gets in");
const stranger = await gateSignIn({ email: "invited@else.com", name: "N", settings, directory: downDir, now: NOW });
ok(G, stranger.ok === false && stranger.error === "DirectoryUnavailable", "an invite-only person is refused with DirectoryUnavailable (fail closed, clear reason)");
const nobody = await gateSignIn({ email: "x@evil.com", name: "N", settings, directory: upDir, now: NOW });
ok(G, nobody.ok === false && nobody.error === "AccessDenied", "KV up: a stranger is AccessDenied as before");
await upDir.addInvite("invited@else.com");
ok(G, (await gateSignIn({ email: "invited@else.com", name: "N", settings, directory: upDir, now: NOW })).ok === true, "KV up: an invited person signs in as before");
await upDir.signIn("dev@acme.com", "Dev", settings, NOW);
await upDir.adminUpdate(userIdForEmail("dev@acme.com"), { disabled: true }, settings);
const dis = await gateSignIn({ email: "dev@acme.com", name: "Dev", settings, directory: upDir, now: NOW });
ok(G, dis.ok === false && dis.error === "Disabled", "KV up: a disabled member is still refused");
ok(G, (await gateSignIn({ email: "dev@acme.com", name: "N", settings, directory: null, now: NOW })).ok === true && (await gateSignIn({ email: "x@evil.com", name: "N", settings, directory: null, now: NOW })).ok === false, "no directory at all: env-listed in, others out");

// ---- session user from claims
const leadClaims = { uid: userIdForEmail("lead@acme.com"), email: "lead@acme.com", name: "Lead" };
const fromClaims = userFromClaims(leadClaims, settings)!;
ok(G, fromClaims.role === "admin" && fromClaims.canWriteJira === true && fromClaims.disabled === false && fromClaims.uid === leadClaims.uid, "an env admin's claims make an admin user");
ok(G, userFromClaims({ uid: userIdForEmail("dev@acme.com"), email: "dev@acme.com" }, settings)!.role === "member", "an env-listed member is a member");
ok(G, userFromClaims({ uid: userIdForEmail("x@evil.com"), email: "x@evil.com" }, settings) === null, "an email that is not env-listed gets no claims user");
ok(G, userFromClaims({ uid: "u_" + "0".repeat(24), email: "lead@acme.com" }, settings) === null, "a uid that does not match the email is refused");
ok(G, userFromClaims({ email: "lead@acme.com" }, settings) === null, "no uid -> null");
const rec: UserRecord = { uid: leadClaims.uid, email: "lead@acme.com", role: "admin", canWriteJira: false, disabled: true, createdAt: NOW.toISOString() };
const withRecord = await resolveSessionUser({ claims: leadClaims, settings, getUser: async () => rec });
ok(G, withRecord.user === rec && withRecord.degraded === false, "KV up: the stored record (incl. disabled) wins");
const down = await resolveSessionUser({ claims: leadClaims, settings, getUser: async () => { throw QUOTA; } });
ok(G, down.user?.email === "lead@acme.com" && down.degraded === true, "KV down: the signed token is enough for an env-listed person");
const downStranger = await resolveSessionUser({ claims: { uid: userIdForEmail("invited@else.com"), email: "invited@else.com" }, settings, getUser: async () => { throw QUOTA; } });
ok(G, downStranger.user === null, "KV down: a person who is only in the invite list is not let through");
const noRecord = await resolveSessionUser({ claims: leadClaims, settings, getUser: async () => null });
ok(G, noRecord.user?.email === "lead@acme.com" && noRecord.degraded === false, "no record yet (signed in during an outage): claims user, then the record appears on the next sign-in");

// ---- /me degrades instead of 500
const brokenDir = { getProfile: async () => { throw QUOTA; } } as unknown as UserDirectory;
const ctx: AccountContext = { user: fromClaims, directory: brokenDir, env: {}, settings, key: null, now: () => NOW };
const me = await handleMeGet(ctx);
const body = me.body as { ok: boolean; degraded?: boolean; profile?: { jira: { mode: string } }; user?: { email: string } };
ok(G, me.status === 200 && body.ok && body.degraded === true && body.profile?.jira.mode === "none" && body.user?.email === "lead@acme.com", "/me answers 200 with a default profile and degraded:true when KV is down");

// ---- messages
ok(G, /quota|storage/i.test(signInErrorMessage(QUOTA.message)) && !/upstash/i.test(signInErrorMessage(QUOTA.message)), "a raw quota error shows a plain message without provider internals");
ok(G, /temporarily/i.test(signInErrorMessage("DirectoryUnavailable")) && /isn't allowed/i.test(signInErrorMessage("AccessDenied")), "known codes keep clear messages");
ok(G, /failed/i.test(signInErrorMessage("SomethingElse")), "unknown codes keep the generic one");

// ---- wiring (static)
const auth = fs.readFileSync("src/lib/server/auth.ts", "utf8");
ok(G, /gateSignIn\(/.test(auth) && /resolveSessionUser\(/.test(auth), "auth.ts uses the gate and the claims-based session user");
const kvClient = fs.readFileSync("src/lib/server/kv-client.ts", "utf8");
ok(G, /withKvBreaker\(/.test(kvClient) && /export const kvBreaker/.test(kvClient), "kv-client wraps the client with the breaker");
const stateRoute = fs.readFileSync("src/app/api/command-center/state/route.ts", "utf8");
ok(G, /kvBreaker\.isOpen\(\)/.test(stateRoute), "state routes answer 503 kv-unavailable while the breaker is open");
const page = fs.readFileSync("src/app/signin/page.tsx", "utf8");
ok(G, /signInErrorMessage\(/.test(page), "the sign-in page uses signInErrorMessage");
const gate = fs.readFileSync("src/components/command-center/AuthGate.tsx", "utf8");
ok(G, /data-kv-degraded/.test(gate), "AuthGate shows a banner when degraded");
const sync = fs.readFileSync("src/app/api/command-center/jira/sync/route.ts", "utf8");
ok(G, /kvBreaker\.isOpen\(\)/.test(sync), "the cron GET skips quietly (200) while KV is unavailable");
