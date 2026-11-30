// The Notes page's SQL. The table lives in the app environment's own schema (database.json "schema"), which the
// app owns: it may create, alter and drop tables there. The statements name it in full (catalog.schema.notes),
// so they don't depend on where the session happens to be.
//
// The SQL sticks to what DuckDB, a DuckLake catalog and Hardcharger all accept: no sequences, no primary keys
// (DuckLake has neither), and no time-zone conversions (those need the ICU extension). The id is a UUID and the
// time is UTC, bound from the server.
import { quoteIdentifier } from './runtime-config.mjs';

export const NOTE_MAX_LENGTH = 500;
export const NOTES_SHOWN = 50;

/**
 * @param {{ catalog: string, schema: string }} database
 */
export function notesSql({ catalog, schema }) {
  const table = `${quoteIdentifier(catalog)}.${quoteIdentifier(schema)}.notes`;
  return {
    table,
    create: `CREATE TABLE IF NOT EXISTS ${table} (
  id UUID NOT NULL,
  body VARCHAR NOT NULL,
  author_email VARCHAR NOT NULL,
  author_name VARCHAR,
  created_at TIMESTAMP NOT NULL
)`,
    insert: `INSERT INTO ${table} (id, body, author_email, author_name, created_at)
VALUES (uuid(), ?, ?, ?, CAST(? AS TIMESTAMP))`,
    list: `SELECT CAST(id AS VARCHAR) AS id,
       body,
       author_email,
       author_name,
       strftime(created_at, '%Y-%m-%d %H:%M:%S') AS created_utc
FROM ${table}
ORDER BY created_at DESC
LIMIT ${NOTES_SHOWN}`,
  };
}

/**
 * A note as typed, checked: trimmed, not empty, at most NOTE_MAX_LENGTH characters.
 * @param {unknown} value
 * @returns {string}
 */
export function parseNote(value) {
  if (typeof value !== 'string') throw new Error('Write a note first.');
  const body = value.trim();
  if (!body) throw new Error('Write a note first.');
  if (body.length > NOTE_MAX_LENGTH) throw new Error(`A note may be at most ${NOTE_MAX_LENGTH} characters.`);
  return body;
}

/**
 * Now, in UTC, as DuckDB's TIMESTAMP text ("2026-11-30 17:59:01.123").
 * @param {Date} [now]
 */
export function utcTimestamp(now = new Date()) {
  return now.toISOString().replace('T', ' ').replace('Z', '');
}
