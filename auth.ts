import NextAuth, { type NextAuthConfig } from "next-auth";
import { readAuthSecret, readOidcConfig } from "@/lib/runtime-config.mjs";
import { authCookies } from "@/lib/auth-settings.mjs";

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
// The callback URL comes from AUTH_URL, which scripts/start.mjs sets from APP_URL (+ /api/auth) before Next.js
// starts, so it is exactly the redirect URI GizmoData Cloud registered. Locally, set AUTH_URL yourself.

declare module "next-auth" {
  interface Session {
    user: { email: string; name?: string | null; role?: string | null; sub?: string | null } & Record<string, unknown>;
  }
}

type GizmoDataProfile = { sub: string; email?: string; name?: string; role?: string; org_id?: string };

export const { handlers, auth, signIn, signOut } = NextAuth((): NextAuthConfig => {
  const oidc = readOidcConfig();
  return {
    secret: readAuthSecret(),
    trustHost: true,
    session: { strategy: "jwt" },
    cookies: authCookies(process.env),
    pages: { signIn: "/" },
    providers: [
      {
        id: "gizmodata",
        name: "GizmoData Cloud",
        type: "oidc",
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        clientSecret: oidc.clientSecret,
        checks: ["pkce", "state"],
        authorization: { params: { scope: "openid email profile" } },
        profile(profile: GizmoDataProfile) {
          // Keep the session cookie small: only what the app shows.
          return { id: profile.sub, email: profile.email, name: profile.name ?? profile.email, role: profile.role ?? null };
        },
      },
    ],
    callbacks: {
      // No email, no session: every app keys its users by email.
      signIn({ profile }) {
        return typeof profile?.email === "string" && profile.email.length > 0;
      },
      jwt({ token, profile }) {
        if (profile) {
          token.email = profile.email as string;
          token.name = (profile.name as string | undefined) ?? (profile.email as string);
          token.role = (profile.role as string | undefined) ?? null;
          token.sub = profile.sub ?? token.sub;
        }
        return token;
      },
      session({ session, token }) {
        session.user.email = token.email as string;
        session.user.name = (token.name as string | null | undefined) ?? null;
        session.user.role = (token.role as string | null | undefined) ?? null;
        session.user.sub = token.sub ?? null;
        return session;
      },
    },
  };
});
