import 'server-only';
import { createHash } from 'node:crypto';
import { connect } from '@gizmodata/hardcharger';
import { createOpener } from './connection-open.mjs';
import { createPool, STALE_CONNECTION_CODES } from './connection-pool.mjs';
import { observePoolWait, timeDbWork } from './metrics.mjs';
import { connectOptions, readDatabaseConfig } from './runtime-config.mjs';
import { normalizeRows } from './sample-queries.mjs';

// One connection (one Hardcharger session) per unit of work at a time, never shared by concurrent requests, taken from
// a small per-pod pool (lib/connection-pool.mjs): up to 4 kept open between requests, each closed after 60 s unused,
// with no traffic of any kind while idle (an open, idle session doesn't keep a cluster from idle-stopping: that
// counts statements). The settings and password are read from the mounted files for every unit of work, and a
// connection is reused only with exactly the settings and password it was opened with: when GizmoData Cloud
// replaces the password (Reset database credentials), the next unit of work closes the old idle connections and
// opens a new one with the new password.
//
// The session starts in the app environment's own schema (database.json "catalog" and "schema").
//
// A stopped cluster with auto-resume answers the first sign-in with server_resuming while it starts, which can take
// minutes. The client would wait that out (resumeTimeout, 600 s by default) and leave the page blank; this app's
// connections use resumeTimeout READ_RESUME_TIMEOUT_S (0) to fail at once instead, so pages show "waking up" and
// retry (lib/database-errors.mjs). The sign-in has started the cluster either way.
export const READ_RESUME_TIMEOUT_S = 0;
export const POOL_MAX_IDLE = 4;
export const POOL_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_CLOSE_MS = 2000;
// A connect (discovery, and the sign-in on a running cluster) that takes longer fails as "waking" instead of
// holding the page; a stopped cluster's stand-in is detected at once (lib/connection-open.mjs).
export const CONNECT_TIMEOUT_MS = 3000;
const OPENER = Symbol.for('gizmodata.app.hardcharger-opener');
const opener = (globalThis[OPENER] ??= createOpener({ connect, connectTimeoutMs: CONNECT_TIMEOUT_MS }));

// One pool per server process. Next.js can load this module more than once (per route bundle), so it lives on
// globalThis, as does the shutdown hook.
const POOL = Symbol.for('gizmodata.app.hardcharger-pool');
const pool = (globalThis[POOL] ??= (() => {
  const created = createPool({ maxIdle: POOL_MAX_IDLE, idleTimeoutMs: POOL_IDLE_TIMEOUT_MS });
  // Close the idle sessions when the pod is told to stop. Next.js's own SIGTERM handler drains the HTTP server and
  // then calls process.exit(), which would cut the closes off mid-request, so that exit waits for them, for at most
  // SHUTDOWN_CLOSE_MS. A session that still isn't closed ends with the server's own session idle timeout.
  process.once('SIGTERM', () => {
    const closing = Promise.race([created.closeAll(), new Promise(resolve => setTimeout(resolve, SHUTDOWN_CLOSE_MS).unref())]);
    const exit = process.exit.bind(process);
    process.exit = /** @type {typeof process.exit} */ (code => { closing.finally(() => exit(code)); });
  });
  return created;
})());

/** The pool's counters, for tests and diagnostics: { idle, opened, reused, closed, discarded }. */
export function poolStats() {
  return pool.stats();
}

// Everything the connection is opened with, the password included, hashed: never logged or kept in clear.
function poolKey(options) {
  return createHash('sha256').update(JSON.stringify(options)).digest('hex');
}

/**
 * @template T
 * @param {(conn: import('@gizmodata/hardcharger').Connection, database: ReturnType<typeof readDatabaseConfig>, timing: { connectMs: number, pooled: boolean }) => Promise<T>} work
 * @param {{ idempotent?: boolean }} [options] idempotent: the work may run again after a dead pooled connection
 *   failed with no HTTP answer (client_transport_error), when the server may or may not have run it. Reads only.
 * @returns {Promise<T>}
 */
export async function withConnection(work, { idempotent = false } = {}) {
  const database = readDatabaseConfig();
  // Over TLS the server's certificate is verified, against database.json's tls_server_name when it has one.
  const options = { ...connectOptions(database), resumeTimeout: READ_RESUME_TIMEOUT_S };
  const key = poolKey(options);
  // Metrics (lib/metrics.mjs): the whole unit of work by outcome, and the time to get each connection (0 for a
  // pooled one, the open's time otherwise, failed opens included). Recording changes nothing about the work.
  return timeDbWork(() => pool.run({
    key,
    open: async () => {
      const started = performance.now();
      try {
        return await opener.open(key, options);
      } finally {
        observePoolWait(performance.now() - started);
      }
    },
    work: (conn, timing) => {
      if (timing.pooled) observePoolWait(0);
      return work(conn, database, timing);
    },
    retryCodes: idempotent ? [...STALE_CONNECTION_CODES, 'client_transport_error'] : STALE_CONNECTION_CODES,
  }));
}

/**
 * Run one read-only statement and return its rows as plain objects.
 * @param {string} sql
 * @param {(string | number | boolean | null)[]} [binds]
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function queryRows(sql, binds = []) {
  return (await timedQueryRows(sql, binds)).rows;
}

/**
 * queryRows, timed: for pages. The times are measured here, around the driver's calls, in milliseconds: connectMs
 * for connect() (discovery and sign-in; 0 with `pooled` when an open connection was reused; on a stopped cluster
 * the sign-in moves into the first statement), queryMs for running the statement and reading its rows, totalMs for
 * both (closing or pooling the connection is not counted).
 * @param {string} sql
 * @param {(string | number | boolean | null)[]} [binds]
 * @returns {Promise<{ rows: Record<string, unknown>[], timing: import('./query-stats.mjs').QueryTiming }>}
 */
export async function timedQueryRows(sql, binds = []) {
  return withConnection(async (conn, _database, { connectMs, pooled }) => {
    const started = performance.now();
    const rows = rowsOf(await conn.query(sql, binds.length ? binds : undefined));
    const queryMs = performance.now() - started;
    return { rows, timing: { connectMs, pooled, queryMs, totalMs: connectMs + queryMs, rows: rows.length, queriedAt: Date.now() } };
  }, { idempotent: true });
}

/**
 * An Arrow Table's rows as plain objects, BIGINT as decimal text.
 * @param {import('apache-arrow').Table} table
 * @returns {Record<string, unknown>[]}
 */
export function rowsOf(table) {
  return normalizeRows(table.toArray().map(row => row.toJSON()));
}
