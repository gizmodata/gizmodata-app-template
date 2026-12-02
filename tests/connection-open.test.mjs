import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpener } from '../lib/connection-open.mjs';
import { classifyDatabaseError } from '../lib/database-errors.mjs';

const quiet = () => {};
function fakeConnect({ sessionId = 's_1', delayMs = 0, getSession = async () => ({}) } = {}) {
  const calls = { connects: 0, closes: 0, signIns: 0 };
  const connect = async () => {
    calls.connects += 1;
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
    return {
      sessionId,
      close: async () => { calls.closes += 1; },
      getSession: async options => { calls.signIns += 1; return getSession(options); },
    };
  };
  return { connect, calls };
}

test('a running server: the connection is returned as it is', async () => {
  const { connect, calls } = fakeConnect();
  const opener = createOpener({ connect, log: quiet });
  const conn = await opener.open('k', {});
  assert.equal(conn.sessionId, 's_1');
  assert.deepEqual(calls, { connects: 1, closes: 0, signIns: 0 });
});

test('a stopped cluster: server_resuming at once, and one background sign-in wakes it', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  // The stand-in holds the sign-in until we release it, then answers server_resuming.
  const { connect, calls } = fakeConnect({ sessionId: '', getSession: async () => { await held; throw Object.assign(new Error('x'), { code: 'server_resuming' }); } });
  const opener = createOpener({ connect, log: quiet });
  const started = performance.now();
  const error = await opener.open('k', {}).catch(e => e);
  assert.ok(performance.now() - started < 100, 'answered without waiting for the held sign-in');
  assert.equal(error.code, 'server_resuming');
  assert.equal(classifyDatabaseError(error), 'waking');
  // More page loads meanwhile: no second sign-in.
  await opener.open('k', {}).catch(() => {});
  await opener.open('k', {}).catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.signIns, 1);
  assert.equal(opener.wakingCount(), 1);
  release();
  await opener.wakes();
  assert.equal(opener.wakingCount(), 0);
  // Every connection was closed: the page's three and the wake's one.
  assert.equal(calls.closes, calls.connects);
});

test('the background sign-in is bounded by its own timeout', async () => {
  let seen;
  const { connect } = fakeConnect({ sessionId: '', getSession: async options => { seen = options?.signal; } });
  const opener = createOpener({ connect, wakeTimeoutMs: 1234, log: quiet });
  await opener.open('k', {}).catch(() => {});
  await opener.wakes();
  assert.ok(seen instanceof AbortSignal);
});

test('a connect that does not answer in time fails as connect_timeout (waking), and the late connection is closed', async () => {
  const { connect, calls } = fakeConnect({ delayMs: 200 });
  const opener = createOpener({ connect, connectTimeoutMs: 20, log: quiet });
  const error = await opener.open('k', {}).catch(e => e);
  assert.equal(error.code, 'connect_timeout');
  assert.equal(classifyDatabaseError(error), 'waking');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(calls.closes, 1);
});

test('a connect error passes through unchanged', async () => {
  const opener = createOpener({ connect: async () => { throw Object.assign(new Error('x'), { code: 'invalid_credentials' }); }, log: quiet });
  await assert.rejects(opener.open('k', {}), { code: 'invalid_credentials' });
});
