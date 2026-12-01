import test from 'node:test';
import assert from 'node:assert/strict';
import { DeployError, ROLLOUT_TASK, waitForGithubDeployment } from '../scripts/deploy.mjs';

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
// GizmoData Cloud's rollout report; the job's own deployment is GitHub's (task "deploy", made by whoever pushed).
const deployment = (id, minute, extra = {}) => ({ id, task: ROLLOUT_TASK, creator: { login: 'gizmodata-cloud[bot]' }, created_at: `2026-12-01T00:${String(minute).padStart(2, '0')}:00Z`, ...extra });
const jobDeployment = (id, minute) => ({ id, task: 'deploy', creator: { login: 'someone' }, created_at: `2026-12-01T00:${String(minute).padStart(2, '0')}:00Z` });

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
  assert.equal(list.searchParams.get('task'), 'gizmodata-rollout');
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

test('the workflow job\'s own deployment never counts: only GizmoData Cloud\'s rollout decides (review 07)', async () => {
  // GitHub's deployment for the build-deploy job exists from the start, already success; GizmoData Cloud's
  // appears later and fails. Even a GitHub that ignored the task filter must not let the job's one through.
  const { fetch } = fakeGithub([
    { deployments: [jobDeployment(100, 0)], statuses: { 100: [{ state: 'success' }] } },
    { deployments: [jobDeployment(100, 0), deployment(101, 1)], statuses: { 100: [{ state: 'success' }], 101: [{ state: 'in_progress' }] } },
    { deployments: [jobDeployment(100, 0), deployment(101, 1)], statuses: { 100: [{ state: 'success' }], 101: [{ state: 'failure', description: 'image pull failed' }] } },
  ]);
  await assert.rejects(waitForGithubDeployment({ env, environment: 'production', fetch, ...clock(), log: quiet }), /failed: image pull failed/);
  // And with only the job's deployment, the wait runs out instead of releasing.
  const onlyJob = fakeGithub([{ deployments: [jobDeployment(100, 0)], statuses: { 100: [{ state: 'success' }] } }]);
  await assert.rejects(waitForGithubDeployment({ env, environment: 'production', fetch: onlyJob.fetch, ...clock(), log: quiet }), /GizmoData Cloud has not reported one/);
});

test('with GIZMODATA_DEPLOYER_LOGIN set, a rollout deployment by anyone else is ignored', async () => {
  const { fetch } = fakeGithub([
    { deployments: [deployment(7, 1), deployment(8, 2, { creator: { login: 'mallory' } })], statuses: { 7: [{ state: 'success' }], 8: [{ state: 'failure' }] } },
  ]);
  const result = await waitForGithubDeployment({ env: { ...env, GIZMODATA_DEPLOYER_LOGIN: 'gizmodata-cloud[bot]' }, environment: 'production', fetch, ...clock(), log: quiet });
  assert.equal(result.id, 7);
  const impostor = fakeGithub([{ deployments: [deployment(8, 2, { creator: { login: 'mallory' } })], statuses: { 8: [{ state: 'success' }] } }]);
  await assert.rejects(waitForGithubDeployment({ env: { ...env, GIZMODATA_DEPLOYER_LOGIN: 'gizmodata-cloud[bot]' }, environment: 'production', fetch: impostor.fetch, ...clock(), log: quiet }), /has not reported one/);
});

test('pull mode waits for the rollout of the release commit when the run made one', async () => {
  const release = 'fedcba9876543210fedcba9876543210fedcba98';
  const github = fakeGithub([{ deployments: [], statuses: {} }]);
  const { now, sleep } = clock();
  await assert.rejects(
    waitForGithubDeployment({ env: { ...env, DEPLOY_COMMIT_SHA: release }, environment: 'production', fetch: github.fetch, now, sleep, log: quiet, timeoutMs: 10 }),
    DeployError,
  );
  assert.ok(github.requests.every(request => request.url.includes(`sha=${release}`) || !request.url.includes('sha=')));
  assert.ok(github.requests.some(request => request.url.includes(`sha=${release}`)));
});
