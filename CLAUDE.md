# Claude Code instructions

Read and follow [AGENTS.md](AGENTS.md): it is the canonical guide to this app (what the platform owns, sign-in,
Hardcharger and DuckDB SQL, query caching, versioning and releases, the About dialog).

@AGENTS.md

Use [README.md](README.md) for how the app deploys, the files GizmoData Cloud mounts, local development, and how
to ask for database grants. In every session: keep semantic versioning with a CHANGELOG entry per change, keep
the signed-in About dialog with all of its features (version, environment, commit, repository link, "Created
with GizmoData Cloud App Factory"), cache read-only queries with lib/cache.mjs, write only to /tmp at run time,
and never add credentials to the repository. A deploy to dev does not imply permission to merge to main.
