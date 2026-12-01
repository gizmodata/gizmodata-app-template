// In-process cache for read-only query results. One copy lives in each pod, so
// it needs no extra infrastructure; pods may briefly disagree, and a restart or
// deploy empties it.
//
//   const report = await cached({
//     key: `sales:${year}`,            // bounded, allowlisted values only
//     ttlMs: 5 * 60 * 1000,            // fresh: served without a query
//     staleMs: 60 * 60 * 1000,         // stale: served at once, refreshed in the background
//     load: () => queryHardcharger(sql, binds),
//     force: refreshRequested,         // optional: a Refresh button asked for a new query
//   });
//
// - The in-flight promise is cached, so concurrent requests share one query.
// - `force` queries again even when the entry is fresh, but never more than once per key every
//   minForceIntervalMs (5 s) in this pod, and never beside a query already running for the key: a visitor who
//   keeps pressing Refresh gets the running query, or the result of one that finished moments ago. Other
//   requests keep the old value until the new one arrives; a forced query that fails keeps the old value too.
// - A failed load is never cached; a failed background refresh keeps the old value.
// - Entries are shared by every signed-in user. Authenticate before calling, and
//   put anything that changes the answer (user, role, store, filters) in the key.
// - Never cache writes, and call invalidate() after a write that changes cached data.
const DEFAULT_MAX_ENTRIES = 200;
const store = new Map();
let maxEntries = DEFAULT_MAX_ENTRIES;

function remember(key, entry) {
  // Re-inserting moves the key to the end, so the first key is the oldest.
  store.delete(key);
  store.set(key, entry);
  while (store.size > maxEntries) store.delete(store.keys().next().value);
}

export const DEFAULT_MIN_FORCE_INTERVAL_MS = 5000;

// Query again for an entry that has a value, without dropping it: requests keep getting the old value until the
// new one is written. Concurrent callers share the promise in hit.refresh; it rejects when the query fails, and the
// old value stays.
function refresh(key, hit, load) {
  const promise = Promise.resolve().then(load);
  hit.refresh = promise;
  promise.then(
    value => {
      // Skip the write if the entry was invalidated or replaced meanwhile.
      if (store.get(key) === hit) remember(key, { at: Date.now(), value: Promise.resolve(value), refresh: null });
    },
    () => {
      hit.refresh = null; // keep serving the old value; try again on a later request
    },
  );
  return promise;
}

/**
 * @template T
 * @param {{ key: string, ttlMs: number, staleMs?: number, load: () => Promise<T>, force?: boolean,
 *   minForceIntervalMs?: number }} options
 * @returns {Promise<T>}
 */
export function cached({ key, ttlMs, staleMs = 0, load, force = false, minForceIntervalMs = DEFAULT_MIN_FORCE_INTERVAL_MS }) {
  const hit = store.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && force) {
    if (hit.pending) return hit.value; // the first query is still running: share it
    if (hit.refresh) return hit.refresh; // a refresh is running: share it
    if (age < minForceIntervalMs) return hit.value; // queried moments ago: serve that
    return refresh(key, hit, load);
  }
  if (hit && age < ttlMs) return hit.value;
  if (hit && age < staleMs) {
    if (!hit.refresh) refresh(key, hit, load).catch(() => {});
    return hit.value;
  }
  const value = Promise.resolve().then(load);
  const entry = { at: Date.now(), value, pending: true, refresh: null };
  remember(key, entry);
  value.then(
    () => {
      entry.pending = false;
    },
    () => {
      entry.pending = false;
      if (store.get(key) === entry) store.delete(key);
    },
  );
  return value;
}

/**
 * Drop one entry, every entry whose key starts with a prefix, or everything.
 * @param {{ key?: string, prefix?: string }} [options]
 */
export function invalidate({ key, prefix } = {}) {
  if (key === undefined && prefix === undefined) return store.clear();
  for (const existing of [...store.keys()]) {
    if (existing === key || (prefix !== undefined && existing.startsWith(prefix))) store.delete(existing);
  }
}

/**
 * @returns {{ entries: number, maxEntries: number }}
 */
export function cacheStats() {
  return { entries: store.size, maxEntries };
}

/**
 * For tests: bound the cache differently. Production code keeps the default.
 * @param {number} [limit]
 */
export function setMaxEntries(limit = DEFAULT_MAX_ENTRIES) {
  maxEntries = limit;
}
