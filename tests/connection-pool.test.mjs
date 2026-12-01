import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool, STALE_CONNECTION_CODES } from '../lib/connection-pool.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Fake connections and a fake clock/timer, so the idle timeout is tested without waiting.
function harness({ maxIdle = 4, idleTimeoutMs = 60_000 } = {}) {
  let next = 0;
  const closed = [];
  const timers = new Set();
  const pool = createPool({
    maxIdle,
    idleTimeoutMs,
    close: async conn => { closed.push(conn.id); },
    now: () => 0,
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.add(timer); return timer; },
    clearTimer: timer => { timers.delete(timer); },
  });
  const open = async () => ({ id: ++next });
  const fire = () => { for (const timer of [...timers]) { timers.delete(timer); timer.fn(); } };
  return { pool, open, closed, timers, fire, opened: () => next };
}
const ok = conn => async (c, timing) => ({ id: c.id, ...timing });

test('a connection is reused across units of work, and says so', async () => {
  const { pool, open } = harness();
  const first = await pool.run({ key: 'k', open, work: ok() });
  const second = await pool.run({ key: 'k', open, work: ok() });
  assert.deepEqual(first, { id: 1, connectMs: 0, pooled: false });
  assert.deepEqual(second, { id: 1, connectMs: 0, pooled: true });
  assert.deepEqual(pool.stats(), { idle: 1, opened: 1, reused: 1, closed: 0, discarded: 0 });
});

test('concurrent work never shares a connection', async () => {
  const { pool, open } = harness();
  const hold = [];
  const work = c => new Promise(resolve => hold.push(() => resolve(c.id)));
  const running = [1, 2, 3].map(() => pool.run({ key: 'k', open, work }));
  await settle();
  hold.forEach(release => release());
  assert.deepEqual((await Promise.all(running)).sort(), [1, 2, 3]);
  assert.equal(pool.stats().idle, 3);
});

test('at most maxIdle connections stay open; the rest close after their work', async () => {
  const { pool, open, closed } = harness({ maxIdle: 2 });
  const hold = [];
  const running = [1, 2, 3].map(() => pool.run({ key: 'k', open, work: c => new Promise(resolve => hold.push(() => resolve(c.id))) }));
  await settle();
  hold.forEach(release => release());
  await Promise.all(running);
  await settle();
  assert.equal(pool.stats().idle, 2);
  assert.deepEqual(closed, [3]);
});

test('an idle connection is closed after the idle timeout, and nothing else happens to it meanwhile', async () => {
  const { pool, open, closed, timers, fire } = harness({ idleTimeoutMs: 60_000 });
  let calls = 0;
  await pool.run({ key: 'k', open, work: async () => { calls += 1; } });
  // One timer, the close; no ping or keep-alive is ever scheduled.
  assert.deepEqual([...timers].map(timer => timer.ms), [60_000]);
  fire();
  await settle();
  assert.deepEqual(closed, [1]);
  assert.equal(pool.stats().idle, 0);
  assert.equal(calls, 1);
  // The next unit of work opens a new connection.
  assert.deepEqual(await pool.run({ key: 'k', open, work: ok() }), { id: 2, connectMs: 0, pooled: false });
});

test('reusing a connection restarts its idle timeout', async () => {
  const { pool, open, timers } = harness();
  await pool.run({ key: 'k', open, work: ok() });
  const before = [...timers][0];
  await pool.run({ key: 'k', open, work: ok() });
  assert.equal(timers.size, 1);
  assert.notEqual([...timers][0], before);
});

test('connections are never reused across credentials, and a new key closes the old ones', async () => {
  const { pool, open, closed } = harness();
  await pool.run({ key: 'old-password', open, work: ok() });
  const result = await pool.run({ key: 'new-password', open, work: ok() });
  assert.deepEqual(result, { id: 2, connectMs: 0, pooled: false });
  await settle();
  assert.deepEqual(closed, [1]);
  assert.equal(pool.stats().idle, 1);
});

test('a dead pooled connection is discarded and the work runs once on a new connection', async () => {
  for (const code of STALE_CONNECTION_CODES) {
    const { pool, open, closed } = harness();
    await pool.run({ key: 'k', open, work: ok() });
    let attempts = 0;
    const result = await pool.run({
      key: 'k',
      open,
      work: async (c, timing) => {
        attempts += 1;
        if (timing.pooled) throw Object.assign(new Error('gone'), { code });
        return c.id;
      },
    });
    await settle();
    assert.equal(result, 2, code);
    assert.equal(attempts, 2, code);
    assert.deepEqual(closed, [1], code);
  }
});

test('the retry happens once: a second failure is the caller\'s, and that connection is closed too', async () => {
  const { pool, open, closed } = harness();
  await pool.run({ key: 'k', open, work: ok() });
  let attempts = 0;
  await assert.rejects(pool.run({ key: 'k', open, work: async () => { attempts += 1; throw Object.assign(new Error('x'), { code: 'server_resuming' }); } }), { code: 'server_resuming' });
  await settle();
  assert.equal(attempts, 2);
  assert.deepEqual(closed, [1, 2]);
  assert.equal(pool.stats().idle, 0);
});

test('errors where the server may have run the work are not retried unless the caller allows it', async () => {
  const { pool, open } = harness();
  await pool.run({ key: 'k', open, work: ok() });
  let attempts = 0;
  const failing = async () => { attempts += 1; throw Object.assign(new Error('reset'), { code: 'client_transport_error' }); };
  await assert.rejects(pool.run({ key: 'k', open, work: failing }), { code: 'client_transport_error' });
  assert.equal(attempts, 1);
  await pool.run({ key: 'k', open, work: ok() });
  attempts = 0;
  await assert.rejects(pool.run({ key: 'k', open, work: failing, retryCodes: [...STALE_CONNECTION_CODES, 'client_transport_error'] }), { code: 'client_transport_error' });
  assert.equal(attempts, 2);
});

test('a SQL error is not retried, and the connection it happened on is not pooled again', async () => {
  const { pool, open, closed } = harness();
  await pool.run({ key: 'k', open, work: ok() });
  let attempts = 0;
  await assert.rejects(pool.run({ key: 'k', open, work: async () => { attempts += 1; throw Object.assign(new Error('bad'), { code: 'sql_error' }); } }), { code: 'sql_error' });
  await settle();
  assert.equal(attempts, 1);
  assert.deepEqual(closed, [1]);
  assert.deepEqual(await pool.run({ key: 'k', open, work: ok() }), { id: 2, connectMs: 0, pooled: false });
});

test('a failed connect leaves nothing behind', async () => {
  const { pool } = harness();
  await assert.rejects(pool.run({ key: 'k', open: async () => { throw Object.assign(new Error('x'), { code: 'server_resuming' }); }, work: ok() }), { code: 'server_resuming' });
  assert.deepEqual(pool.stats(), { idle: 0, opened: 0, reused: 0, closed: 0, discarded: 0 });
});

test('closeAll closes every idle connection and stops pooling', async () => {
  const { pool, open, closed, timers } = harness();
  const hold = [];
  const running = [1, 2].map(() => pool.run({ key: 'k', open, work: c => new Promise(resolve => hold.push(() => resolve(c.id))) }));
  await settle();
  hold.forEach(release => release());
  await Promise.all(running);
  await pool.closeAll();
  assert.deepEqual(closed.sort(), [1, 2]);
  assert.equal(timers.size, 0);
  // Work after shutdown still runs, on a connection that is closed afterwards.
  assert.deepEqual(await pool.run({ key: 'k', open, work: ok() }), { id: 3, connectMs: 0, pooled: false });
  await settle();
  assert.deepEqual(closed.sort(), [1, 2, 3]);
});
