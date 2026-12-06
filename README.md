# GizmoData App Template

<!-- gizmodata-cloud-link -->

`gizmodata-app-template` is a web app created with **GizmoData Cloud App Factory**: Next.js 16 (App Router),
React 19 and Auth.js, signing people in with their GizmoData Cloud account and reading and writing data on a
Hardcharger cluster. GizmoData Cloud builds nothing for you here: you own this repository and may change
anything in it. What GizmoData Cloud owns is where the app runs (the pod, its network rules, its sign-in client
and its database credentials).

## How it deploys

| Branch | Environment | URL |
| --- | --- | --- |
| `dev` | dev | `https://<app>-dev.<your organization's apps domain>` |
| `main` | production | `https://<app>.<your organization's apps domain>` |

The URLs are on the app's page in GizmoData Cloud (**Apps**).

- **Push to `dev`** to deploy the dev environment. **Merge a pull request from `dev` into `main`** to deploy
  production; that is a release, numbered for you (see [Versioning and releases](#versioning-and-releases)).
- The **Deploy** workflow (`.github/workflows/deploy.yml`) runs the tests and builds the image (linux/arm64) on
  an Arm runner. What happens next depends on the environment's deploy mode (the `GIZMODATA_DEPLOY_MODE`
  variable, set by GizmoData Cloud):

  | Mode | Used when | What the run does |
  | --- | --- | --- |
  | **push** (or unset) | GitHub's runners can reach GizmoData Cloud's API | Pushes the image to GizmoData Cloud's registry and asks GizmoData Cloud to roll it out, then waits for the answer: a rollout that fails (the app doesn't start, `/healthz` doesn't answer) fails the run, with the reason. |
  | **pull** | GizmoData Cloud runs in a private network GitHub can't reach | Pushes the image, tagged with the commit SHA, to the environment's registry and ends. GizmoData Cloud picks it up within a minute, rolls it out, and reports the result as a **GitHub deployment on the commit** (the repository's **Environments** / **Deployments**). |

  A production release (the `release` job) is tagged and published only after the rollout succeeded, in both
  modes: in pull mode the job waits up to 10 minutes for GizmoData Cloud's GitHub deployment (task
  `gizmodata-rollout`) to report success. GitHub also records a deployment for the workflow job itself; that
  one says nothing about the rollout and is ignored.
- **The repository's first commit doesn't deploy.** When GizmoData Cloud creates the repository, `main` first
  holds the template exactly as it is; its Deploy run ends at once, green, with "Not deployed: this commit is the
  template before GizmoData Cloud named the app". GizmoData Cloud's next commit names the app (`package.json`,
  `README.md`, where it also puts an "Open in GizmoData Cloud" link to the app's page under the title), and that
  run is the first deploy.
- **No credentials live in this repository.** Every run authenticates with its own GitHub OIDC token, accepted
  only from this repository, for the GitHub environment (`dev` or `production`) matching the branch: by
  GizmoData Cloud in push mode (the registry credential it hands back is good for that one image repository for
  15 minutes), by the environment's AWS role in pull mode (it may push only to that environment's image
  repository). Database credentials never go to GitHub at all.
- The GitHub environments `dev` and `production` carry these variables, set by GizmoData Cloud when it created
  the app. Don't change them:

  | Variable | What it is |
  | --- | --- |
  | `GIZMODATA_DEPLOY_MODE` | `push` (or unset) or `pull` |
  | `GIZMODATA_API_URL` | GizmoData Cloud's API (push mode) |
  | `GIZMODATA_APP_ID` | this app's id |
  | `GIZMODATA_APP_ENVIRONMENT` | `dev` or `production` |
  | `IMAGE_REPOSITORY` | where the environment's images go |
  | `AWS_ROLE_ARN`, `AWS_REGION` | the role that may push to `IMAGE_REPOSITORY`, and its region (pull mode) |
  | `GIZMODATA_DEPLOYER_LOGIN` | optional: GizmoData Cloud's GitHub App login; the release waits only for its deployments (pull mode) |

- The image must listen on `PORT` (3000) and answer `GET /healthz` with 200. It runs as an unprivileged user
  (uid 10001) with a **read-only file system**: only `/tmp` is writable, and it is emptied when the pod restarts.
  Keep no state in the pod (sessions are in signed cookies, data in Hardcharger), so any copy of the app can
  answer any request.

On the app's page in GizmoData Cloud you can **Stop** and **Start** each environment (Start runs the version
deployed last), change its size and who may reach it, **Reset database credentials**, and see its last deploy and
deploy history. Redeploy and roll back aren't available there yet: push a new commit to deploy again (or rerun the
latest Deploy run on GitHub), and revert a commit to go back.

## What the app gets at run time

GizmoData Cloud mounts these files, read-only, in `/var/run/gizmodata-app/`. When it replaces one (for example
**Reset database credentials** on the app's page), the new value appears in the same file without a restart.
The app reads them again for every new database connection and every sign-in request
([`lib/runtime-config.mjs`](lib/runtime-config.mjs)); never keep their values for the life of the process.

| File | What it holds |
| --- | --- |
| `database.json` | `{"hostname", "port", "use_tls", "tls_server_name", "catalog", "schema", "username", "sample_schema"}`: the Hardcharger cluster (usually its address inside the Kubernetes cluster, port 31337), the app environment's own schema and its service user. With `use_tls`, the server's certificate is always verified: against `tls_server_name` when present (the certificate's name differs from the in-cluster address), else against `hostname` |
| `database-password` | that user's password |
| `oidc.json` | `{"issuer", "client_id", "client_secret", "redirect_uri"}`: the app environment's sign-in client |
| `auth-secret` | Auth.js's secret (it encrypts the session cookie) |

And these environment variables: `PORT`, `APP_NAME`, `APP_ENVIRONMENT` (`dev` or `production`), `APP_URL`
(the public URL), `APP_COMMIT_SHA`, `APP_VERSION`, `APP_REPOSITORY_URL`, `APP_CLOUD_URL` (the app's page in
GizmoData Cloud, linked from the About dialog as "Open in GizmoData Cloud"; the link is left out when it is unset),
`NODE_ENV=production`. Credentials of your own (an API key, a service-account file) come as
[Secrets](#secrets).

## Secrets

Your app's own credentials (an API key, an SMTP password, a service-account file) are set in GizmoData Cloud, never
in this repository: on the app's page, each environment has a **Secrets** section where you map a secret to the app
as an **environment variable** or a **file**. dev and production are mapped separately, so dev can use a test key
and production the live one under the same name.

- **A variable** mapped as `STRIPE_API_KEY` is `process.env.STRIPE_API_KEY`:

  ```ts
  const stripeKey = process.env.STRIPE_API_KEY;
  if (!stripeKey) throw new Error("STRIPE_API_KEY is not set");
  ```

- **A file** mapped as `service-account.json` is `/var/run/gizmodata-app-secrets/service-account.json`
  (read-only). When an environment has at least one secret mapped, `APP_SECRETS_DIR` names that folder. Read files
  with `readSecretFile` from [`lib/runtime-config.mjs`](lib/runtime-config.mjs), which takes a bare file name
  (no `/`) and says what is missing when the folder or the file isn't there:

  ```ts
  import { readSecretFile } from "@/lib/runtime-config.mjs";

  const serviceAccount = JSON.parse(readSecretFile("service-account.json"));
  ```

- **Server code only.** Read secrets in route handlers, server actions and server components, when a request
  needs them, and never send one to the browser (in a page, a client component's props or a response). A
  `NEXT_PUBLIC_` variable can't carry one anyway: Next.js writes those into the public JavaScript bundle during
  `next build`, and the build has no secrets.
- **Run time only.** Secrets reach the running pods, not the image build (`next build` in the Deploy workflow), so
  code that runs during the build, such as a page Next.js prerenders, sees none. A secret the build itself needs (a
  token for a private package registry) belongs in this repository's GitHub Actions secrets. The Deploy workflow
  passes none today: add it to the steps that use it, and to `docker build` as a build secret, never a build
  argument (build arguments stay in the image).
- **A change restarts the environment.** Saving a mapping, or a new value for a mapped secret, restarts that
  environment's pods; a stopped or asleep environment gets it when it next starts. Unlike the files in
  `/var/run/gizmodata-app/`, secrets never change under a running pod.
- Values are text, up to 32 KiB each, at most 24 per environment. Names GizmoData Cloud sets or reserves (the
  variables in [What the app gets at run time](#what-the-app-gets-at-run-time), `APP_SECRETS_DIR`, names starting
  with `GIZMODATA_`) are refused. Anyone who can push to this repository can read what the app gets, so give each
  secret no wider a scope than the apps that use it.

**Locally**, supply the same names. Put variables, and `APP_SECRETS_DIR`, in `.env.local` (ignored by git;
`npm run dev` reads it), and the files in `.gizmodata-local/secrets/` (ignored by git with the rest of
`.gizmodata-local/`). `.env.local`:

```
STRIPE_API_KEY=local-placeholder-not-a-key
APP_SECRETS_DIR=.gizmodata-local/secrets
```

Then start the app as in [Run it locally](#run-it-locally).

## Sign-in

People sign in with **GizmoData Cloud** ([`auth.ts`](auth.ts)). Who may sign in is decided there: members of
your organization with at least the reader role on the app's project environment; anyone else sees "You don't
have access to this app" on GizmoData Cloud's sign-in page. The session holds the person's **email** (the key for
users: key any user records of your own by email), name and role (`admin`, `writer` or `reader` on the project
environment). Use the role to decide what a person may do in your app if you need to; the template only shows
it. The session also keeps `sub`, the person's id in GizmoData Cloud, as a hint only: it changes if your
organization moves to another GizmoData Cloud deployment, the email doesn't.

**How long a session lasts.** At most **8 hours** from sign-in, however often the app is used; then the person
signs in again. While it lasts, the app asks GizmoData Cloud **every 10 minutes** whether the person still has
access ([`lib/session-check.mjs`](lib/session-check.mjs)): someone removed from the organization, or no longer a
reader on the project environment, is signed out of the app within 10 minutes, and a changed role reaches the
session the same way. If GizmoData Cloud can't be reached, sessions carry on for up to 30 minutes and then end.
**Reset database credentials** on the app's environment in GizmoData Cloud signs everyone out at once (it replaces the
secret that encrypts sessions).

The session lives in an encrypted `__Host-` cookie (Secure, no Domain), so no other site under the same domain
can set or read it. It also holds the person's GizmoData Cloud access token, for those checks; the token never
reaches the page. Keep the session small: don't add large values (photos, lists) to it.

## Data

The app connects to its Hardcharger cluster (GizmoData's DuckDB 2.0 server) with the
[`@gizmodata/hardcharger`](https://www.npmjs.com/package/@gizmodata/hardcharger) client
([`lib/hardcharger.mjs`](lib/hardcharger.mjs)), as its own service user, one connection per unit of work.
Connections come from a small pool in each pod ([`lib/connection-pool.mjs`](lib/connection-pool.mjs)): up to 4 stay
open between requests, so most queries skip the sign-in (the figures then say "connect 0 ms (pooled)"). An idle
connection sends nothing at all and is closed after 60 seconds unused, and GizmoData Cloud's idle stop counts
statements, not open connections, so the pool never keeps a cluster running. A connection is reused only with the
password it was opened with (after **Reset database credentials** the next request opens a new one), one that
fails is closed, a dead one (the cluster restarted or stopped) is replaced once, and the pod closes them all when it
stops.

| | dev | production |
| --- | --- | --- |
| Schema (the app's own) | `<app>_dev` | `<app>` |
| Service user | `<app>-dev@<apps domain>` | `<app>@<apps domain>` |
| Roles | `<app>_writer_dev` (the user holds it), `<app>_reader_dev` | `<app>_writer`, `<app>_reader` |

(hyphens in the app name become underscores in schema and role names.)

- **The app owns its schema**: it may create, alter and drop tables, views and macros there and change their
  rows. Sessions start in it, but the template names tables in full (`catalog.schema.table`), which is clearer.
- **`tpch_gizmodata`**: the TPC-H sample (scale factor 0.01), shared by every app on the cluster, readable by
  every app. The home page queries it.
- **Anything else is a grant an administrator makes.** To read another schema, ask an administrator of the
  Hardcharger cluster (in GizmoData Cloud, an admin of the cluster's scope) to run, for each environment that
  needs it:

  ```sql
  GRANT SELECT ON SCHEMA <catalog>.<schema> TO <app>_writer_dev;   -- dev
  GRANT SELECT ON SCHEMA <catalog>.<schema> TO <app>_writer;       -- production
  ```

  To let a person read the app's data, an administrator grants them `<app>_reader` (or `<app>_reader_dev`).
  Never put a person's or another app's credentials into the app.

### Query caching

Read-only results go through [`lib/cache.mjs`](lib/cache.mjs), a small in-process cache per pod (fresh for a
TTL, then served stale while one background query refreshes it; concurrent requests share one query; failures
are never cached; `force: true` queries again at once, at most once per key every few seconds). Every
data-backed page should cache its read-only queries this way; see
[`AGENTS.md`](AGENTS.md) for the rules. Writes are never cached; after a write that changes cached data, call
`invalidate()`.

## Pages

- `/`: sign-in, then two queries over `tpch_gizmodata` (top customers by revenue, revenue by nation) with their
  SQL. Each result shows its figures, measured on the server around the database calls: rows, total time, connect
  time and query time, and whether it was queried now or served from the pod's cache (with the original query's
  times and its age). A line at the top counts the page's queries and its time. **Refresh** (per query) and
  **Refresh all** run them again past the cache, at most once every 5 seconds per query in each pod; a refresh
  pressed sooner, or while the query is already running, gets that result.
- **Fast first paint.** Pages never wait for the database before they show: the frame arrives at once and each
  result streams in (showing "Loading…" until it does). Without JavaScript the results can't stream in; the pages
  say so.
- **A stopped cluster.** When the database doesn't answer because its Hardcharger cluster is stopped or starting
  (auto-resume starts it on the app's sign-in, which takes from tens of seconds to a couple of minutes), the pages
  say "The database is waking up (or stopped)" at once, start the cluster in the background, and retry on their
  own (after 5, 10, 15, 20, then 30 seconds, eight times), with a **Refresh now** button. The hint to check the app's roles is shown only for a permission error
  or a table the app can't see ([`lib/database-errors.mjs`](lib/database-errors.mjs)).
- `/notes`: creates a `notes` table in the app's own schema if it isn't there, and adds and lists notes: proof
  that the app can write to its schema. Its read is never cached; it shows the same figures and a **Refresh**.
- **About** (in the header, signed in only): version, environment, commit, repository link.
- `/healthz`: 200 for the platform's probes; never touches the database.

## Metrics

Each copy of the app serves Prometheus metrics on a second port, **9464** (`GET /metrics`; anything else is a 404),
started once per server process from [`instrumentation.ts`](instrumentation.ts) ([`lib/metrics.mjs`](lib/metrics.mjs)).
GizmoData Cloud's Prometheus scrapes it straight from the pod every 30 seconds and shows it on the app's
**Monitoring** tab next to CPU, memory and traffic. The port is never routed to the internet, and a scrape never
wakes an asleep app.

GizmoData Cloud collects **only** these series and drops everything else the endpoint serves:

| Metric | What it measures |
| --- | --- |
| `nodejs_eventloop_lag_p99_seconds` | Event-loop lag (p99) |
| `nodejs_heap_size_used_bytes` | Heap in use |
| `nodejs_gc_duration_seconds` (`_sum`, `_count`, label `kind`) | Time spent in garbage collection |
| `app_db_query_duration_seconds{outcome="ok"\|"error"}` | Each Hardcharger unit of work (`withConnection`, `queryRows`, `timedQueryRows`): getting a connection plus the statements |
| `app_db_pool_wait_seconds` | Getting a connection: 0 when the pod's pool had one open, otherwise the time to open one (failed opens included) |
| `app_server_errors_total{route, route_type}` | Errors thrown while serving a request ([`onRequestError`](instrumentation.ts)), by route pattern (`/notes`, never a URL) and kind (`render`, `route`, `action`, `proxy`). Next.js still logs each error as before. |
| `app_web_vital_seconds{name}`, `app_web_vital_cls` | Core Web Vitals (TTFB, FCP, LCP, INP; CLS) from signed-in visitors' browsers ([`app/components/web-vitals.tsx`](app/components/web-vitals.tsx) → `POST /api/vitals`). Only the name and value are sent: no page or URL. |

Histograms are collected with their `_bucket`, `_sum` and `_count` series (garbage collection: `_sum` and `_count`
only), and only the labels shown here are kept. A scrape fails if the endpoint answers with a redirect, a body over
256 KiB, or more than 500 of these series, so keep `route` values to your app's route patterns.

`/api/vitals` accepts only those five names from a signed-in visitor, refuses bodies over 256 bytes, and clamps
values (times to 0–60 s, CLS to 0–10). Set `METRICS_PORT` to use another port, or `METRICS_PORT=0` to turn the
listener off (GizmoData Cloud looks on 9464).

The endpoint also serves the Prometheus client's other default metrics (`process_*`, more `nodejs_*`), and you may
register your own on `metricsRegistry()` from `lib/metrics.mjs` for your own tools to scrape. GizmoData Cloud's
Monitoring tab doesn't collect them. The client is `@prometheus-io/client`, the Prometheus project's renamed
`prom-client`.

## Run it locally

Use Node 26 (or 24). You need a Hardcharger cluster to connect to: one in GizmoData Cloud, or a local
`hardcharger-server`.

1. Put the files GizmoData Cloud would mount into `.gizmodata-local/` (ignored by git; keep it out of commits):

   `.gizmodata-local/database.json` (a GizmoData Cloud cluster: its host name is on the cluster's page):

   ```json
   {
     "hostname": "<cluster host name>",
     "port": 443,
     "use_tls": true,
     "catalog": "<catalog>",
     "schema": "<app>_dev",
     "username": "you@example.com",
     "sample_schema": "tpch_gizmodata"
   }
   ```

   `.gizmodata-local/database-password`: the password, or a GizmoData Cloud access token for the cluster with
   `"username": "token"`. You then work as yourself, with your own grants: you may lack write access to the
   app's schema (ask an administrator for the app's reader or writer role), and anything you can see the app
   may not.

   Sign-in needs an OpenID Connect client whose redirect URIs include
   `http://localhost:3000/api/auth/callback/gizmodata`. GizmoData Cloud's client for the app accepts only the
   deployed URLs, so locally use a client of your own identity provider (any issuer that serves
   `/.well-known/openid-configuration` and puts `email` in the ID token): put its `issuer`, `client_id` and
   `client_secret` in `.gizmodata-local/oidc.json`, and a secret in `.gizmodata-local/auth-secret`
   (`openssl rand -base64 32 > .gizmodata-local/auth-secret`). Without them the app starts and says which file
   is missing; to try a change with GizmoData Cloud sign-in, push it to `dev`.

2. Start it:

   ```bash
   npm ci
   GIZMODATA_APP_CONFIG_DIR=.gizmodata-local AUTH_URL=http://localhost:3000/api/auth npm run dev
   ```

   Open `http://localhost:3000` (use `localhost`, not `127.0.0.1`: Next.js names a loopback address
   `localhost` in the URLs it builds, so the callback is always `http://localhost:3000/...`). Without a file the page names what is missing instead of failing.

3. Run the checks CI runs before you push:

   ```bash
   npm test
   npm run typecheck
   npm run build
   npm run release:check
   ```

To try the image as GizmoData Cloud runs it (read-only, uid 10001, only `/tmp` writable):

```bash
docker build -t my-app .
docker run --rm --read-only --tmpfs /tmp --user 10001:10001 -p 127.0.0.1:3000:3000 \
  -v "$PWD/.gizmodata-local:/var/run/gizmodata-app:ro" \
  -e APP_URL=http://localhost:3000 -e APP_ENVIRONMENT=dev my-app
```

## Versioning and releases

- **Semantic versioning**: the version lives in `package.json` (`package-lock.json` follows it). Releases are
  plain `X.Y.Z`, tagged `vX.Y.Z`.
- **[`CHANGELOG.md`](CHANGELOG.md)** follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): every
  change adds an entry under `## [Unreleased]`.
- **A merge to `main` is a release, with no version bump needed.** The Deploy workflow picks the version
  ([`scripts/release.mjs`](scripts/release.mjs) `auto`):
  - `main`'s version is already released (its tag exists): the next **patch** version. The workflow commits
    `Release vX.Y.Z [skip ci]` to `main` (as `github-actions[bot]`) with the new version and a dated CHANGELOG
    section holding the `[Unreleased]` entries, or one line, "Deployed from commit `<sha>`", when there are
    none, and deploys that commit. It also fast-forwards `dev` to it when `dev` has nothing `main` doesn't;
    otherwise merge `main` into `dev` yourself, keeping entries added since under `[Unreleased]`.
  - A version you bumped yourself and haven't released (for a **minor** or **major** release): that version, as
    it is. Prepare it on `dev` and merge it:

    ```bash
    npm run release:prepare -- minor   # or major, or an explicit X.Y.Z
    npm run release:check -- --release
    ```

  - The release commit is pushed with the run's own `GITHUB_TOKEN`, and GitHub starts no workflow for such a
    push, so it never starts another deploy. A rerun of a released commit redeploys it unchanged. If `main` has
    moved on while a run waited, that run stops and the newer commit's run releases everything.
  - The workflow needs to push to `main`: a branch rule that blocks GitHub Actions makes the deploy fail with
    that reason (then release by hand with `npm run release:prepare -- patch`).

  CI on a pull request into `main` says which version the merge will release. After production rolls out, the
  Deploy workflow tags `vX.Y.Z` at the deployed commit and publishes the GitHub Release with that section as its
  notes. Nobody pushes tags by hand; one version is one production commit.

## For coding agents

[`AGENTS.md`](AGENTS.md) (Codex and others) and [`CLAUDE.md`](CLAUDE.md) (Claude Code) hold the rules for
working in this repository.
