// V2.55 — copy the app's data from Upstash to Turso.
//
//   UPSTASH:  KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
//   TURSO:    TURSO_DATABASE_URL + TURSO_AUTH_TOKEN
//
//   npx tsx scripts/kv-migrate-to-turso.mts --dry-run    # counts what would be copied, writes nothing
//   npx tsx scripts/kv-migrate-to-turso.mts              # copies, then verifies
//   npx tsx scripts/kv-migrate-to-turso.mts --skip-existing   # never overwrites a key Turso already has (use this if Turso has been in use)
//
// Reads only keys starting with "daily-command:". Safe to re-run. Upstash must be readable (reads count towards its
// bandwidth). Afterwards set KV_BACKEND=turso on the deployment and redeploy; remove it to switch back (nothing is deleted
// from Upstash). Run it from your own machine with the variables exported — never commit them.

import { Redis } from "@upstash/redis";
import { createClient } from "@libsql/client";
import { resolveKvCredentials, resolveTursoCredentials } from "../src/lib/command-center/kv/kv-credentials.ts";
import { kvFromLibsql, type LibsqlLike } from "../src/lib/command-center/kv/turso-adapter.ts";
import { migrateKv, type MigrationSource } from "../src/lib/command-center/kv/migrate.ts";

const dryRun = process.argv.includes("--dry-run");
const skipExisting = process.argv.includes("--skip-existing");
const up = resolveKvCredentials(process.env);
const tu = resolveTursoCredentials(process.env);
if (!up) {
  console.error("Missing Upstash credentials (KV_REST_API_URL + KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).");
  process.exit(2);
}
if (!tu && !dryRun) {
  console.error("Missing Turso credentials (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN).");
  process.exit(2);
}

const redis = new Redis({ url: up.url, token: up.token });
const source: MigrationSource = {
  async scan(prefix) {
    const keys: string[] = [];
    let cursor: string | number = 0;
    do {
      const [next, batch]: [string | number, string[]] = await redis.scan(cursor, { match: `${prefix}*`, count: 500 });
      keys.push(...batch);
      cursor = next;
    } while (String(cursor) !== "0");
    return Array.from(new Set(keys));
  },
  type: (k) => redis.type(k),
  get: (k) => redis.get(k),
  lrange: (k, s, e) => redis.lrange(k, s, e),
  smembers: (k) => redis.smembers(k),
  ttl: (k) => redis.ttl(k),
};
const target = kvFromLibsql((tu ? createClient({ url: tu.url, authToken: tu.authToken }) : createClient({ url: "file::memory:" })) as unknown as LibsqlLike);

const result = await migrateKv(source, target, { dryRun, skipExisting, log: (l) => console.log(l) });
if (result.skippedExisting) console.log(`kept (already in Turso): ${result.skippedExisting}`);
console.log(`\n${dryRun ? "DRY RUN — nothing written. " : ""}copied: ${result.copied.string} values, ${result.copied.list} lists, ${result.copied.set} sets`);
if (result.skipped.length) console.log(`skipped (unsupported type): ${result.skipped.map((s) => `${s.key} [${s.type}]`).join(", ")}`);
if (result.failed.length) console.log(`FAILED: ${result.failed.map((f) => `${f.key} (${f.error})`).join("; ")}`);
if (!dryRun) console.log(result.verified ? "verified: counts and values match." : "NOT verified — fix the failures above and re-run (it is safe to repeat).");
process.exit(result.failed.length === 0 && (dryRun || result.verified) ? 0 : 1);
