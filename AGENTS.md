# Working on this app (Codex, Claude Code and other coding agents)

This repository is a web app created with GizmoData Cloud App Factory. Read README.md first, then auth.ts,
lib/runtime-config.mjs, lib/hardcharger.mjs and .github/workflows/deploy.yml before changing sign-in, data
access or deployment.

## What the platform owns, and what you own

- You may change anything in this repository. GizmoData Cloud owns where the app runs: the pod (uid 10001,
  read-only root file system, only /tmp writable, no Kubernetes credentials), its network rules, its sign-in
  client and its database credentials. There are no Kubernetes manifests here, and none are needed.
- The image must listen on PORT (3000) and answer GET /healthz with 200 without touching the database or the
  mounted files. Never write anywhere but /tmp at run time (Next.js's cache is linked there by the Dockerfile and
  scripts/start.mjs; keep that wiring). Test a change that touches files or startup with:
  `docker build -t app . && docker run --rm --read-only --tmpfs /tmp --user 10001:10001 -p 127.0.0.1:3000:3000 app`
- Keep no state in the pod. Sessions are in signed cookies, data in Hardcharger.
- Configuration comes from files GizmoData Cloud mounts in /var/run/gizmodata-app/ (database.json,
  database-password, oidc.json, auth-secret) and from environment variables (APP_NAME, APP_ENVIRONMENT, APP_URL,
  APP_COMMIT_SHA, APP_VERSION, APP_REPOSITORY_URL, APP_CLOUD_URL). Read the files through lib/runtime-config.mjs, again for
  every new connection or sign-in: they change in place when credentials are reset. Never cache their values for
  the life of the process, copy them into the build, log them, or put them in NEXT_PUBLIC_* variables.
- Never add secrets, cloud credentials or registry credentials to the repository or its GitHub settings. The
  Deploy workflow authenticates with the run's GitHub OIDC token only. Keep deploy.yml's
  `environment:` binding and `id-token: write`; GizmoData Cloud checks both.
- The app's own run-time secrets (API keys, service-account files) are mapped on the app's page in GizmoData
  Cloud, per environment, as environment variables or as files in APP_SECRETS_DIR (README "Secrets"). Read
  them in server code only, files through `readSecretFile` (lib/runtime-config.mjs), and never at build time
  or in NEXT_PUBLIC_* variables. The only exception to the rule above is a secret the build itself needs (a
  private package registry token): the person who owns the repository adds it as a GitHub Actions secret.

## Sign-in

- auth.ts has one Auth.js provider, id `gizmodata` (GizmoData Cloud). Keep it and the callback route
  (app/api/auth/[...nextauth]/route.ts): GizmoData Cloud registered exactly
  `<APP_URL>/api/auth/callback/gizmodata` as the redirect URI.
- Key users by email; `sub` is a hint only (it changes if the organization moves). The session also carries
  `role` (admin | writer | reader on the app's project environment). Authorization inside the app is your code:
  session presence is the template's only rule. Check `auth()` on the server before any query.
- Keep the session small (no photos or lists) and keep the `__Host-` cookie names (lib/auth-settings.mjs). The
  encrypted cookie carries the person's access token for re-checks; never put it in the session object or a page.
- Keep the 8-hour session limit and the 10-minute re-check with GizmoData Cloud (lib/auth-config.mjs,
  lib/session-check.mjs): they are what signs out someone whose access was removed. Don't lengthen them.

## Data: Hardcharger (DuckDB 2.0)

- Connect only through lib/hardcharger.mjs (`withConnection`, `queryRows`, `timedQueryRows`): one connection per
  unit of work, never shared between concurrent requests, taken from the pod's small pool (lib/connection-pool.mjs:
  up to 4 kept open, each closed after 60 s unused). Keep the pool's rules: no traffic of any kind on an idle
  connection (no pings or keep-alive queries: an app must let its cluster idle-stop), reuse only under the exact
  settings and password it was opened with (read from the files for every unit of work, so a password reset closes
  the old ones), a connection whose work failed is closed, and a dead pooled one is retried once on a new
  connection only for errors where the server ran nothing (pass `{ idempotent: true }` for reads, which may also
  retry a lost answer). Leave a connection as you found it: no `USE`, `SET` or open transaction at the end of the
  work (use `conn.transaction(...)`).
- The app environment owns its schema (database.json "schema" in "catalog"): create, alter and drop its own
  tables there. Name tables in full (`"catalog"."schema".table`, identifiers via quoteIdentifier). It can also
  read `tpch_gizmodata` (the TPC-H sample, shared by every app on the cluster) and nothing else until an
  administrator grants more (README "Data"). Never work around a permission error with other credentials; ask
  for the grant.
- Bind every value a user supplies with `?` parameters. Identifiers come only from configuration or code, quoted.
- SQL is DuckDB's dialect, run by Hardcharger. Things that matter here:
  - The app's catalog is usually a DuckLake catalog: no sequences, no PRIMARY KEY / UNIQUE / FOREIGN KEY
    constraints, no indexes. Generate ids in SQL (`uuid()`) or in code; enforce uniqueness in your code.
  - Prefer plain `TIMESTAMP` in UTC bound from the server (lib/notes-sql.mjs does). `TIMESTAMPTZ`, `AT TIME ZONE`
    and `now()::TIMESTAMP` need the ICU extension, which a cluster may not load.
  - `CREATE TABLE IF NOT EXISTS`, `INSERT ... BY NAME` (append by column name, never by position),
    `GROUP BY ALL`, `QUALIFY`, `EXCLUDE`, `strftime`, and list/struct types all work.
  - `COUNT(*)` and other BIGINT results arrive as JavaScript bigint: convert them (lib/sample-queries.mjs
    normalizeRows) before they reach React. Cast money to DOUBLE only for display; use DECIMAL for arithmetic.
  - DuckDB is an analytical engine: write in batches (one INSERT with many rows, or the client's
    `conn.ingest`), not row by row in a loop. A transaction is `conn.transaction(async tx => ...)`.
  - Keep result sets bounded (LIMIT, aggregation) and give long statements an AbortSignal
    (`conn.query(sql, params, { signal: AbortSignal.timeout(ms) })`).
  - Errors are HardchargerError with a stable `code` (sql_error, permission_denied, ...). Decide on `code`; never
    show a raw error message to users (it can hold SQL or connection details).
- Check a statement before relying on it: run it on the app's dev environment (or a local duckdb / Hardcharger)
  and look at the result. Don't invent SQL functions or client options; the client's API is in
  node_modules/@gizmodata/hardcharger/README.md.

## Query caching (required for every app that reads data)

Cache read-only query results with lib/cache.mjs, as app/page.tsx does: `cached({ key, ttlMs, staleMs, load })`.
Authenticate before calling it; put everything that changes the answer in the key (filters, and the user or
role when results differ by them), built from validated values only. Never cache writes or errors, and call
`invalidate({ key })` or `invalidate({ prefix })` after a write that changes cached data. /healthz never reads
through the cache.

A Refresh button passes `force: true` (from a validated `?refresh=` value, lib/query-stats.mjs refreshRequest):
the cache then queries again, but at most once per key every `minForceIntervalMs` (5 s) per pod and never beside a
query already running, so a visitor can't hammer the cluster. Read pages time their queries with
lib/hardcharger.mjs `timedQueryRows` (or `withConnection`'s `{ connectMs, pooled }`) and show the figures as app/page.tsx
does; a result from the cache shows its original times and age, never "queried now".

## A stopped cluster

Never make a page wait for the database before its first byte: start the queries, render the frame, and put each
result in its own `<Suspense>` with an async server component that awaits it (app/page.tsx, app/notes/page.tsx).
A stopped cluster is detected when its connection opens (lib/connection-open.mjs): its stand-in's discovery says
"stopped", so the read fails at once as `server_resuming` while one background sign-in per pod starts the cluster;
a connect that takes over 3 s fails as `connect_timeout`. Both are "waking".

The app's connections use `resumeTimeout: READ_RESUME_TIMEOUT_S` (0): a stopped cluster with auto-resume fails
the read at once with `server_resuming` (its sign-in has started the cluster) instead of holding the page for
minutes. Classify failures with lib/database-errors.mjs (`databaseFailure`): `waking` shows
app/components/database-problem.tsx's WakingBanner, which retries with backoff; only `not-readable` (a permission
error, or an object the app can't see) gets the "check the app's roles" hint.

## Metrics

The app serves Prometheus metrics on port 9464 (`GET /metrics`), started from instrumentation.ts
(lib/metrics.mjs); GizmoData Cloud scrapes the pod directly and charts them on the app's Monitoring tab. Keep the
listener, its port and the existing metric names, labels and buckets: GizmoData Cloud's charts read them. Keep the
Hardcharger timing in lib/hardcharger.mjs, `onRequestError` in instrumentation.ts and the Web Vitals reporter
(app/components/web-vitals.tsx → app/api/vitals/route.ts, signed-in only). GizmoData Cloud collects only the series
listed in README "Metrics" and drops the rest: metrics you add are for your own tools, never shown on the
Monitoring tab. Never use a user, id, URL or other unbounded value as a label.

## Versioning and releases (required)

- Semantic versioning: package.json "version" is the single source; keep package-lock.json in step. Major for a
  breaking change, minor for a new capability, patch for a fix.
- Keep CHANGELOG.md in Keep a Changelog format: every change adds an entry under "## [Unreleased]" (Added /
  Changed / Fixed / Removed) in the same commit or pull request. Write entries for the app's users.
- Work on branches off dev and open pull requests into dev; a push to dev deploys the dev environment.
- A merge to main is a release and needs no version bump: when main's version is already released, the Deploy
  workflow commits the next patch version with its dated CHANGELOG section ([Unreleased]'s entries) to main
  ("Release vX.Y.Z [skip ci]"), deploys it, and tags vX.Y.Z after production rolls out. For a minor or major
  release, run `npm run release:prepare -- <minor|major>` on dev, commit, and merge; that version is used as it
  is. Don't edit versions by hand or push tags. Never move or delete a release tag. After a release, dev has the
  release commit (or merge main into dev when it had diverged; keep newer entries under [Unreleased]).
  Development deployment does not imply permission to merge to main.

## About dialog (required)

Every app keeps the About dialog (app/components/about-dialog.tsx, opened from the header) for the life of the
app. It shows (1) the semantic version from package.json, (2) the environment (APP_ENVIRONMENT), (3) the commit
(APP_COMMIT_SHA, linked to GitHub), (4) a link to the app's GitHub repository (APP_REPOSITORY_URL), (5)
"Created with GizmoData Cloud App Factory", (6) an "Open in GizmoData Cloud" link to the app's page there
(APP_CLOUD_URL; left out when unset), and (7) renders only for a signed-in user. Every link in it opens in a
new tab, so the reader never loses the app. Keep the README's
"Open in GizmoData Cloud" line too. It may be restyled or
moved into another header or menu, never removed or hollowed out; if a request would drop one of these, say so
and ask first. Read the values through lib/app-info.mjs; don't put them on /healthz or public pages.

## Before you push

Run `npm test`, `npm run typecheck`, `npm run build` and `npm run release:check`. CI runs the same and starts the
image read-only. Report what you verified (commands and results) and anything you could not verify.
