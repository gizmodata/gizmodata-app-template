// Auth.js's configuration for GizmoData Cloud sign-in, built from the mounted files on each request (auth.ts).
// Kept apart from auth.ts (which needs Next.js) so the tests run Auth.js itself with exactly this configuration.
import { SESSION_MAX_AGE_MS } from './session-check.mjs';
import { authCookies } from './auth-settings.mjs';

/**
 * @param {{ oidc: { issuer: string, clientId: string, clientSecret: string }, secret: string, env: Record<string, string | undefined>, sessionChecker: ReturnType<typeof import('./session-check.mjs').createSessionChecker>, now?: () => number }} options
 */
export function buildAuthConfig({ oidc, secret, env, sessionChecker, now = Date.now }) {
  return {
    secret,
    trustHost: true,
    // At most 8 hours from sign-in (also enforced in the jwt callback, so using the app can't extend it).
    session: { strategy: /** @type {'jwt'} */ ('jwt'), maxAge: SESSION_MAX_AGE_MS / 1000 },
    cookies: authCookies(env),
    pages: { signIn: '/' },
    providers: [
      {
        id: 'gizmodata',
        name: 'GizmoData Cloud',
        type: /** @type {'oidc'} */ ('oidc'),
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        clientSecret: oidc.clientSecret,
        checks: /** @type {('pkce' | 'state')[]} */ (['pkce', 'state']),
        authorization: { params: { scope: 'openid email profile' } },
        /** @param {{ sub: string, email?: string, name?: string, role?: string }} profile */
        profile(profile) {
          // Keep the session cookie small: only what the app shows.
          return { id: profile.sub, email: profile.email, name: profile.name ?? profile.email, role: profile.role ?? null };
        },
      },
    ],
    callbacks: {
      // No email, no session: every app keys its users by email.
      /** @param {{ profile?: Record<string, unknown> }} params */
      signIn({ profile }) {
        return typeof profile?.email === 'string' && profile.email.length > 0;
      },
      /** @param {{ token: Record<string, unknown>, profile?: Record<string, unknown>, account?: { access_token?: string } | null }} params */
      async jwt({ token, profile, account }) {
        if (profile) {
          // Sign-in: keep what the app shows, plus the access token (the cookie is encrypted) for re-checks.
          token.email = profile.email;
          token.name = profile.name ?? profile.email;
          token.role = profile.role ?? null;
          token.sub = profile.sub ?? token.sub;
          token.accessToken = account?.access_token;
          token.signedInAt = now();
          if (account?.access_token) sessionChecker.seed({ accessToken: account.access_token, claims: profile });
          return token;
        }
        const result = await sessionChecker.check({
          issuer: oidc.issuer,
          accessToken: /** @type {string | undefined} */ (token.accessToken),
          sub: /** @type {string | undefined} */ (token.sub),
          signedInAt: /** @type {number | undefined} */ (token.signedInAt),
        });
        // null ends the session: Auth.js clears the cookie and auth() answers no session.
        if (!result.active) return null;
        if (result.claims) {
          if (typeof result.claims.role === 'string') token.role = result.claims.role;
          if (typeof result.claims.name === 'string') token.name = result.claims.name;
        }
        return token;
      },
      // What the app sees. The access token stays in the encrypted cookie; it is never put in the session.
      /** @param {{ session: any, token: Record<string, unknown> }} params */
      session({ session, token }) {
        session.user.email = token.email;
        session.user.name = token.name ?? null;
        session.user.role = token.role ?? null;
        session.user.sub = token.sub ?? null;
        return session;
      },
    },
  };
}
