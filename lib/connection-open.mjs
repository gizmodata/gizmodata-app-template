// Opening a Hardcharger connection without ever making a page wait for a stopped cluster.
//
// A stopped cluster with auto-resume is answered by a stand-in (GizmoData Cloud's resume holder). Its discovery
// document says "state": "stopped", so the driver connects lazily: connect() returns at once with no session
// (sessionId ""), and the first call that does work signs in. That sign-in is what starts the cluster, and the
// stand-in holds it while the cluster starts, for up to 25 s, before answering server_resuming. A page that waited
// for it showed a blank tab for 25 s or more.
//
// So, for a stopped cluster: answer "server_resuming" at once (the page shows "waking up" and retries), and sign
// in in the background to start the cluster, one sign-in at a time per pod and credentials. And a connect that
// doesn't answer within `connectTimeoutMs` fails as "connect_timeout" (also "waking"), instead of holding the page.

/** A failure with a driver-style `code`, classified by lib/database-errors.mjs. */
export class ConnectFailure extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'ConnectFailure';
    this.code = code;
  }
}

/**
 * @template {{ sessionId: string, close: () => Promise<unknown>, getSession: (options?: { signal?: AbortSignal }) => Promise<unknown> }} C
 * @param {{
 *   connect: (options: object) => Promise<C>,
 *   connectTimeoutMs?: number,
 *   wakeTimeoutMs?: number,
 *   log?: (line: string) => void,
 * }} options
 */
export function createOpener({ connect, connectTimeoutMs = 3000, wakeTimeoutMs = 30_000, log = line => console.warn(line) }) {
  /** @type {Map<string, Promise<void>>} sign-ins in flight that wake a stopped cluster, by key */
  const waking = new Map();

  function wake(key, options) {
    if (waking.has(key)) return;
    const done = (async () => {
      // A connection of its own: the sign-in may be held for up to the stand-in's hold (25 s), and nobody waits.
      const conn = await connect(options);
      try {
        await conn.getSession({ signal: AbortSignal.timeout(wakeTimeoutMs) });
      } finally {
        await conn.close().catch(() => {});
      }
    })()
      .catch(error => {
        // server_resuming is the expected answer while the cluster starts: the sign-in has started it.
        const code = /** @type {{ code?: unknown }} */ (error ?? {}).code;
        if (code !== 'server_resuming') log(`[hardcharger] waking sign-in ended with ${typeof code === 'string' ? code : 'an error'}`);
      })
      .finally(() => waking.delete(key));
    waking.set(key, done);
  }

  /**
   * @param {string} key the pool key (credentials hash)
   * @param {object} options connect options
   * @returns {Promise<C>}
   */
  async function open(key, options) {
    let timer;
    const attempt = connect(options);
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ConnectFailure('connect_timeout', 'The database did not answer in time.')), connectTimeoutMs);
    });
    let conn;
    try {
      conn = await Promise.race([attempt, timeout]);
    } catch (error) {
      // A connect that finishes after the page gave up is closed, not leaked.
      attempt.then(late => late.close().catch(() => {}), () => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (conn.sessionId === '') {
      // A stand-in for a stopped cluster: start it in the background, and tell the page now.
      await conn.close().catch(() => {});
      wake(key, options);
      throw new ConnectFailure('server_resuming', 'The database is stopped and is being started.');
    }
    return conn;
  }

  return { open, wakingCount: () => waking.size, wakes: () => Promise.all(waking.values()) };
}
