// Auth.js settings that depend only on the environment, kept apart from auth.ts so they can be tested.

/**
 * Auth.js's base URL: the app's public URL (APP_URL, no trailing slash) + /api/auth. Auth.js derives the
 * callback URL from it, which must equal the redirect_uri GizmoData Cloud registered:
 * <APP_URL>/api/auth/callback/gizmodata. Without APP_URL (local development) Auth.js uses the request's host.
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function authUrl(env) {
  if (env.AUTH_URL) return env.AUTH_URL;
  if (!env.APP_URL) return null;
  return `${env.APP_URL.replace(/\/+$/, '')}/api/auth`;
}

/**
 * Every Auth.js cookie with the __Host- prefix when the app is served over https: Secure, Path=/, and no Domain,
 * so no other site under the same parent domain (another app) can set or overwrite them. Over plain http (local
 * development) the browser would refuse __Host- cookies, so Auth.js's own unprefixed names are used.
 * @param {Record<string, string | undefined>} env
 */
export function authCookies(env) {
  const url = authUrl(env);
  if (!url || !url.startsWith('https://')) return undefined;
  const options = { httpOnly: true, sameSite: /** @type {'lax'} */ ('lax'), path: '/', secure: true };
  const shortLived = { ...options, maxAge: 15 * 60 };
  return {
    sessionToken: { name: '__Host-authjs.session-token', options },
    callbackUrl: { name: '__Host-authjs.callback-url', options },
    csrfToken: { name: '__Host-authjs.csrf-token', options },
    pkceCodeVerifier: { name: '__Host-authjs.pkce.code_verifier', options: shortLived },
    state: { name: '__Host-authjs.state', options: shortLived },
    nonce: { name: '__Host-authjs.nonce', options },
    webauthnChallenge: { name: '__Host-authjs.challenge', options: shortLived },
  };
}
