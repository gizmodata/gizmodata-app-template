import test from 'node:test';
import assert from 'node:assert/strict';
import { DeployError, waitForGithubDeployment } from '../scripts/deploy.mjs';

const sha = '0123456789abcdef0123456789abcdef01234567';
const env = { GITHUB_TOKEN: 'gh-token', GITHUB_REPOSITORY: 'acme/fi-chargeback', GITHUB_SHA: sha, GITHUB_API_URL: 'https://api.github.example' };
const quiet = () => {};

// Scripted GitHub API: `script` is a list of { deployments, statuses } snapshots, one per poll (the last repeats).
function fakeGithub(script) {
  const requests = [];
  let poll = -1;
  const fetch = async (url, init = {}) => {
    const href = String(url);
    requests.push({ url: href, headers: init.headers });
    if (href.includes('/deployments?')) poll += 1;
    const snapshot = script[Math.min(poll, script.length - 1)];
    if (snapshot instanceof Error) throw snapshot;
    if (snapshot.status) return new Response('{}', { status: snapshot.status });
    if (href.includes('/deployments?')) return Response.json(snapshot.deployments);
    const id = Number(href.match(/deployments\/(\d+)\/statuses/)[1]);
    return Response.json(snapshot.statuses[id] ?? []);
  };
  return { fetch, requests };
}
function clock() {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
}
const deployment = (id, minute) => ({ id, created_at: `2026-12-01T00:${String(minute).padStart(2, '0')}:00Z` });

test('waits for the deployment to appear and succeed, asking for this commit and environment', async () => {
  const { fetch, requests } = fakeGithub([
    { deployments: [] },
    { deployments: [deployment(7, 1)], statuses: { 7: [] } },
    { deployments: [deployment(7, 1)], statuses: { 7: [{ state: 'in_progress' }] } },
    { deployments: [deployment(7, 1)], statuses: { 7: [{ state: 'success', environment_url: 'https://fi-chargeback.example.com' }] } },
  ]);
  const result = await waitForGithubDeployment({ env, environment: 'production', fetch, ...clock(), log: quiet });
  assert.deepEqual(result, { id: 7, state: 'success', url: 'https://fi-chargeback.example.com' });
  const list = new URL(requests[0].url);
  assert.equal(list.origin + list.pathname, 'https://api.github.example/repos/acme/fi-chargeback/deployments');
  assert.equal(list.searchParams.get('sha'), sha);
  assert.equal(list.searchParams.get('environment'), 'production');
  assert.equal(requests[0].headers.Authorization, 'Bearer gh-token');
  assert.ok(requests.some(r => r.url.endsWith('/deployments/7/statuses?per_page=1')));
});

test('the newest deployment of the commit decides (a rerun adds one)', async () => {
  const { fetch } = fakeGithub([
    { deployments: [deployment(5, 1), deployment(9, 5)], statuses: { 5: [{ state: 'failure' }], 9: [{ state: 'success' }] } },
  ]);
  assert.equal((await waitForGithubDeployment({ env, environment: 'dev', fetch, ...clock(), log: quiet })).id, 9);
});

test('a failed or errored rollout fails, with its description', async () => {
  for (const state of ['failure', 'error']) {
    const { fetch } = fakeGithub([{ deployments: [deployment(3, 1)], statuses: { 3: [{ state, description: 'readiness probe failed' }] } }]);
    await assert.rejects(waitForGithubDeployment({ env, environment: 'production', fetch, ...clock(), log: quiet }), error => {
      assert.ok(error instanceof DeployError);
      assert.match(error.message, /rollout of this commit to production failed: readiness probe failed/);
      return true;
    });
  }
});

test('inactive counts as succeeded (only a successful deployment is made inactive)', async () => {
  const { fetch } = fakeGithub([{ deployments: [deployment(4, 1)], statuses: { 4: [{ state: 'inactive' }] } }]);
  assert.equal((await waitForGithubDeployment({ env, environment: 'production', fetch, ...clock(), log: quiet })).state, 'inactive');
});

test('gives up after 10 minutes, saying whether anything was reported', async () => {
  const none = fakeGithub([{ deployments: [] }]);
  await assert.rejects(waitForGithubDeployment({ env, environment: 'production', fetch: none.fetch, ...clock(), log: quiet }), /within 10 minutes \(GizmoData Cloud has not reported one\)/);
  // One list per 5 s for 10 minutes, plus the first.
  assert.equal(none.requests.length, 121);
  const stuck = fakeGithub([{ deployments: [deployment(2, 1)], statuses: { 2: [{ state: 'in_progress' }] } }]);
  await assert.rejects(waitForGithubDeployment({ env, environment: 'production', fetch: stuck.fetch, ...clock(), log: quiet }), /within 10 minutes \(last: in_progress\)/);
});

test('GitHub 5xx and network errors are retried; a 4xx is final', async () => {
  const flaky = fakeGithub([{ status: 502 }, new TypeError('fetch failed'), { deployments: [deployment(1, 1)], statuses: { 1: [{ state: 'success' }] } }]);
  assert.equal((await waitForGithubDeployment({ env, environment: 'dev', fetch: flaky.fetch, ...clock(), log: quiet })).state, 'success');
  const refused = fakeGithub([{ status: 403 }]);
  await assert.rejects(waitForGithubDeployment({ env, environment: 'dev', fetch: refused.fetch, ...clock(), log: quiet }), /HTTP 403 to GET \/deployments/);
});

test('settings are checked before any request', async () => {
  await assert.rejects(waitForGithubDeployment({ env, environment: 'staging', fetch: () => { throw new Error('no'); }, log: quiet }), /dev or production/);
  await assert.rejects(waitForGithubDeployment({ env: { ...env, GITHUB_TOKEN: '' }, environment: 'dev', log: quiet }), /Missing GITHUB_TOKEN/);
  await assert.rejects(waitForGithubDeployment({ env: { ...env, GITHUB_SHA: 'main' }, environment: 'dev', log: quiet }), /not a commit SHA/);
});
