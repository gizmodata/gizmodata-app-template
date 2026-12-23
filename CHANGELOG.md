# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Secrets: README "Secrets" explains the app's own run-time secrets, mapped per environment on the app's page in
  GizmoData Cloud as environment variables or as files in `APP_SECRETS_DIR`, how to supply them locally
  (`.env.local`, `.gizmodata-local/secrets/`), and why build-time secrets stay in GitHub. `readSecretFile(name)` in
  `lib/runtime-config.mjs` reads a secret file, refusing anything but a bare file name and saying what is missing
  when `APP_SECRETS_DIR` or the file isn't there.

- "Open in GizmoData Cloud": the About dialog links to the app's page in GizmoData Cloud (environments, deploys,
  monitoring) in a new tab, from `APP_CLOUD_URL`; the link is left out when it is unset or not an http(s) URL. The
  README carries an invisible marker under its title that GizmoData Cloud's rename commit turns into the same link
  (`scripts/apply-rename.mjs --cloud-url` does it locally).

- Monitoring metrics: each copy of the app serves Prometheus metrics on port 9464 (`/metrics`, never routed to
  the internet) for GizmoData Cloud's Monitoring tab, which collects event-loop lag, heap in use, garbage
  collection time, database timings (each unit of work by outcome, and the time to get a connection), server
  errors by route pattern, and Core Web Vitals (TTFB, FCP, LCP, INP, CLS) reported by signed-in visitors'
  browsers, and nothing else. `METRICS_PORT` changes the port; `METRICS_PORT=0` turns it off. README "Metrics"
  lists exactly what is collected.

### Fixed

- About dialog: the version, commit and source links open in a new tab instead of leaving the app, as "Open in
  GizmoData Cloud" already did.
- Pages no longer wait for the database before showing anything. The home and Notes pages send their frame at once
  and each result streams in when its query answers (it showed "Loading…" meanwhile), so a stopped cluster no
  longer leaves a blank tab.
- A stopped cluster is recognised at once: the page shows "The database is waking up (or stopped)" within a
  moment instead of after about 25 seconds, while the app starts the cluster in the background. A database that
  doesn't answer a connection within 3 seconds is shown the same way.

### Fixed

- After a production release, the Deploy workflow now really fast-forwards `dev` to the release commit. Its
  checkout is shallow, so git refused the push before asking GitHub and the run warned that `dev` had diverged when
  it hadn't.

### Added

- Query figures on the home and Notes pages: each result shows its rows, total time, connect time and query time
  (measured on the server around the database calls), and whether it was queried now or served from the pod's
  cache, with the original query's times and its age. A line at the top counts the page's queries and its time.
- **Refresh** for each query and **Refresh all**: they run the queries again past the cache, at most once every
  5 seconds per query in each pod, sharing any query already running. They work without JavaScript too.
- A connection pool in each pod: up to 4 Hardcharger connections stay open between requests, so most queries skip
  the sign-in (about 50 ms locally; the figures say "connect 0 ms (pooled)"). An idle connection sends nothing and
  is closed after 60 seconds, so the pool never keeps a cluster from idle-stopping. Connections are reused only
  with the password they were opened with, a dead one is replaced once, and all are closed when the pod stops.
- A stopped or starting database is shown as such: "The database is waking up (or stopped)", with automatic
  retries (5 s up to 30 s apart, eight times) and **Refresh now**, instead of a permission hint. Page reads no
  longer wait up to 10 minutes for a stopped cluster to start; they fail at once and retry.

### Fixed

- The hint to check the app's roles is shown only for a permission error or a table the app can't see.
- README: the app's page in GizmoData Cloud offers Stop and Start, not redeploy or roll back; deploy again by
  pushing (or reverting) a commit.

### Changed

- A merge to `main` deploys production without a version bump: when `main`'s version is already released, the
  Deploy workflow commits the next patch version with its dated CHANGELOG section (the `[Unreleased]` entries, or
  "Deployed from commit `<sha>`" when there are none) to `main`, deploys that commit and tags it. A minor or major
  version you prepare yourself (`npm run release:prepare -- minor`) is used as it is. The release commit starts no
  further run; `dev` is fast-forwarded to it when it holds nothing `main` doesn't. Pull requests into `main` are no
  longer refused for an unchanged version; CI says which version the merge will release.

## [0.1.0] - 2026-11-30

### Added

- A Next.js 16 / React 19 web app created with GizmoData Cloud App Factory.
- Sign-in with GizmoData Cloud (Auth.js, OpenID Connect with PKCE). The sign-in client and Auth.js's secret are
  read from the files GizmoData Cloud mounts, on every request, so a replaced secret is used at once. Users are
  keyed by email; every Auth.js cookie is a `__Host-` cookie over https.
  A session lasts at most 8 hours, and every 10 minutes the app asks GizmoData Cloud whether the person still has
  access: someone removed from the organization (or no longer a reader) is signed out within 10 minutes, and a
  changed role is applied.
- A Hardcharger connection as the app environment's own service user, with settings and password read from the
  mounted files for every new connection. Over TLS the server's certificate is always verified, against
  `tls_server_name` from `database.json` when the cluster is reached by an address its certificate doesn't name.
- Home page: the top 10 customers by revenue and revenue by nation from the shared `tpch_gizmodata` sample, with
  their SQL, cached in the pod.
- Notes page: creates a table in the app's own schema and adds and lists notes.
- About dialog: version, environment, commit, repository link, "Created with GizmoData Cloud App Factory".
- `GET /healthz` for the platform's probes, without touching the database.
- A small multi-stage image (Node 26, Alpine) that runs as uid 10001 on a read-only file system, writing only
  to `/tmp`; it builds for linux/arm64 and linux/amd64.
- Deploy workflow: a push to `dev` deploys dev, a merge to `main` deploys production and publishes the release
  once the rollout succeeded. Two modes, chosen by GizmoData Cloud per environment (`GIZMODATA_DEPLOY_MODE`):
  **push** pushes the image with a short-lived credential from GizmoData Cloud and deploys with the run's GitHub
  OIDC token, waiting for the result; **pull** (for a GizmoData Cloud deployment GitHub can't reach) pushes the
  image with the environment's AWS role, and GizmoData Cloud reports the rollout as a GitHub deployment on the
  commit; the release waits for that deployment (task `gizmodata-rollout`), never the one GitHub records for
  the workflow job. The repository holds no credentials. The repository's first commit, the template before
  GizmoData Cloud names the app, doesn't deploy: the naming commit is the first deploy.
- CI for pull requests: tests, type check, build, the image started read-only, and release checks.
- README, AGENTS.md and CLAUDE.md for people and coding agents.
