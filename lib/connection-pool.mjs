// A small per-pod pool of Hardcharger connections (lib/hardcharger.mjs wires it to the driver).
//
// Opening a connection (discovery, sign-in, a new server session) costs tens of milliseconds, often more than the
// query. The pool keeps up to `maxIdle` connections open between requests and hands them out again, so a request
// usually skips that cost. What it must never do is keep a cluster awake or reuse the wrong credentials:
//
// - No traffic while idle. An idle connection sends nothing: no pings, no keep-alive statements, no token renewal
//   (the driver renews a token only when a request needs it). It is closed after `idleTimeoutMs` unused (60 s).
//   GizmoData Cloud's idle stop counts statements, not open sessions, so an idle connection never keeps a cluster
//   running; closing one never starts a stopped cluster (the driver's close sends no sign-in).
// - One key per credentials. The key is a hash of everything the connection was opened with (address, user,
//   password, catalog, schema, TLS name), read from the mounted files for every unit of work. A connection is only
//   reused under the same key, and taking one under a new key (a password reset) closes the idle ones of any other.
// - A dead pooled connection (the cluster restarted, stopped or replaced its credentials) is discarded, and the work
//   runs once more on a new connection, only for errors where the server ran nothing (`retryCodes`). A second failure
//   is the caller's: a stopped cluster then shows as waking (lib/database-errors.mjs).
// - A connection whose work failed is closed, never pooled again.
// - closeAll() closes everything idle and stops pooling (SIGTERM).

/** Errors on a reused connection where the server ran nothing, so the work can run again on a new one. */
export const STALE_CONNECTION_CODES = Object.freeze([
  'server_resuming', // a stopped cluster's stand-in answers requests on old sessions with this
  'server_draining',
  'session_ended',
  'session_not_found',
  'invalid_token',
  'client_connection_closed',
]);

/**
 * @template C
 * @param {{
 *   maxIdle?: number,
 *   idleTimeoutMs?: number,
 *   close?: (conn: C) => Promise<unknown>,
 *   now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (timer: unknown) => void,
 * }} [options]
 */
export function createPool({
  maxIdle = 4,
  idleTimeoutMs = 60_000,
  close = conn => /** @type {any} */ (conn).close(),
  now = () => performance.now(),
  setTimer = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.(); // an idle connection never keeps the process alive
    return timer;
  },
  clearTimer = timer => clearTimeout(/** @type {any} */ (timer)),
} = {}) {
  /** @type {{ key: string, conn: C, timer: unknown }[]} most recently used last */
  let idle = [];
  let closed = false;
  const counts = { opened: 0, reused: 0, closed: 0, discarded: 0 };

  function shut(conn) {
    counts.closed += 1;
    return Promise.resolve().then(() => close(conn)).catch(() => {});
  }

  function take(key) {
    // A new key means the credentials (or where they point) changed: nothing opened with the old ones stays.
    for (const entry of idle.filter(entry => entry.key !== key)) {
      clearTimer(entry.timer);
      shut(entry.conn);
    }
    idle = idle.filter(entry => entry.key === key);
    const entry = idle.pop();
    if (!entry) return null;
    clearTimer(entry.timer);
    return entry.conn;
  }

  function giveBack(key, conn) {
    if (closed || idle.length >= maxIdle) return shut(conn);
    const entry = { key, conn, timer: null };
    entry.timer = setTimer(() => {
      idle = idle.filter(other => other !== entry);
      shut(conn);
    }, idleTimeoutMs);
    idle.push(entry);
  }

  /**
   * Run `work` on a pooled connection for `key`, or on a new one from `open`.
   * @template T
   * @param {{ key: string, open: () => Promise<C>, work: (conn: C, timing: { connectMs: number, pooled: boolean }) => Promise<T>, retryCodes?: readonly string[] }} options
   * @returns {Promise<T>}
   */
  async function run({ key, open, work, retryCodes = STALE_CONNECTION_CODES }) {
    const pooled = closed ? null : take(key);
    if (pooled) {
      counts.reused += 1;
      try {
        const result = await work(pooled, { connectMs: 0, pooled: true });
        giveBack(key, pooled);
        return result;
      } catch (error) {
        counts.discarded += 1;
        shut(pooled);
        const code = /** @type {{ code?: unknown }} */ (error ?? {}).code;
        if (typeof code !== 'string' || !retryCodes.includes(code)) throw error;
        // The pooled connection was dead; the server ran nothing. Once more on a new connection.
      }
    }
    const started = now();
    const conn = await open();
    counts.opened += 1;
    const connectMs = now() - started;
    try {
      const result = await work(conn, { connectMs, pooled: false });
      giveBack(key, conn);
      return result;
    } catch (error) {
      counts.discarded += 1;
      shut(conn);
      throw error;
    }
  }

  /** Close every idle connection and pool no more (shutdown). Connections in use are closed when their work ends. */
  async function closeAll() {
    closed = true;
    const entries = idle;
    idle = [];
    await Promise.all(entries.map(entry => {
      clearTimer(entry.timer);
      return shut(entry.conn);
    }));
  }

  return { run, closeAll, stats: () => ({ idle: idle.length, ...counts }) };
}
