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
//
// Environment: GIZMODATA_API_URL, GIZMODATA_APP_ID, GIZMODATA_APP_ENVIRONMENT (GitHub environment variables set
// by GizmoData Cloud), IMAGE_REPOSITORY (optional, checked against the credential's), and GitHub's own
// ACTIONS_ID_TOKEN_REQUEST_URL / ACTIONS_ID_TOKEN_REQUEST_TOKEN (present when the job has `id-token: write`),
// GITHUB_SHA, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT.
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
 * The deploy request's body.
 * @param {{ image: string, env: Record<string, string | undefined>, version: string }} options
 */
export function deployBody({ image, env, version }) {
  if (!DIGEST_IMAGE.test(image)) throw new DeployError(`The image must be pinned by digest (<repository>@sha256:<64 hex>), not ${image}.`);
  if (!/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? '')) throw new DeployError('GITHUB_SHA is not a commit SHA.');
  return {
    image,
    commit_sha: env.GITHUB_SHA,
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

function dockerLogin({ registry, username, password }) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['login', '--username', username, '--password-stdin', registry], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new DeployError(`docker login to ${registry} failed (exit ${code}).`))));
    child.stdin.end(password);
  });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { image: { type: 'string' } } });
  const [command] = positionals;
  const env = process.env;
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
  throw new DeployError('Usage: node scripts/deploy.mjs login | deploy --image <repository>@sha256:<digest>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.log(`::error title=Deploy to GizmoData Cloud failed::${error.message}`);
    process.exit(1);
  });
}
