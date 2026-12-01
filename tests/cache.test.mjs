import test, { beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cached, cacheStats, invalidate, setMaxEntries } from '../lib/cache.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
  invalidate();
  setMaxEntries();
  mock.timers.reset();
});

test('a fresh entry is served without running the query again', async () => {
  let calls = 0;
  const load = async () => ++calls;
  assert.equal(await cached({ key: 'a', ttlMs: 1000, load }), 1);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, load }), 1);
  assert.equal(calls, 1);
});

test('concurrent requests for one key share a single query', async () => {
  let calls = 0;
  const load = () => new Promise(resolve => setImmediate(() => resolve(++calls)));
  const results = await Promise.all([1, 2, 3].map(() => cached({ key: 'a', ttlMs: 1000, load })));
  assert.deepEqual(results, [1, 1, 1]);
  assert.equal(calls, 1);
});

test('different keys are cached separately', async () => {
  assert.equal(await cached({ key: 'year:1995', ttlMs: 1000, load: async () => 'a' }), 'a');
  assert.equal(await cached({ key: 'year:1996', ttlMs: 1000, load: async () => 'b' }), 'b');
  assert.equal(cacheStats().entries, 2);
});

test('an expired entry is queried again', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const load = async () => ++calls;
  await cached({ key: 'a', ttlMs: 1000, load });
  mock.timers.setTime(1000);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, load }), 2);
});

test('a stale entry is served at once and refreshed in the background', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const load = async () => ++calls;
  await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load });
  mock.timers.setTime(5000);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load }), 1);
  await settle();
  assert.equal(calls, 2);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load }), 2);
  assert.equal(calls, 2);
});

test('a failed query is not cached', async () => {
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error('warehouse down');
    return 'ok';
  };
  await assert.rejects(cached({ key: 'a', ttlMs: 1000, load }), /warehouse down/);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, load }), 'ok');
});

test('a failed background refresh keeps the old value and retries later', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const load = async () => {
    calls += 1;
    if (calls === 2) throw new Error('warehouse down');
    return calls;
  };
  await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load });
  mock.timers.setTime(5000);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load }), 1);
  await settle();
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load }), 1);
  await settle();
  assert.equal(calls, 3);
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load }), 3);
});

test('invalidate drops one key, a prefix, or everything', async () => {
  for (const key of ['sales:1', 'sales:2', 'stores']) await cached({ key, ttlMs: 1000, load: async () => key });
  invalidate({ key: 'stores' });
  assert.equal(cacheStats().entries, 2);
  invalidate({ prefix: 'sales:' });
  assert.equal(cacheStats().entries, 0);
  await cached({ key: 'a', ttlMs: 1000, load: async () => 1 });
  invalidate();
  assert.equal(cacheStats().entries, 0);
});

test('a refresh that finishes after an invalidate does not bring the entry back', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load: async () => 'old' });
  mock.timers.setTime(5000);
  await cached({ key: 'a', ttlMs: 1000, staleMs: 10_000, load: async () => 'refreshed' });
  invalidate({ key: 'a' });
  await settle();
  assert.equal(cacheStats().entries, 0);
});

test('the cache is bounded and evicts the oldest entry', async () => {
  setMaxEntries(2);
  let calls = 0;
  const load = async () => ++calls;
  for (const key of ['a', 'b', 'c']) await cached({ key, ttlMs: 1000, load });
  assert.equal(cacheStats().entries, 2);
  await cached({ key: 'a', ttlMs: 1000, load });
  assert.equal(calls, 4);
});

test('a forced refresh queries again even when the entry is fresh', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const load = async () => ++calls;
  await cached({ key: 'a', ttlMs: 60_000, load });
  mock.timers.setTime(6000);
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load, force: true }), 2);
  // Ordinary requests then get the new value from the cache.
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load }), 2);
  assert.equal(calls, 2);
});

test('forced refreshes of one key run at most once per interval in the pod', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  const load = async () => ++calls;
  await cached({ key: 'a', ttlMs: 60_000, load });
  mock.timers.setTime(1000);
  // Queried a second ago: the forced request gets that result.
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load, force: true }), 1);
  mock.timers.setTime(5000);
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load, force: true }), 2);
  mock.timers.setTime(7000);
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load, force: true }), 2);
  assert.equal(calls, 2);
  mock.timers.setTime(10_000);
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load, force: true, minForceIntervalMs: 2000 }), 3);
});

test('concurrent forced refreshes share one query, and ordinary requests keep the old value meanwhile', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  let release;
  await cached({ key: 'a', ttlMs: 60_000, load: async () => ++calls });
  mock.timers.setTime(10_000);
  const slow = () => new Promise(resolve => { release = () => resolve(++calls); });
  const forced = [1, 2, 3].map(() => cached({ key: 'a', ttlMs: 60_000, load: slow, force: true }));
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load: slow }), 1);
  await settle();
  release();
  assert.deepEqual(await Promise.all(forced), [2, 2, 2]);
  assert.equal(calls, 2);
});

test('a forced refresh shares a first query still running', async () => {
  let calls = 0;
  let release;
  const slow = () => new Promise(resolve => { release = () => resolve(++calls); });
  const first = cached({ key: 'a', ttlMs: 60_000, load: slow });
  const forced = cached({ key: 'a', ttlMs: 60_000, load: slow, force: true });
  await settle();
  release();
  assert.deepEqual(await Promise.all([first, forced]), [1, 1]);
  assert.equal(calls, 1);
});

test('a forced refresh that fails reports the error and keeps the old value for everyone else', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  await cached({ key: 'a', ttlMs: 60_000, load: async () => 'old' });
  mock.timers.setTime(10_000);
  await assert.rejects(cached({ key: 'a', ttlMs: 60_000, load: async () => { throw new Error('cluster stopped'); }, force: true }), /cluster stopped/);
  await settle();
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load: async () => 'new' }), 'old');
  // The next forced refresh may try again at once.
  assert.equal(await cached({ key: 'a', ttlMs: 60_000, load: async () => 'new', force: true }), 'new');
});

test('a background refresh running when a refresh is forced is shared', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  let calls = 0;
  let release;
  await cached({ key: 'a', ttlMs: 1000, staleMs: 60_000, load: async () => ++calls });
  mock.timers.setTime(5000);
  const slow = () => new Promise(resolve => { release = () => resolve(++calls); });
  assert.equal(await cached({ key: 'a', ttlMs: 1000, staleMs: 60_000, load: slow }), 1);
  const forced = cached({ key: 'a', ttlMs: 1000, staleMs: 60_000, load: slow, force: true });
  await settle();
  release();
  assert.equal(await forced, 2);
  assert.equal(calls, 2);
});
