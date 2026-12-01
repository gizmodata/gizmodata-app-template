// Latency figures for the pages' queries, and the Refresh button's request. Plain functions, no I/O, so they can be
// unit-tested (tests/query-stats.test.mjs).

/**
 * One query's figures, measured on the server around the driver's calls (lib/hardcharger.mjs timedQueryRows).
 * connectMs is 0 with `pooled` when an open connection from the pod's pool was reused.
 * @typedef {{ connectMs: number, pooled?: boolean, queryMs: number, totalMs: number, rows: number, queriedAt: number }} QueryTiming
 */

/** A forced refresh of one key runs at most this often in a pod (lib/cache.mjs minForceIntervalMs). */
export const MIN_REFRESH_INTERVAL_MS = 5000;

/**
 * Which queries the request asks to run again: `?refresh=all` or `?refresh=<query id>`. Anything else (unknown ids,
 * repeated parameters, junk) is ignored, so a crafted URL can't name a cache key.
 * @param {unknown} value the search parameter as Next.js gives it (string, string[] or undefined)
 * @param {readonly string[]} ids the page's query ids
 * @returns {Set<string>}
 */
export function refreshRequest(value, ids) {
  if (typeof value !== 'string') return new Set();
  if (value === 'all') return new Set(ids);
  return ids.includes(value) ? new Set([value]) : new Set();
}

/**
 * A duration for people: "0.4 ms", "37 ms", "1.24 s".
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '–';
  if (Math.round(ms * 10) < 100) return `${ms.toFixed(1)} ms`;
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * The connect time: "0 ms (pooled)" when an open connection was reused.
 * @param {{ connectMs: number, pooled?: boolean }} timing
 * @returns {string}
 */
export function formatConnect({ connectMs, pooled = false }) {
  return pooled ? '0 ms (pooled)' : formatDuration(connectMs);
}

/**
 * How long ago, for people: "just now", "12 s ago", "4 min ago".
 * @param {number} ms
 * @returns {string}
 */
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 1000) return 'just now';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s ago`;
  return `${Math.round(ms / 60_000)} min ago`;
}

/**
 * The figures line under one result. A result from the cache shows the original query's time, with its age.
 * @param {{ timing: QueryTiming, fromCache: boolean, now: number, refreshThrottled?: boolean }} options
 * @returns {string}
 */
export function describeResult({ timing, fromCache, now, refreshThrottled = false }) {
  const rows = `${timing.rows.toLocaleString('en-US')} ${timing.rows === 1 ? 'row' : 'rows'}`;
  const time = `${formatDuration(timing.totalMs)} (connect ${formatConnect(timing)}, query ${formatDuration(timing.queryMs)})`;
  if (!fromCache) return `${rows} in ${time}. Queried now.`;
  const age = formatAge(now - timing.queriedAt);
  const note = refreshThrottled ? ` Refreshed moments ago, so that result is shown (at most one refresh every ${MIN_REFRESH_INTERVAL_MS / 1000} s).` : '';
  return `${rows} in ${time}, from this pod's cache (queried ${age}).${note}`;
}

/**
 * The page's summary line: "2 queries in 143 ms: 1 queried now, 1 from cache." elapsedMs is the page's own wall
 * time waiting for its queries (they run at once, so it isn't their sum).
 * @param {{ fromCache: boolean, failed: boolean }[]} results
 * @param {number} elapsedMs
 * @returns {string}
 */
export function describePage(results, elapsedMs) {
  const count = results.length;
  const parts = [];
  const queried = results.filter(result => !result.failed && !result.fromCache).length;
  const cached = results.filter(result => !result.failed && result.fromCache).length;
  const failed = results.filter(result => result.failed).length;
  if (queried) parts.push(`${queried} queried now`);
  if (cached) parts.push(`${cached} from cache`);
  if (failed) parts.push(`${failed} failed`);
  return `${count} ${count === 1 ? 'query' : 'queries'} in ${formatDuration(elapsedMs)}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
}

/** Retries while the database wakes up: at most this many, then the page asks the person to press Refresh. */
export const MAX_WAKE_RETRIES = 8;

/**
 * Seconds to wait before wake-up retry number `attempt` (1-based): 5, 10, 15, 20, 30, 30, ... (about 3 minutes
 * over MAX_WAKE_RETRIES, plus the time each attempt itself takes). null once the retries are used up.
 * @param {number} attempt
 * @returns {number | null}
 */
export function wakeRetryDelaySeconds(attempt) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_WAKE_RETRIES) return null;
  return [5, 10, 15, 20][attempt - 1] ?? 30;
}
