# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
