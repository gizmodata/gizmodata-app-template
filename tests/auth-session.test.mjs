// Runs Auth.js itself (@auth/core, as next-auth uses it) with the app's configuration (lib/auth-config.mjs), against
// a fake GizmoData Cloud, to prove what happens to an existing session: it ends after 8 hours, ends when access is
// gone, picks up a changed role, and never shows the access token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Auth } from '@auth/core';
import { decode, encode } from '@auth/core/jwt';
import { buildAuthConfig } from '../lib/auth-config.mjs';
import { RECHECK_MS, createSessionChecker } from '../lib/session-check.mjs';

const APP_URL = 'https://fi-chargeback.acme.example';
const issuer = 'https://cloud.example.com/api/oidc/apps/env-1';
const secret = 'x'.repeat(44);
const cookieName = '__Host-authjs.session-token';
const MIN = 60 * 1000;

function cloud(userinfo) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).endsWith('/.well-known/openid-configuration')) return Response.json({ issuer, userinfo_endpoint: `${issuer}/userinfo` });
    assert.equal(init.headers.Authorization, 'Bearer access-1');
    return new Response(JSON.stringify(userinfo.body ?? {}), { status: userinfo.status });
  };
  return { fetch, calls };
}

async function sessionRequest({ signedInAgoMs, userinfo }) {
  const fake = cloud(userinfo);
  const sessionChecker = createSessionChecker({ fetch: fake.fetch, log: () => {} });
  const config = {
    ...buildAuthConfig({ oidc: { issuer, clientId: 'c', clientSecret: 's' }, secret, env: { APP_URL }, sessionChecker }),
    basePath: '/api/auth',
  };
  const token = { sub: 'user-1', email: 'ada@example.com', name: 'Ada', role: 'admin', accessToken: 'access-1', signedInAt: Date.now() - signedInAgoMs };
  // A cookie Auth.js would still accept on its own (30 days), so only the app's rules can end it.
  const cookie = await encode({ secret, salt: cookieName, token, maxAge: 30 * 24 * 3600 });
  const response = await Auth(new Request(`${APP_URL}/api/auth/session`, { headers: { cookie: `${cookieName}=${cookie}` } }), config);
  const body = await response.json();
  const setCookies = response.headers.getSetCookie();
  const reissued = setCookies.find(c => c.startsWith(`${cookieName}=`) && !c.startsWith(`${cookieName}=;`));
  const newToken = reissued ? await decode({ secret, salt: cookieName, token: reissued.split(';')[0].slice(cookieName.length + 1) }) : null;
  return { body, setCookies, newToken, reissued, userinfoCalls: fake.calls.filter(u => u.endsWith('/userinfo')).length };
}

test('a session signed in 29 days ago is over (8-hour limit), without asking anyone', async () => {
  const r = await sessionRequest({ signedInAgoMs: 29 * 24 * 3600 * 1000, userinfo: { status: 200, body: { sub: 'user-1', role: 'admin' } } });
  assert.equal(r.body, null);
  assert.ok(r.setCookies.some(c => c.startsWith(`${cookieName}=;`) || /Max-Age=0/.test(c)), r.setCookies.join(' | '));
  assert.equal(r.userinfoCalls, 0);
});

test('removed from the organization: userinfo answers 401 and the session ends', async () => {
  const r = await sessionRequest({ signedInAgoMs: 20 * MIN, userinfo: { status: 401, body: { error: 'invalid_token' } } });
  assert.equal(r.body, null);
  assert.equal(r.reissued, undefined);
  assert.equal(r.userinfoCalls, 1);
});

test('a changed role is applied to the session and its cookie; the access token is never in the session', async () => {
  const r = await sessionRequest({ signedInAgoMs: 20 * MIN, userinfo: { status: 200, body: { sub: 'user-1', name: 'Ada', role: 'reader' } } });
  assert.equal(r.body.user.role, 'reader');
  assert.equal(r.body.user.email, 'ada@example.com');
  assert.equal(JSON.stringify(r.body).includes('access-1'), false);
  assert.equal(r.newToken.role, 'reader');
  assert.equal(r.newToken.accessToken, 'access-1');
  // The reissued cookie expires within 8 hours.
  const expires = Date.parse(r.reissued.match(/Expires=([^;]+)/)[1]);
  assert.ok(expires - Date.now() <= 8 * 3600 * 1000 + 5000, r.reissued);
});

test('a fresh session (under 10 minutes, this pod has not checked it) is checked once', async () => {
  const r = await sessionRequest({ signedInAgoMs: RECHECK_MS / 2, userinfo: { status: 200, body: { sub: 'user-1', role: 'admin' } } });
  assert.equal(r.body.user.role, 'admin');
  assert.equal(r.userinfoCalls, 1);
});
