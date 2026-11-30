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
