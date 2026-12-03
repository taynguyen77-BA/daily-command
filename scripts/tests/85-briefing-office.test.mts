// O1 — Office read access: read-only token, one-origin CORS, text-free view (offline; pure module + route wiring checked by source).
import fs from "node:fs";
import { ok } from "./harness.mts";
import { officeCorsHeaders, officeOrigin, officeReadAccess, toOfficeView } from "../../src/lib/command-center/briefing-office";
import { asBriefingPrefs, type BriefingRecord } from "../../src/lib/command-center/briefing";

const TOKEN = "t".repeat(48);
const bearer = (t: string) => `Bearer ${t}`;
const record: BriefingRecord = {
  prefs: asBriefingPrefs({ enabled: true }),
  snapshot: { builtAt: "2026-11-05T00:30:00.000Z", nba: [{ key: "A-1", headline: "Reply to Linh about the wording" }], slipHigh: [{ key: "S-1", reason: "older than every comparable ticket" }], awaiting: [{ key: "M-1", ageBusinessDays: 3 }] },
  links: { "A-1": { title: "Reminder email", url: "https://jira.example.com/browse/A-1" } },
  lastSentOn: "2026-11-04",
};

{
  const g = "O1 token";
  const env = { BRIEFING_READ_TOKEN: TOKEN };
  ok(g, officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env }).kind === "allow", "valid token + view=office is allowed");
  const a = officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env });
  ok(g, a.kind === "allow" && a.uid === undefined, "sign-in off: no uid (global record, as today)");
  const noView = officeReadAccess({ authorization: bearer(TOKEN), viewOffice: false, env });
  ok(g, noView.kind === "deny" && noView.status === 403, "valid token without view=office -> 403");
  ok(g, officeReadAccess({ authorization: bearer("x".repeat(48)), viewOffice: true, env }).kind === "none", "wrong token is not a read-token request (normal auth decides)");
  ok(g, officeReadAccess({ authorization: null, viewOffice: true, env }).kind === "none", "no header -> none");
  ok(g, officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env: {} }).kind === "none", "env unset: the token path is closed");
  ok(g, officeReadAccess({ authorization: bearer(""), viewOffice: true, env: { BRIEFING_READ_TOKEN: "   " } }).kind === "none", "blank env: closed");
  ok(g, officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env: { BRIEFING_READ_TOKEN: ` ${TOKEN}\n` } }).kind === "allow", "env trimmed like the other secrets");
  const on = { ...env, AUTH_ENABLED: "true" };
  const noUid = officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env: on });
  ok(g, noUid.kind === "deny" && noUid.status === 401, "sign-in on without BRIEFING_READ_UID -> 401 (a bare token has no member)");
  const withUid = officeReadAccess({ authorization: bearer(TOKEN), viewOffice: true, env: { ...on, BRIEFING_READ_UID: "u_abc" } });
  ok(g, withUid.kind === "allow" && withUid.uid === "u_abc", "sign-in on: the token reads only BRIEFING_READ_UID's record");
  ok(g, officeReadAccess({ authorization: bearer("app-state"), viewOffice: true, env: { ...env, APP_STATE_SECRET: "app-state" } }).kind === "none", "APP_STATE_SECRET is not a read token (unchanged path)");
}

{
  const g = "O1 CORS";
  const env = { OFFICE_ORIGIN: "https://office.example.com/" };
  ok(g, officeOrigin(env) === "https://office.example.com", "trailing slash normalised");
  const h = officeCorsHeaders("https://office.example.com", env);
  ok(g, h["Access-Control-Allow-Origin"] === "https://office.example.com" && h["Access-Control-Allow-Methods"] === "GET, OPTIONS" && h["Access-Control-Allow-Headers"] === "Authorization" && h["Access-Control-Max-Age"] === "600" && h.Vary === "Origin", "exact origin gets the exact headers");
  ok(g, !Object.keys(h).some((k) => /credentials/i.test(k)), "never Access-Control-Allow-Credentials");
  ok(g, Object.keys(officeCorsHeaders("https://evil.example.com", env)).length === 0, "another origin: no CORS headers");
  ok(g, Object.keys(officeCorsHeaders("https://office.example.com.evil.com", env)).length === 0 && Object.keys(officeCorsHeaders("http://office.example.com", env)).length === 0, "prefix and scheme tricks: no CORS headers");
  ok(g, Object.keys(officeCorsHeaders(null, env)).length === 0, "no Origin header: none");
  ok(g, Object.keys(officeCorsHeaders("https://office.example.com", {})).length === 0, "OFFICE_ORIGIN unset: none");
  ok(g, officeOrigin({ OFFICE_ORIGIN: "*" }) === undefined && officeOrigin({ OFFICE_ORIGIN: "https://o.example.com/path" }) === undefined && officeOrigin({ OFFICE_ORIGIN: "javascript:alert(1)" }) === undefined, "wildcard, path and non-http origins are refused");
}

{
  const g = "O1 view";
  const v = toOfficeView(record, true);
  ok(g, JSON.stringify(Object.keys(v).sort()) === JSON.stringify(["awaiting", "builtAt", "kvConfigured", "nba", "ok", "slipHigh"]), "exactly the agreed key set");
  ok(g, JSON.stringify(v.nba) === '[{"key":"A-1"}]' && JSON.stringify(v.slipHigh) === '[{"key":"S-1"}]' && JSON.stringify(v.awaiting) === '[{"key":"M-1","ageBusinessDays":3}]', "keys and ages only");
  const text = JSON.stringify(v);
  ok(g, !/headline|reason|links|prefs|lastSentOn|jira\.example|Linh|wording|comparable/.test(text), "no headline, reason, link, pref or sent-day anywhere in the body");
  ok(g, JSON.stringify(toOfficeView(record, false)) === '{"ok":true,"kvConfigured":false}', "KV off -> kvConfigured:false only");
  ok(g, JSON.stringify(toOfficeView(null, true)) === '{"ok":true,"kvConfigured":true,"builtAt":null}', "no snapshot -> builtAt:null");
  ok(g, JSON.stringify(toOfficeView({ prefs: record.prefs }, true)) === '{"ok":true,"kvConfigured":true,"builtAt":null}', "record without snapshot -> builtAt:null");
  const big: BriefingRecord = { ...record, snapshot: { builtAt: "2026-11-05T00:30:00.000Z", nba: Array.from({ length: 9 }, (_, i) => ({ key: `N-${i}`, headline: "h" })), slipHigh: Array.from({ length: 40 }, (_, i) => ({ key: `S-${i}`, reason: "r" })), awaiting: Array.from({ length: 40 }, (_, i) => ({ key: `M-${i}`, ageBusinessDays: i })) } };
  const b = toOfficeView(big, true);
  ok(g, b.nba?.length === 3 && b.slipHigh?.length === 30 && b.awaiting?.length === 30, "caps 3 / 30 / 30");
}

{
  const g = "O1 route";
  const route = fs.readFileSync("src/app/api/command-center/briefing/route.ts", "utf8");
  ok(g, /export async function OPTIONS/.test(route) && /status: 204/.test(route), "OPTIONS answers 204 with no body");
  ok(g, !/Allow-Credentials/i.test(route) && !/Allow-Credentials/i.test(fs.readFileSync("src/lib/command-center/briefing-office.ts", "utf8")), "no credentials header anywhere");
  ok(g, route.indexOf("officeReadAccess(") < route.indexOf("mirrorWho(req)"), "the read token is checked before mirrorWho");
  const post = route.slice(route.indexOf("export async function POST"));
  ok(g, !/officeReadAccess|officeCorsHeaders|BRIEFING_READ_TOKEN/.test(post), "POST is untouched: no read token, no CORS");
  const grep = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? grep(`${dir}/${d.name}`) : /\.(ts|tsx)$/.test(d.name) && fs.readFileSync(`${dir}/${d.name}`, "utf8").includes("BRIEFING_READ_TOKEN") ? [`${dir}/${d.name}`] : []));
  ok(g, JSON.stringify(grep("src")) === JSON.stringify(["src/lib/command-center/briefing-office.ts"]), "BRIEFING_READ_TOKEN is read in exactly one module");
}
