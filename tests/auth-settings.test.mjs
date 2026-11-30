import test from 'node:test';
import assert from 'node:assert/strict';
import { authCookies, authUrl } from '../lib/auth-settings.mjs';

test('Auth.js builds its callback from APP_URL, so it equals the registered redirect URI', () => {
  const url = authUrl({ APP_URL: 'https://fi-chargeback.acme.gizmodata.app' });
  assert.equal(url, 'https://fi-chargeback.acme.gizmodata.app/api/auth');
  assert.equal(`${url}/callback/gizmodata`, 'https://fi-chargeback.acme.gizmodata.app/api/auth/callback/gizmodata');
  assert.equal(authUrl({ APP_URL: 'https://a.example.com/' }), 'https://a.example.com/api/auth');
  assert.equal(authUrl({ AUTH_URL: 'http://127.0.0.1:3000/api/auth', APP_URL: 'https://x.example.com' }), 'http://127.0.0.1:3000/api/auth');
  assert.equal(authUrl({}), null);
});

test('over https every Auth.js cookie is a __Host- cookie: Secure, Path=/, no Domain', () => {
  const cookies = authCookies({ APP_URL: 'https://fi-chargeback.acme.gizmodata.app' });
  const names = ['sessionToken', 'callbackUrl', 'csrfToken', 'pkceCodeVerifier', 'state', 'nonce', 'webauthnChallenge'];
  assert.deepEqual(Object.keys(cookies).sort(), [...names].sort());
  for (const name of names) {
    const { name: cookie, options } = cookies[name];
    assert.match(cookie, /^__Host-authjs\./, name);
    assert.equal(options.secure, true, name);
    assert.equal(options.path, '/', name);
    assert.equal(options.httpOnly, true, name);
    assert.equal(options.sameSite, 'lax', name);
    assert.equal('domain' in options, false, name);
  }
  assert.equal(cookies.sessionToken.name, '__Host-authjs.session-token');
});

test('over plain http (local development) Auth.js keeps its own cookie names', () => {
  assert.equal(authCookies({ APP_URL: 'http://127.0.0.1:3000' }), undefined);
  assert.equal(authCookies({}), undefined);
});
