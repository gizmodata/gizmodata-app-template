import test from 'node:test';
import assert from 'node:assert/strict';
import { OUTAGE_GRACE_MS, RECHECK_MS, SESSION_MAX_AGE_MS, createSessionChecker } from '../lib/session-check.mjs';

const issuer = 'https://cloud.example.com/api/oidc/apps/env-1';
const MIN = 60 * 1000;

// A fake GizmoData Cloud: discovery plus a userinfo endpoint whose answer the test changes.
function fakeCloud() {
  const calls = [];
  const cloud = { answer: { status: 200, body: { sub: 'user-1', email: 'ada@example.com', name: 'Ada', role: 'writer' } }, discoveryStatus: 200, userinfo: true };
  cloud.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, auth: init.headers?.Authorization });
    if (href === `${issuer}/.well-known/openid-configuration`) {
      return Response.json(cloud.userinfo ? { issuer, userinfo_endpoint: `${issuer}/userinfo` } : { issuer }, { status: cloud.discoveryStatus });
    }
    if (href === `${issuer}/userinfo`) {
      if (cloud.answer instanceof Error) throw cloud.answer;
      return new Response(JSON.stringify(cloud.answer.body ?? {}), { status: cloud.answer.status });
    }
    throw new Error(`unexpected ${href}`);
  };
  cloud.calls = calls;
  cloud.userinfoCalls = () => calls.filter(c => c.url.endsWith('/userinfo'));
  return cloud;
}
function setup() {
  let t = 1_000_000;
  const cloud = fakeCloud();
  const checker = createSessionChecker({ fetch: cloud.fetch, now: () => t, log: () => {} });
  const signedInAt = t;
  checker.seed({ accessToken: 'at-1', claims: { sub: 'user-1', role: 'writer' } });
  const session = { issuer, accessToken: 'at-1', sub: 'user-1', signedInAt };
  return { cloud, checker, session, advance: ms => { t += ms; } };
}

test('within 10 minutes of sign-in nothing is asked; after, userinfo is asked with the access token', async () => {
  const { cloud, checker, session, advance } = setup();
  assert.deepEqual(await checker.check(session), { active: true, claims: { sub: 'user-1', role: 'writer' } });
  advance(RECHECK_MS - 1);
  await checker.check(session);
  assert.equal(cloud.userinfoCalls().length, 0);
  advance(1);
  const result = await checker.check(session);
  assert.equal(result.active, true);
  assert.equal(result.claims.role, 'writer');
  assert.deepEqual(cloud.userinfoCalls().map(c => c.auth), ['Bearer at-1']);
  // Then again only after another 10 minutes, however many requests come in between.
  for (let i = 0; i < 5; i += 1) await checker.check(session);
  assert.equal(cloud.userinfoCalls().length, 1);
});

test('access gone (401 or 403) ends the session, and it stays ended', async () => {
  for (const status of [401, 403]) {
    const { cloud, checker, session, advance } = setup();
    advance(RECHECK_MS);
    cloud.answer = { status, body: { error: 'invalid_token' } };
    assert.deepEqual(await checker.check(session), { active: false, reason: `userinfo answered ${status}` });
    cloud.answer = { status: 200, body: { sub: 'user-1', role: 'admin' } };
    assert.equal((await checker.check(session)).active, false);
  }
});

test('a changed role (or name) comes back in the claims to update the session', async () => {
  const { cloud, checker, session, advance } = setup();
  advance(RECHECK_MS);
  cloud.answer = { status: 200, body: { sub: 'user-1', name: 'Ada L.', role: 'reader' } };
  const result = await checker.check(session);
  assert.equal(result.claims.role, 'reader');
  assert.equal(result.claims.name, 'Ada L.');
});

test('an answer for another user ends the session', async () => {
  const { cloud, checker, session, advance } = setup();
  advance(RECHECK_MS);
  cloud.answer = { status: 200, body: { sub: 'user-2', role: 'admin' } };
  assert.deepEqual(await checker.check(session), { active: false, reason: 'userinfo answered for another user' });
});

test('8 hours after sign-in the session ends, however it was used', async () => {
  const { checker, session, advance } = setup();
  for (let elapsed = 0; elapsed < SESSION_MAX_AGE_MS - RECHECK_MS; elapsed += RECHECK_MS) {
    advance(RECHECK_MS);
    assert.equal((await checker.check(session)).active, true);
  }
  advance(SESSION_MAX_AGE_MS);
  assert.deepEqual(await checker.check(session), { active: false, reason: 'the session is older than 8 hours' });
  assert.equal((await checker.check({ ...session, signedInAt: undefined })).active, false);
});

test('no access token in the session: ended', async () => {
  const { checker, session } = setup();
  assert.equal((await checker.check({ ...session, accessToken: undefined })).active, false);
});

test('GizmoData Cloud unreachable: the session goes on for 30 minutes since the last good answer, then ends', async () => {
  const { cloud, checker, session, advance } = setup();
  advance(RECHECK_MS);
  cloud.answer = new TypeError('fetch failed');
  assert.equal((await checker.check(session)).active, true);
  // Retried about a minute later, not on every request.
  const before = cloud.userinfoCalls().length;
  await checker.check(session);
  assert.equal(cloud.userinfoCalls().length, before);
  advance(MIN);
  cloud.answer = { status: 503, body: {} };
  assert.equal((await checker.check(session)).active, true);
  advance(OUTAGE_GRACE_MS);
  const ended = await checker.check(session);
  assert.equal(ended.active, false);
  assert.match(ended.reason, /could not confirm the session for 30 minutes \(userinfo answered HTTP 503\)/);
});

test('a recovery within the grace period keeps the session and resets the clock', async () => {
  const { cloud, checker, session, advance } = setup();
  advance(RECHECK_MS);
  cloud.answer = { status: 502, body: {} };
  assert.equal((await checker.check(session)).active, true);
  advance(20 * MIN);
  cloud.answer = { status: 200, body: { sub: 'user-1', role: 'writer' } };
  assert.equal((await checker.check(session)).active, true);
  advance(25 * MIN);
  cloud.answer = { status: 502, body: {} };
  assert.equal((await checker.check(session)).active, true);
});

test('discovery without a userinfo_endpoint counts as unavailable, so it fails closed after the grace period', async () => {
  const { cloud, checker, session, advance } = setup();
  cloud.userinfo = false;
  advance(RECHECK_MS);
  assert.equal((await checker.check(session)).active, true);
  advance(OUTAGE_GRACE_MS);
  const ended = await checker.check(session);
  assert.equal(ended.active, false);
  assert.match(ended.reason, /no userinfo_endpoint/);
});

test('concurrent checks share one userinfo call', async () => {
  const { cloud, checker, session, advance } = setup();
  advance(RECHECK_MS);
  await Promise.all([checker.check(session), checker.check(session), checker.check(session)]);
  assert.equal(cloud.userinfoCalls().length, 1);
});
