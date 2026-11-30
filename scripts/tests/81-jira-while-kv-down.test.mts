// V2.54.1 — with KV unreachable the member's Jira connection can't be read. The message must name the real cause (not
// "set JIRA_BASE_URL…"), and an env-listed ADMIN may keep syncing through the server's own Jira credentials — but only
// when the operator already opted in to shared Jira (AUTH_ALLOW_SHARED_JIRA) and set the account id.
import fs from "node:fs";
import { ok } from "./harness.mts";
import { degradedJiraConfig } from "../../src/lib/command-center/auth/connections.ts";
import { JIRA_ERROR_HELP } from "../../src/lib/command-center/jira/error-help.ts";
import type { UserRecord } from "../../src/lib/command-center/auth/users.ts";

const G = "jira-while-kv-down";
const user = (role: "admin" | "member"): UserRecord => ({ uid: "u_" + "a".repeat(24), email: "lead@acme.com", role, canWriteJira: role === "admin", disabled: false, createdAt: "2026-01-01T00:00:00.000Z" });
const ENV = { JIRA_BASE_URL: "https://acme.atlassian.net", JIRA_EMAIL: "svc@acme.com", JIRA_API_TOKEN: "tok", PERSONAL_JIRA_ACCOUNT_ID: "712020:abc-123" };

const r = degradedJiraConfig(user("admin"), ENV, true);
ok(G, r !== null && r.ok && r.mode === "shared" && r.accountId === "712020:abc-123" && r.config.email === "svc@acme.com", "admin + shared Jira allowed + server creds + account id -> the server's Jira connection");
ok(G, degradedJiraConfig(user("member"), ENV, true) === null, "a member never gets the server's credentials this way");
ok(G, degradedJiraConfig(user("admin"), ENV, false) === null, "AUTH_ALLOW_SHARED_JIRA off -> no fallback (the operator never opted in)");
ok(G, degradedJiraConfig(user("admin"), { ...ENV, JIRA_API_TOKEN: "" }, true) === null, "server Jira credentials missing -> no fallback");
ok(G, degradedJiraConfig(user("admin"), { ...ENV, PERSONAL_JIRA_ACCOUNT_ID: "" }, true) === null, "no PERSONAL_JIRA_ACCOUNT_ID -> no fallback (the account id is never guessed)");
ok(G, degradedJiraConfig(user("admin"), { ...ENV, PERSONAL_JIRA_ACCOUNT_ID: "bad id; drop" }, true) === null, "an invalid account id is refused");

ok(G, "kv-unavailable" in JIRA_ERROR_HELP && /cloud storage/i.test(JIRA_ERROR_HELP["kv-unavailable" as keyof typeof JIRA_ERROR_HELP]) && !/JIRA_BASE_URL/.test(JIRA_ERROR_HELP["kv-unavailable" as keyof typeof JIRA_ERROR_HELP]), "the help text for kv-unavailable names cloud storage, not the Jira env variables");
const auth = fs.readFileSync("src/lib/server/auth.ts", "utf8");
ok(G, /degradedJiraConfig\(/.test(auth) && /errorKind: "kv-unavailable"/.test(auth), "principalJira falls back / answers kv-unavailable");
