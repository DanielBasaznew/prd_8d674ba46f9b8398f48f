// Durable state (SQLite) and in-process keyed locks.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function openDb(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "desk.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS processed_requests (request_id TEXT PRIMARY KEY, status INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS action_ledger (key TEXT PRIMARY KEY, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, ref TEXT, rule TEXT, action TEXT, key TEXT, note TEXT);
  `);
  const q = {
    getReq: db.prepare("SELECT status, body FROM processed_requests WHERE request_id = ?"),
    putReq: db.prepare("INSERT OR IGNORE INTO processed_requests (request_id, status, body) VALUES (?, ?, ?)"),
    getAct: db.prepare("SELECT result FROM action_ledger WHERE key = ?"),
    putAct: db.prepare("INSERT OR REPLACE INTO action_ledger (key, result) VALUES (?, ?)"),
    getKv: db.prepare("SELECT v FROM kv WHERE k = ?"),
    putKv: db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)"),
    audit: db.prepare("INSERT INTO audit (at, ref, rule, action, key, note) VALUES (?, ?, ?, ?, ?, ?)"),
  };
  return {
    raw: db,
    getRequest: (id) => q.getReq.get(id) ?? null,
    putRequest: (id, status, body) => q.putReq.run(id, status, JSON.stringify(body)),
    getAction: (key) => { const r = q.getAct.get(key); return r ? JSON.parse(r.result) : undefined; },
    putAction: (key, result) => q.putAct.run(key, JSON.stringify(result ?? null)),
    get: (k) => { const r = q.getKv.get(k); return r ? JSON.parse(r.v) : undefined; },
    put: (k, v) => q.putKv.run(k, JSON.stringify(v)),
    audit: (at, ref, rule, action, key, note) => q.audit.run(String(at ?? ""), String(ref ?? ""), String(rule ?? ""), String(action ?? ""), String(key ?? ""), String(note ?? "")),
    auditRows: () => db.prepare("SELECT * FROM audit ORDER BY id").all(),
    close: () => { try { db.close(); } catch { /* already closed */ } },
  };
}

const tails = new Map();
/** Runs fn exclusively per key (FIFO). */
export async function withLock(key, fn) {
  const prev = tails.get(key) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const tail = prev.then(() => mine);
  tails.set(key, tail);
  await prev;
  try { return await fn(); } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
