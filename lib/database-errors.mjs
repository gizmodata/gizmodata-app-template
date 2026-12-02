// What a failed Hardcharger call means for the person looking at the page, decided on the driver's stable error
// `code` (and SQLSTATE), never on its message, which can hold SQL or connection details.
//
// Codes as @gizmodata/hardcharger (the Chargewire client) raises them, checked against a running server:
// - server_resuming (503): a stopped cluster with auto-resume is starting. A stopped cluster's stand-in holds the
//   sign-in for up to 25 s, then answers this. lib/connection-open.mjs doesn't wait for that: it sees the
//   stand-in's "stopped" discovery document, raises server_resuming at once, and signs in in the background.
// - client_transport_error: no HTTP answer at all (connection refused, a name that doesn't resolve, TLS failure):
//   the cluster is stopped without a stand-in, or not reachable yet.
// - connect_timeout (lib/connection-open.mjs): the server didn't answer the connect within 3 s.
// - server_draining, and client_http_error with 502/503/504 (a proxy's page): the server is going away or not
//   behind its proxy yet.
// - permission_denied (403, SQLSTATE 42501): the app's roles may not read the object.
// - sql_error with SQLSTATE 42P01 (or 3F000): no such table, schema or catalog; under access control an object the
//   app may not see reads as missing too.
// - invalid_credentials (401): the app's database password was refused (credentials being reset).
import { ConfigError } from './runtime-config.mjs';

const WAKING_CODES = new Set(['server_resuming', 'server_draining', 'client_transport_error', 'connect_timeout']);
const PROXY_UNAVAILABLE = new Set([502, 503, 504]);
const NOT_READABLE_SQLSTATES = new Set(['42501', '42P01', '3F000']);

/**
 * @param {unknown} error
 * @returns {'config' | 'waking' | 'not-readable' | 'credentials' | 'other'}
 */
export function classifyDatabaseError(error) {
  if (error instanceof ConfigError) return 'config';
  const { code, status, sqlstate } = /** @type {{ code?: unknown, status?: unknown, sqlstate?: unknown }} */ (error ?? {});
  if (typeof code !== 'string') return 'other';
  if (WAKING_CODES.has(code)) return 'waking';
  if (code === 'client_http_error' && typeof status === 'number' && PROXY_UNAVAILABLE.has(status)) return 'waking';
  if (code === 'permission_denied') return 'not-readable';
  if (code === 'sql_error' && typeof sqlstate === 'string' && NOT_READABLE_SQLSTATES.has(sqlstate)) return 'not-readable';
  if (code === 'invalid_credentials') return 'credentials';
  return 'other';
}

/**
 * A database error described without its message: the configuration problem (which names a file and field,
 * never a value), or the driver's code.
 * @param {unknown} error
 * @returns {string}
 */
export function describeDatabaseError(error) {
  if (error instanceof ConfigError) return error.message;
  const code = /** @type {{ code?: unknown }} */ (error ?? {}).code;
  return typeof code === 'string' ? `The database answered "${code}".` : 'The database could not be reached.';
}

/**
 * A failure as plain data a page can show: its kind and the safe description.
 * @param {unknown} error
 * @returns {{ kind: ReturnType<typeof classifyDatabaseError>, message: string }}
 */
export function databaseFailure(error) {
  return { kind: classifyDatabaseError(error), message: describeDatabaseError(error) };
}
