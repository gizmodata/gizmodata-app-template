// Talks to GizmoData Cloud from the Deploy workflow (.github/workflows/deploy.yml). The repository holds no
// credential: every call carries the workflow run's GitHub OIDC token (audience = GIZMODATA_API_URL), which
// GizmoData Cloud accepts only from this repository, for the GitHub environment and branch of the app
// environment it names.
//
//   node scripts/deploy.mjs login
//       POST …/push-credential, mask the password, `docker login` with it (password on stdin), and write
//       `repository=<image repository>` to $GITHUB_OUTPUT.
//   node scripts/deploy.mjs deploy --image <repository>@sha256:<digest>
//       POST …/deploys, then poll GET …/deploys/{id} every 5 s for up to 10 minutes until the rollout succeeds
//       (exit 0) or fails (exit 1, with GizmoData Cloud's message).
//   node scripts/deploy.mjs wait-github-deployment --environment <dev|production>
//       Pull mode (a private GizmoData Cloud deployment pulls the image itself): wait, up to 10 minutes, until
//       the newest GitHub deployment of this commit (DEPLOY_COMMIT_SHA, else GITHUB_SHA) to that environment reports success (exit 0)
//       or failure/error (exit 1). Uses GITHUB_TOKEN (deployments: read), GITHUB_API_URL, GITHUB_REPOSITORY, and
//       GIZMODATA_DEPLOYER_LOGIN (optional: the login of GizmoData Cloud's GitHub App, e.g. "<slug>[bot]").
//       Only GizmoData Cloud's deployments count (task "gizmodata-rollout"): GitHub creates its own deployment for
//       every job that names an environment, and that one says nothing about the rollout.
//
// The first two are the push mode (GIZMODATA_DEPLOY_MODE unset or "push"), where GitHub's runners reach
// GizmoData Cloud's API.
//
// Environment: GIZMODATA_API_URL, GIZMODATA_APP_ID, GIZMODATA_APP_ENVIRONMENT (GitHub environment variables set
// by GizmoData Cloud), IMAGE_REPOSITORY (optional, checked against the credential's), and GitHub's own
// ACTIONS_ID_TOKEN_REQUEST_URL / ACTIONS_ID_TOKEN_REQUEST_TOKEN (present when the job has `id-token: write`),
// GITHUB_SHA, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT. DEPLOY_COMMIT_SHA, when set, is the
// commit being deployed instead of GITHUB_SHA: a production run that bumped the version deploys its own release
// commit, the child of the commit that started the run.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const POLL_INTERVAL_MS = 5_000;
export const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const ENVIRONMENTS = new Set(['dev', 'production']);
const DIGEST_IMAGE = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

export class DeployError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeployError';
  }
}

/**
 * The settings every call needs, checked, with a message naming whatever is missing.
 * @param {Record<string, string | undefined>} env
 */
export function settings(env) {
  const missing = ['GIZMODATA_API_URL', 'GIZMODATA_APP_ID', 'GIZMODATA_APP_ENVIRONMENT'].filter(name => !env[name]);
  if (missing.length) {
    throw new DeployError(`Missing GitHub environment variable(s) ${missing.join(', ')}. GizmoData Cloud sets them on the repository's dev and production environments when it creates the app; this job must run in one of those environments.`);
  }
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new DeployError('No GitHub OIDC token is available: the job needs `permissions: id-token: write`.');
  }
  const apiUrl = env.GIZMODATA_API_URL.replace(/\/+$/, '');
  if (!apiUrl.startsWith('https://')) throw new DeployError('GIZMODATA_API_URL must be an https URL.');
  if (!ENVIRONMENTS.has(env.GIZMODATA_APP_ENVIRONMENT)) throw new DeployError('GIZMODATA_APP_ENVIRONMENT must be dev or production.');
  return {
    apiUrl,
    audience: env.GIZMODATA_API_URL,
    environmentUrl: `${apiUrl}/apps/${encodeURIComponent(env.GIZMODATA_APP_ID)}/environments/${env.GIZMODATA_APP_ENVIRONMENT}`,
  };
}

/**
 * A client for GizmoData Cloud's app endpoints, authenticated with the run's GitHub OIDC token. The token is
 * fetched again when GizmoData Cloud answers 401 (a long poll can outlive it).
 * @param {{ env: Record<string, string | undefined>, fetch?: typeof fetch, log?: (line: string) => void }} options
 */
export function createClient({ env, fetch: fetchImpl = fetch, log = line => console.log(line) }) {
  const config = settings(env);
  let token = null;

  async function oidcToken() {
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    url.searchParams.set('audience', config.audience);
    const response = await fetchImpl(url, { headers: { Authorization: `bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
    if (!response.ok) throw new DeployError(`GitHub refused an OIDC token (HTTP ${response.status}).`);
    const { value } = await response.json();
    if (typeof value !== 'string' || !value) throw new DeployError('GitHub answered without an OIDC token.');
    log(`::add-mask::${value}`);
    return value;
  }

  async function call(method, path, body) {
    for (let attempt = 0; ; attempt += 1) {
      token ??= await oidcToken();
      const response = await fetchImpl(`${config.environmentUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (response.status === 401 && attempt === 0) {
        token = null;
        continue;
      }
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON: described by its status below.
      }
      if (!response.ok) {
        const detail = typeof json?.detail === 'string' ? json.detail : json?.detail ? JSON.stringify(json.detail) : null;
        const error = new DeployError(`GizmoData Cloud answered HTTP ${response.status} to ${method} …${path}${detail ? `: ${detail}` : ''}`);
        error.status = response.status;
        throw error;
      }
      return json;
    }
  }

  return { config, call };
}

/**
 * Get a push credential for this app environment's image repository.
 * @returns {Promise<{ registry: string, username: string, password: string, repository: string, expires_at?: string }>}
 */
export async function pushCredential({ client, env, log = line => console.log(line) }) {
  const credential = await client.call('POST', '/push-credential');
  const missing = ['registry', 'username', 'password', 'repository'].filter(name => typeof credential?.[name] !== 'string' || !credential[name]);
  if (missing.length) throw new DeployError(`GizmoData Cloud's push credential lacks ${missing.join(', ')}.`);
  log(`::add-mask::${credential.password}`);
  const expected = env.IMAGE_REPOSITORY?.replace(/\/+$/, '');
  if (expected && expected !== credential.repository) {
    throw new DeployError(`The push credential is for ${credential.repository}, but this environment's IMAGE_REPOSITORY is ${expected}. Ask a GizmoData Cloud administrator to check the app's settings.`);
  }
  if (!credential.repository.startsWith(`${credential.registry}/`)) {
    throw new DeployError(`The push credential's repository ${credential.repository} is not in its registry ${credential.registry}.`);
  }
  return credential;
}

/**
 * The commit this run deploys: DEPLOY_COMMIT_SHA (the run's own release commit) or else GITHUB_SHA.
 * @param {Record<string, string | undefined>} env
 * @returns {string | undefined}
 */
export function deployCommit(env) {
  return env.DEPLOY_COMMIT_SHA || env.GITHUB_SHA;
}

/**
 * The deploy request's body.
 * @param {{ image: string, env: Record<string, string | undefined>, version: string }} options
 */
export function deployBody({ image, env, version }) {
  if (!DIGEST_IMAGE.test(image)) throw new DeployError(`The image must be pinned by digest (<repository>@sha256:<64 hex>), not ${image}.`);
  const commit = deployCommit(env);
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new DeployError('GITHUB_SHA (or DEPLOY_COMMIT_SHA) is not a commit SHA.');
  return {
    image,
    commit_sha: commit,
    version,
    run_url: `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  };
}

/**
 * Start a deploy and wait for its result.
 * @param {{ client: ReturnType<typeof createClient>, body: object, sleep?: (ms: number) => Promise<void>, now?: () => number, log?: (line: string) => void, intervalMs?: number, timeoutMs?: number }} options
 * @returns {Promise<{ id: string, status: string, message?: string }>}
 */
export async function deployAndWait({ client, body, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, log = line => console.log(line), intervalMs = POLL_INTERVAL_MS, timeoutMs = POLL_TIMEOUT_MS }) {
  const started = await client.call('POST', '/deploys', body);
  if (typeof started?.id !== 'string' || !started.id) throw new DeployError('GizmoData Cloud accepted the deploy without an id.');
  log(`Deploy ${started.id} started (${started.status ?? 'pending'}).`);
  const deadline = now() + timeoutMs;
  let last = started.status;
  for (;;) {
    if (started.status === 'succeeded' || started.status === 'failed') return finish(started);
    if (now() >= deadline) throw new DeployError(`Deploy ${started.id} did not finish within ${Math.round(timeoutMs / 60000)} minutes (last status: ${last ?? 'unknown'}). It may still finish; see the app's page in GizmoData Cloud.`);
    await sleep(intervalMs);
    let current;
    try {
      current = await client.call('GET', `/deploys/${encodeURIComponent(started.id)}`);
    } catch (error) {
      // A brief outage or a rolling update of GizmoData Cloud must not fail the run: keep polling until the
      // deadline. A 4xx other than 401 (retried inside call) is final.
      if (error instanceof DeployError && error.status && error.status < 500) throw error;
      log(`Could not read the deploy's status (${error.message}); trying again.`);
      continue;
    }
    if (current?.status !== last) log(`Deploy ${started.id}: ${current?.status}${current?.message ? ` (${current.message})` : ''}`);
    last = current?.status;
    if (last === 'succeeded' || last === 'failed') return finish({ ...current, id: started.id });
  }

  function finish(result) {
    if (result.status === 'failed') throw new DeployError(`Deploy ${result.id} failed: ${result.message ?? 'no message'}`);
    log(`Deploy ${result.id} succeeded.`);
    return result;
  }
}

export const ROLLOUT_TASK = 'gizmodata-rollout';
const GITHUB_DONE = new Set(['success', 'inactive']);
const GITHUB_FAILED = new Set(['failure', 'error']);

/**
 * Pull mode: wait for GizmoData Cloud's report of the rollout, a GitHub deployment of this commit to this
 * environment with task "gizmodata-rollout" (and, when GIZMODATA_DEPLOYER_LOGIN is set, created by that login).
 * Every other deployment is ignored, above all the one GitHub creates for the workflow job itself (task
 * "deploy", creator github-actions[bot], success as soon as the job ends). The newest matching deployment counts (a rerun of the same commit adds a new one). Its newest status
 * decides: success ends the wait; failure or error fails it; anything else (none yet, queued, pending,
 * in_progress) keeps waiting. `inactive` counts as success: GitHub marks a deployment inactive only after it
 * succeeded and a later one to the same environment replaced it.
 * @param {{ env: Record<string, string | undefined>, environment: string, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, now?: () => number, log?: (line: string) => void, intervalMs?: number, timeoutMs?: number }} options
 * @returns {Promise<{ id: number, state: string, url?: string }>}
 */
export async function waitForGithubDeployment({ env, environment, fetch: fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, log = line => console.log(line), intervalMs = POLL_INTERVAL_MS, timeoutMs = POLL_TIMEOUT_MS }) {
  if (!ENVIRONMENTS.has(environment)) throw new DeployError('--environment must be dev or production.');
  const missing = ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_SHA'].filter(name => !env[name]);
  if (missing.length) throw new DeployError(`Missing ${missing.join(', ')}.`);
  const commit = deployCommit(env);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new DeployError('GITHUB_SHA (or DEPLOY_COMMIT_SHA) is not a commit SHA.');
  const api = (env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  async function get(path) {
    const response = await fetchImpl(`${api}/repos/${env.GITHUB_REPOSITORY}${path}`, { headers });
    if (!response.ok) {
      const error = new DeployError(`GitHub answered HTTP ${response.status} to GET ${path}.`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  const query = `?sha=${commit}&environment=${encodeURIComponent(environment)}&task=${ROLLOUT_TASK}&per_page=100`;
  const deployer = env.GIZMODATA_DEPLOYER_LOGIN || null;
  // Checked here too, not only by the query: the filter is what keeps the job's own deployment out.
  const isRollout = d => d?.task === ROLLOUT_TASK && (!deployer || d?.creator?.login === deployer);
  const deadline = now() + timeoutMs;
  let last = null;
  for (;;) {
    try {
      const deployments = await get(`/deployments${query}`);
      // The API lists newest first; sort anyway, by creation time then id.
      const newest = deployments.filter(isRollout).sort((a, b) => (Date.parse(b.created_at) - Date.parse(a.created_at)) || (b.id - a.id))[0];
      if (newest) {
        const statuses = await get(`/deployments/${newest.id}/statuses?per_page=1`);
        const state = statuses[0]?.state ?? 'pending';
        const seen = `${newest.id}:${state}`;
        if (seen !== last) log(`GitHub deployment ${newest.id} (${environment}): ${state}${statuses[0]?.description ? ` (${statuses[0].description})` : ''}`);
        last = seen;
        if (GITHUB_DONE.has(state)) return { id: newest.id, state, url: statuses[0]?.environment_url || undefined };
        if (GITHUB_FAILED.has(state)) throw new DeployError(`The rollout of this commit to ${environment} failed: ${(statuses[0]?.description || state).replace(/\.$/, "")}. See the repository's Environments / Deployments, and the app's page in GizmoData Cloud.`);
      } else if (last === null) {
        log(`Waiting for GizmoData Cloud to pick up this commit for ${environment}…`);
        last = 'none';
      }
    } catch (error) {
      // GitHub's own hiccups (5xx, network) are retried until the deadline; a refusal (4xx) is final.
      if (error instanceof DeployError && (!error.status || error.status < 500)) throw error;
      log(`Could not read GitHub deployments (${error.message}); trying again.`);
    }
    if (now() >= deadline) {
      throw new DeployError(`No finished rollout of this commit to ${environment} within ${Math.round(timeoutMs / 60000)} minutes${last && last !== 'none' ? ` (last: ${last.split(':')[1]})` : ' (GizmoData Cloud has not reported one)'}. It may still finish; see the app's page in GizmoData Cloud.`);
    }
    await sleep(intervalMs);
  }
}

function dockerLogin({ registry, username, password }) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['login', '--username', username, '--password-stdin', registry], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new DeployError(`docker login to ${registry} failed (exit ${code}).`))));
    child.stdin.end(password);
  });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { image: { type: 'string' }, environment: { type: 'string' } } });
  const [command] = positionals;
  const env = process.env;
  if (command === 'wait-github-deployment') {
    await waitForGithubDeployment({ env, environment: values.environment ?? '' });
    return;
  }
  const client = createClient({ env });
  if (command === 'login') {
    const credential = await pushCredential({ client, env });
    await dockerLogin(credential);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `repository=${credential.repository}\n`);
    console.log(`Logged in to ${credential.registry}; pushing to ${credential.repository}${credential.expires_at ? ` (credential expires ${credential.expires_at})` : ''}.`);
    return;
  }
  if (command === 'deploy' && values.image) {
    const root = join(fileURLToPath(import.meta.url), '..', '..');
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    await deployAndWait({ client, body: deployBody({ image: values.image, env, version }) });
    return;
  }
  throw new DeployError('Usage: node scripts/deploy.mjs login | deploy --image <repository>@sha256:<digest> | wait-github-deployment --environment <dev|production>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.log(`::error title=Deploy to GizmoData Cloud failed::${error.message}`);
    process.exit(1);
  });
}
