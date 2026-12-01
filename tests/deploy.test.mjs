import test from 'node:test';
import assert from 'node:assert/strict';
import { DeployError, createClient, deployAndWait, deployBody, pushCredential, settings } from '../scripts/deploy.mjs';

const env = {
  GIZMODATA_API_URL: 'https://cloud.example.com/api',
  GIZMODATA_APP_ID: '6f1c0f9e-0000-4000-8000-000000000001',
  GIZMODATA_APP_ENVIRONMENT: 'dev',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.example/abc?api-version=2.0',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
  GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'acme/fi-chargeback',
  GITHUB_RUN_ID: '42',
};
const base = 'https://cloud.example.com/api/apps/6f1c0f9e-0000-4000-8000-000000000001/environments/dev';
const digest = `sha256:${'a'.repeat(64)}`;

// A fake fetch: GitHub's token endpoint plus scripted GizmoData Cloud answers, recording every request.
function fakeFetch(answers) {
  const requests = [];
  let tokens = 0;
  const fetch = async (url, init = {}) => {
    const href = String(url);
    requests.push({ url: href, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
    if (href.startsWith('https://token.actions.example/')) {
      tokens += 1;
      return Response.json({ value: `oidc-${tokens}` });
    }
    const next = answers.shift();
    if (!next) throw new Error(`unexpected request ${href}`);
    if (next instanceof Error) throw next;
    return new Response(next.body === undefined ? '' : JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  return { fetch, requests };
}

const quiet = () => {};

test('settings name every missing variable and require an OIDC token', () => {
  assert.throws(() => settings({}), /GIZMODATA_API_URL, GIZMODATA_APP_ID, GIZMODATA_APP_ENVIRONMENT/);
  assert.throws(() => settings({ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined }), /id-token: write/);
  assert.throws(() => settings({ ...env, GIZMODATA_API_URL: 'http://cloud.example.com/api' }), /https/);
  assert.throws(() => settings({ ...env, GIZMODATA_APP_ENVIRONMENT: 'staging' }), /dev or production/);
  assert.equal(settings({ ...env, GIZMODATA_API_URL: 'https://cloud.example.com/api/' }).environmentUrl, base);
});

test('the OIDC token is requested with the API URL as its audience and sent as a bearer token, masked', async () => {
  const { fetch, requests } = fakeFetch([{ body: { registry: 'r.example.com', username: 'AWS', password: 'pw', repository: 'r.example.com/apps/x' } }]);
  const lines = [];
  const client = createClient({ env, fetch, log: line => lines.push(line) });
  await pushCredential({ client, env, log: line => lines.push(line) });
  const tokenUrl = new URL(requests[0].url);
  assert.equal(tokenUrl.searchParams.get('audience'), 'https://cloud.example.com/api');
  assert.equal(tokenUrl.searchParams.get('api-version'), '2.0');
  assert.equal(requests[0].headers.Authorization, 'bearer request-token');
  assert.equal(requests[1].url, `${base}/push-credential`);
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].headers.Authorization, 'Bearer oidc-1');
  assert.deepEqual(lines, ['::add-mask::oidc-1', '::add-mask::pw']);
});

test('a push credential must be complete, for IMAGE_REPOSITORY, inside its registry', async () => {
  const good = { registry: 'r.example.com', username: 'AWS', password: 'pw', repository: 'r.example.com/apps/x' };
  const run = async (body, extra = {}) => {
    const { fetch } = fakeFetch([{ body }]);
    return pushCredential({ client: createClient({ env, fetch, log: quiet }), env: { ...env, ...extra }, log: quiet });
  };
  assert.deepEqual(await run(good, { IMAGE_REPOSITORY: 'r.example.com/apps/x' }), good);
  await assert.rejects(run({ ...good, password: '' }), /lacks password/);
  await assert.rejects(run(good, { IMAGE_REPOSITORY: 'r.example.com/apps/other' }), /IMAGE_REPOSITORY is r\.example\.com\/apps\/other/);
  await assert.rejects(run({ ...good, repository: 'evil.example.com/apps/x' }), /not in its registry/);
});

test('the deploy body pins the image by digest and names the commit, version and run', () => {
  assert.deepEqual(deployBody({ image: `r.example.com/apps/x@${digest}`, env, version: '0.1.0' }), {
    image: `r.example.com/apps/x@${digest}`,
    commit_sha: env.GITHUB_SHA,
    version: '0.1.0',
    run_url: 'https://github.com/acme/fi-chargeback/actions/runs/42',
  });
  assert.throws(() => deployBody({ image: 'r.example.com/apps/x:latest', env, version: '0.1.0' }), /pinned by digest/);
  assert.throws(() => deployBody({ image: 'r.example.com/apps/x@', env, version: '0.1.0' }), /pinned by digest/);
  assert.throws(() => deployBody({ image: `r.example.com/apps/x@${digest}`, env: { ...env, GITHUB_SHA: 'main' }, version: '0.1.0' }), /commit SHA/);
});

function clock() {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
}

test('a deploy is polled every 5 s until it succeeds', async () => {
  const { fetch, requests } = fakeFetch([
    { status: 202, body: { id: 'd1', status: 'pending' } },
    { body: { id: 'd1', status: 'running' } },
    { body: { id: 'd1', status: 'running' } },
    { body: { id: 'd1', status: 'succeeded' } },
  ]);
  const { now, sleep } = clock();
  const sleeps = [];
  const result = await deployAndWait({ client: createClient({ env, fetch, log: quiet }), body: { image: 'x' }, now, sleep: async ms => { sleeps.push(ms); await sleep(ms); }, log: quiet });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(sleeps, [5000, 5000, 5000]);
  assert.equal(requests[1].url, `${base}/deploys`);
  assert.deepEqual(requests[1].body, { image: 'x' });
  assert.equal(requests[2].url, `${base}/deploys/d1`);
  assert.equal(requests[2].method, 'GET');
});

test('a failed deploy fails the run with its message', async () => {
  const { fetch } = fakeFetch([{ status: 202, body: { id: 'd2', status: 'pending' } }, { body: { id: 'd2', status: 'failed', message: 'readiness probe failed' } }]);
  const { now, sleep } = clock();
  await assert.rejects(deployAndWait({ client: createClient({ env, fetch, log: quiet }), body: {}, now, sleep, log: quiet }), error => {
    assert.ok(error instanceof DeployError);
    assert.equal(error.message, 'Deploy d2 failed: readiness probe failed');
    return true;
  });
});

test('a deploy that never finishes stops after 10 minutes', async () => {
  const answers = [{ status: 202, body: { id: 'd3', status: 'pending' } }];
  for (let i = 0; i < 200; i += 1) answers.push({ body: { id: 'd3', status: 'running' } });
  const { fetch, requests } = fakeFetch(answers);
  const { now, sleep } = clock();
  await assert.rejects(deployAndWait({ client: createClient({ env, fetch, log: quiet }), body: {}, now, sleep, log: quiet }), /did not finish within 10 minutes \(last status: running\)/);
  // 1 token + 1 POST + 120 polls (10 minutes at 5 s).
  assert.equal(requests.length, 122);
});

test('a refused deploy shows the API\'s reason; 5xx and network errors while polling are retried', async () => {
  const refused = fakeFetch([{ status: 403, body: { detail: 'token environment does not match' } }]);
  await assert.rejects(
    deployAndWait({ client: createClient({ env, fetch: refused.fetch, log: quiet }), body: {}, ...clock(), log: quiet }),
    /HTTP 403 to POST …\/deploys: token environment does not match/,
  );
  const flaky = fakeFetch([
    { status: 202, body: { id: 'd4', status: 'pending' } },
    { status: 502, body: undefined },
    new TypeError('fetch failed'),
    { body: { id: 'd4', status: 'succeeded' } },
  ]);
  const result = await deployAndWait({ client: createClient({ env, fetch: flaky.fetch, log: quiet }), body: {}, ...clock(), log: quiet });
  assert.equal(result.status, 'succeeded');
  const gone = fakeFetch([{ status: 202, body: { id: 'd5', status: 'pending' } }, { status: 404, body: { detail: 'Deploy not found' } }]);
  await assert.rejects(deployAndWait({ client: createClient({ env, fetch: gone.fetch, log: quiet }), body: {}, ...clock(), log: quiet }), /HTTP 404 .*Deploy not found/);
});

test('a 401 fetches a new OIDC token and tries once more', async () => {
  const { fetch, requests } = fakeFetch([
    { status: 202, body: { id: 'd6', status: 'pending' } },
    { status: 401, body: { detail: 'expired' } },
    { body: { id: 'd6', status: 'succeeded' } },
  ]);
  await deployAndWait({ client: createClient({ env, fetch, log: quiet }), body: {}, ...clock(), log: quiet });
  const bearers = requests.filter(r => r.url.startsWith(base)).map(r => r.headers.Authorization);
  assert.deepEqual(bearers, ['Bearer oidc-1', 'Bearer oidc-1', 'Bearer oidc-2']);
  const twice = fakeFetch([{ status: 401, body: {} }, { status: 401, body: { detail: 'wrong repository' } }]);
  await assert.rejects(pushCredential({ client: createClient({ env, fetch: twice.fetch, log: quiet }), env, log: quiet }), /HTTP 401 .*wrong repository/);
});

test('a run that made a release commit deploys that commit (DEPLOY_COMMIT_SHA), not the one that started it', () => {
  const release = 'fedcba9876543210fedcba9876543210fedcba98';
  assert.equal(deployBody({ image: `r.example.com/apps/x@${digest}`, env: { ...env, DEPLOY_COMMIT_SHA: release }, version: '0.1.1' }).commit_sha, release);
  assert.equal(deployBody({ image: `r.example.com/apps/x@${digest}`, env: { ...env, DEPLOY_COMMIT_SHA: '' }, version: '0.1.0' }).commit_sha, env.GITHUB_SHA);
  assert.throws(() => deployBody({ image: `r.example.com/apps/x@${digest}`, env: { ...env, DEPLOY_COMMIT_SHA: 'HEAD' }, version: '0.1.1' }), /commit SHA/);
});
