import 'server-only';
import { connect } from '@gizmodata/hardcharger';
import { hardchargerUrl, readDatabaseConfig } from './runtime-config.mjs';
import { normalizeRows } from './sample-queries.mjs';

// One connection (one Hardcharger session) per unit of work, always closed, so concurrent requests never share a
// session. The settings and password are read from the mounted files for every new connection: when GizmoData
// Cloud replaces the password (Reset database credentials), the next connection uses the new one.
//
// The session starts in the app environment's own schema (database.json "catalog" and "schema").
/**
 * @template T
 * @param {(conn: import('@gizmodata/hardcharger').Connection, database: ReturnType<typeof readDatabaseConfig>) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withConnection(work) {
  const database = readDatabaseConfig();
  const conn = await connect({
    url: hardchargerUrl(database),
    username: database.username,
    password: database.password,
    catalog: database.catalog,
    schema: database.schema,
  });
  try {
    return await work(conn, database);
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
 * An Arrow Table's rows as plain objects, BIGINT as decimal text.
 * @param {import('apache-arrow').Table} table
 * @returns {Record<string, unknown>[]}
 */
export function rowsOf(table) {
  return normalizeRows(table.toArray().map(row => row.toJSON()));
}
