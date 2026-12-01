import NextAuth, { type NextAuthConfig } from "next-auth";
import { readAuthSecret, readOidcConfig } from "@/lib/runtime-config.mjs";
import { buildAuthConfig } from "@/lib/auth-config.mjs";
import { createSessionChecker } from "@/lib/session-check.mjs";

// Sign-in with GizmoData Cloud: one OpenID Connect client per app environment, registered by GizmoData Cloud and
// mounted into the pod as /var/run/gizmodata-app/oidc.json (issuer, client_id, client_secret), with Auth.js's
// secret in /var/run/gizmodata-app/auth-secret. Both are read on every request (Auth.js's lazy configuration),
// so a replaced client secret is used at once, without a restart.
//
// Who may sign in is decided by GizmoData Cloud: members of the app's organization with at least the reader
// role on the app's project environment. The ID token carries sub, email, name, org_id and role (admin |
// writer | reader); this template keeps email (the key for users), name and role in the session. Key your own
// user records by email: sub is the user's id in GizmoData Cloud and can change if the organization moves.
//
// That decision is re-checked while the session lives (lib/session-check.mjs): a session lasts at most 8 hours,
// and every 10 minutes the person's access token (kept encrypted in the session cookie, never sent to the
// browser in clear) is shown to GizmoData Cloud's userinfo endpoint. When access is gone (removed from the
// organization, or no longer a reader on the project environment) the session ends; a changed role is applied.
//
// The callback URL comes from AUTH_URL, which scripts/start.mjs sets from APP_URL (+ /api/auth) before Next.js
// starts, so it is exactly the redirect URI GizmoData Cloud registered. Locally, set AUTH_URL yourself.

declare module "next-auth" {
  interface Session {
    user: { email: string; name?: string | null; role?: string | null; sub?: string | null } & Record<string, unknown>;
  }
}

// One per server process: it remembers, per access token, when GizmoData Cloud last confirmed it.
const sessionChecker = createSessionChecker();

export const { handlers, auth, signIn, signOut } = NextAuth(
  (): NextAuthConfig =>
    buildAuthConfig({ oidc: readOidcConfig(), secret: readAuthSecret(), env: process.env, sessionChecker }) as unknown as NextAuthConfig,
);
