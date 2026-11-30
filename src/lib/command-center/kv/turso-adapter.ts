// V2.55 — KvLike over Turso (libSQL), written against the minimal LibsqlLike interface (the subset of @libsql/client this
// uses) so it is tested offline against a real in-memory libSQL database and ONLY src/lib/server/kv-client.ts ever opens a
// connection. Same semantics the stores already rely on from Redis: JSON values (a string pushed to a list comes back as a
// string), Redis list index rules, SET clears a TTL, EXPIRE on a missing key is a no-op, an expired key reads as absent
// (expiry is lazy; purgeExpired() removes the rows).
//
// Schema (created on first use):
//   kv(key PK, value JSON text, updated_at)         plain values
//   kv_list(seq AUTOINCREMENT, key, value)          lists, oldest first
//   kv_set(key, member)                             sets
//   kv_expiry(key PK, expires_at ms)                TTLs for any of the three

import type { InArgs, ResultSet } from "@libsql/client";
import type { KvLike } from "./kv";

type Stmt = string | { sql: string; args?: InArgs };
export interface LibsqlLike {
  execute(stmt: Stmt): Promise<ResultSet>;
  batch(stmts: Stmt[], mode?: "write" | "read" | "deferred"): Promise<ResultSet[]>;
}

const SCHEMA: string[] = [
  "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS kv_list (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, value TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS kv_list_key ON kv_list (key, seq)",
  "CREATE TABLE IF NOT EXISTS kv_set (key TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (key, member))",
  "CREATE TABLE IF NOT EXISTS kv_expiry (key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)",
];

const json = (v: unknown): string => JSON.stringify(v ?? null);
const parse = <T>(raw: unknown): T => JSON.parse(String(raw)) as T;
const CHUNK = 400;

/** Redis list index → [start, end] inclusive over `len` items (negative counts from the end). */
function range(len: number, start: number, stop: number): [number, number] {
  const s = start < 0 ? Math.max(0, len + start) : Math.min(start, len);
  const e = stop < 0 ? len + stop : Math.min(stop, len - 1);
  return [s, e];
}

export function kvFromLibsql(client: LibsqlLike, opts: { now?: () => number } = {}): KvLike {
  const now = opts.now ?? Date.now;
  let ready: Promise<void> | null = null;
  const init = () => (ready ??= client.batch(SCHEMA, "write").then(() => undefined).catch((e) => { ready = null; throw e; }));
  const exec = async (stmt: Stmt) => { await init(); return client.execute(stmt); };
  const batch = async (stmts: Stmt[]) => { await init(); return client.batch(stmts, "write"); };
  const live = (table: string) => `NOT EXISTS (SELECT 1 FROM kv_expiry e WHERE e.key = ${table}.key AND e.expires_at <= ?)`;
  /** Statements that drop `key`'s rows when its TTL has passed, so a write starts a fresh key (Redis semantics). */
  const dropIfExpired = (key: string): Stmt[] => {
    const t = now();
    return [
      { sql: "DELETE FROM kv WHERE key = ? AND EXISTS (SELECT 1 FROM kv_expiry WHERE key = ? AND expires_at <= ?)", args: [key, key, t] },
      { sql: "DELETE FROM kv_list WHERE key = ? AND EXISTS (SELECT 1 FROM kv_expiry WHERE key = ? AND expires_at <= ?)", args: [key, key, t] },
      { sql: "DELETE FROM kv_set WHERE key = ? AND EXISTS (SELECT 1 FROM kv_expiry WHERE key = ? AND expires_at <= ?)", args: [key, key, t] },
      { sql: "DELETE FROM kv_expiry WHERE key = ? AND expires_at <= ?", args: [key, t] },
    ];
  };
  const count = async (key: string): Promise<number> => {
    const r = await exec({ sql: `SELECT COUNT(*) AS n FROM kv_list WHERE key = ? AND ${live("kv_list")}`, args: [key, now()] });
    return Number(r.rows[0]?.n ?? 0);
  };

  return {
    async get<T = unknown>(key: string) {
      const r = await exec({ sql: `SELECT value FROM kv WHERE key = ? AND ${live("kv")}`, args: [key, now()] });
      return r.rows.length ? parse<T>(r.rows[0].value) : null;
    },
    async set(key, value) {
      await batch([
        { sql: "INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", args: [key, json(value), now()] },
        { sql: "DELETE FROM kv_expiry WHERE key = ?", args: [key] },
      ]);
    },
    async del(key) {
      await batch([
        { sql: "DELETE FROM kv WHERE key = ?", args: [key] },
        { sql: "DELETE FROM kv_list WHERE key = ?", args: [key] },
        { sql: "DELETE FROM kv_set WHERE key = ?", args: [key] },
        { sql: "DELETE FROM kv_expiry WHERE key = ?", args: [key] },
      ]);
    },
    async rpush(key, ...values) {
      if (values.length === 0) return;
      await batch([...dropIfExpired(key), ...values.map((v) => ({ sql: "INSERT INTO kv_list (key, value) VALUES (?, ?)", args: [key, json(v)] }))]);
    },
    async lrange<T = unknown>(key: string, start: number, stop: number) {
      const t = now();
      const base = `FROM kv_list WHERE key = ? AND ${live("kv_list")}`;
      let rows: ResultSet["rows"];
      if (start < 0 && stop === -1) {
        rows = (await exec({ sql: `SELECT value FROM (SELECT seq, value ${base} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`, args: [key, t, -start] })).rows;
      } else if (start >= 0 && stop >= 0) {
        if (stop < start) return [];
        rows = (await exec({ sql: `SELECT value ${base} ORDER BY seq ASC LIMIT ? OFFSET ?`, args: [key, t, stop - start + 1, start] })).rows;
      } else if (start >= 0 && stop === -1) {
        rows = (await exec({ sql: `SELECT value ${base} ORDER BY seq ASC LIMIT -1 OFFSET ?`, args: [key, t, start] })).rows;
      } else {
        const n = await count(key);
        const [s, e] = range(n, start, stop);
        if (e < s) return [];
        rows = (await exec({ sql: `SELECT value ${base} ORDER BY seq ASC LIMIT ? OFFSET ?`, args: [key, t, e - s + 1, s] })).rows;
      }
      return rows.map((r) => parse<T>(r.value));
    },
    async ltrim(key, start, stop) {
      const n = await count(key);
      if (n === 0) return;
      const [s, e] = range(n, start, stop);
      if (e < s) {
        await exec({ sql: "DELETE FROM kv_list WHERE key = ?", args: [key] });
        return;
      }
      if (s === 0 && e >= n - 1) return;
      await exec({ sql: "DELETE FROM kv_list WHERE key = ? AND seq NOT IN (SELECT seq FROM kv_list WHERE key = ? ORDER BY seq ASC LIMIT ? OFFSET ?)", args: [key, key, e - s + 1, s] });
    },
    async expire(key, seconds) {
      await batch([
        { sql: "DELETE FROM kv_expiry WHERE key = ?", args: [key] },
        { sql: "INSERT INTO kv_expiry (key, expires_at) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM kv WHERE key = ?) OR EXISTS (SELECT 1 FROM kv_list WHERE key = ?) OR EXISTS (SELECT 1 FROM kv_set WHERE key = ?)", args: [key, now() + seconds * 1000, key, key, key] },
      ]);
    },
    async sadd(key, member) {
      await batch([...dropIfExpired(key), { sql: "INSERT OR IGNORE INTO kv_set (key, member) VALUES (?, ?)", args: [key, member] }]);
    },
    async srem(key, member) {
      await exec({ sql: "DELETE FROM kv_set WHERE key = ? AND member = ?", args: [key, member] });
    },
    async smembers(key) {
      const r = await exec({ sql: `SELECT member FROM kv_set WHERE key = ? AND ${live("kv_set")}`, args: [key, now()] });
      return r.rows.map((x) => String(x.member));
    },
    async mget<T = unknown>(keys: string[]) {
      const out = new Map<string, T>();
      for (let i = 0; i < keys.length; i += CHUNK) {
        const part = keys.slice(i, i + CHUNK);
        const r = await exec({ sql: `SELECT key, value FROM kv WHERE key IN (${part.map(() => "?").join(",")}) AND ${live("kv")}`, args: [...part, now()] });
        for (const row of r.rows) out.set(String(row.key), parse<T>(row.value));
      }
      return keys.map((k) => (out.has(k) ? (out.get(k) as T) : null));
    },
    async purgeExpired() {
      const t = now();
      const due = "(SELECT key FROM kv_expiry WHERE expires_at <= ?)";
      const res = await batch([
        { sql: `DELETE FROM kv WHERE key IN ${due}`, args: [t] },
        { sql: `DELETE FROM kv_list WHERE key IN ${due}`, args: [t] },
        { sql: `DELETE FROM kv_set WHERE key IN ${due}`, args: [t] },
        { sql: "DELETE FROM kv_expiry WHERE expires_at <= ?", args: [t] },
        { sql: "DELETE FROM kv_expiry WHERE NOT EXISTS (SELECT 1 FROM kv WHERE kv.key = kv_expiry.key) AND NOT EXISTS (SELECT 1 FROM kv_list WHERE kv_list.key = kv_expiry.key) AND NOT EXISTS (SELECT 1 FROM kv_set WHERE kv_set.key = kv_expiry.key)" },
      ]);
      return res.slice(0, 3).reduce((n, r) => n + r.rowsAffected, 0);
    },
  };
}
