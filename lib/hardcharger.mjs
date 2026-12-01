import 'server-only';
import { connect } from '@gizmodata/hardcharger';
import { connectOptions, readDatabaseConfig } from './runtime-config.mjs';
import { normalizeRows } from './sample-queries.mjs';

// One connection (one Hardcharger session) per unit of work, always closed, so concurrent requests never share a
// session. The settings and password are read from the mounted files for every new connection: when GizmoData
// Cloud replaces the password (Reset database credentials), the next connection uses the new one.
//
// The session starts in the app environment's own schema (database.json "catalog" and "schema").
//
// A stopped cluster with auto-resume answers the first sign-in with server_resuming while it starts, which can take
// minutes. The client would wait that out (resumeTimeout, 600 s by default) and leave the page blank; pages pass
// { resumeTimeout: READ_RESUME_TIMEOUT_S } to fail at once instead, show "waking up" and retry
// (lib/database-errors.mjs). The sign-in has started the cluster either way.
export const READ_RESUME_TIMEOUT_S = 0;

/**
 * @template T
 * @param {(conn: import('@gizmodata/hardcharger').Connection, database: ReturnType<typeof readDatabaseConfig>, timing: { connectMs: number }) => Promise<T>} work
 * @param {{ resumeTimeout?: number }} [options] resumeTimeout in seconds; unset keeps the client's default
 * @returns {Promise<T>}
 */
export async function withConnection(work, { resumeTimeout } = {}) {
  const database = readDatabaseConfig();
  // Over TLS the server's certificate is verified, against database.json's tls_server_name when it has one.
  const started = performance.now();
  const conn = await connect({ ...connectOptions(database), ...(resumeTimeout === undefined ? {} : { resumeTimeout }) });
  const connectMs = performance.now() - started;
  try {
    return await work(conn, database, { connectMs });
  } finally {
    await conn.close().catch(() => {});
  }
}

/**
 * Run one statement on its own connection and return its rows as plain objects.
 * @param {string} sql
 * @param {(string | number | boolean | null)[]} [binds]
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function queryRows(sql, binds = []) {
  return withConnection(async conn => rowsOf(await conn.query(sql, binds.length ? binds : undefined)));
}

/**
 * queryRows, timed and failing fast on a stopped cluster: for pages. The times are measured here, around the
 * driver's calls, in milliseconds: connectMs for connect() (discovery and sign-in; on a stopped cluster the
 * sign-in moves into the first statement), queryMs for running the statement and reading its rows, totalMs for
 * both (closing the connection is not counted).
 * @param {string} sql
 * @param {(string | number | boolean | null)[]} [binds]
 * @returns {Promise<{ rows: Record<string, unknown>[], timing: import('./query-stats.mjs').QueryTiming }>}
 */
export async function timedQueryRows(sql, binds = []) {
  return withConnection(async (conn, _database, { connectMs }) => {
    const started = performance.now();
    const rows = rowsOf(await conn.query(sql, binds.length ? binds : undefined));
    const queryMs = performance.now() - started;
    return { rows, timing: { connectMs, queryMs, totalMs: connectMs + queryMs, rows: rows.length, queriedAt: Date.now() } };
  }, { resumeTimeout: READ_RESUME_TIMEOUT_S });
}

/**
 * An Arrow Table's rows as plain objects, BIGINT as decimal text.
 * @param {import('apache-arrow').Table} table
 * @returns {Record<string, unknown>[]}
 */
export function rowsOf(table) {
  return normalizeRows(table.toArray().map(row => row.toJSON()));
}
