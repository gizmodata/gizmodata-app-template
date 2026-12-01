// Keeps an app session in step with GizmoData Cloud. Who may use the app is decided at sign-in (members of the
// organization with at least reader on the app's project environment); this module asks again while the session
// lives, so removing someone (or changing their role) reaches the app within minutes:
//
// - A session lasts at most SESSION_MAX_AGE_MS (8 hours) from sign-in, however often it is used.
// - Every RECHECK_MS (10 minutes) the person's access token, kept encrypted in the session cookie (Auth.js's JWT),
//   is presented to the issuer's userinfo endpoint. 401 or 403 (access is gone) ends the session; a different
//   `sub` ends it; otherwise the answer's role and name replace the session's.
// - If GizmoData Cloud can't be asked (network, 5xx), the session goes on with what it knew for up to
//   OUTAGE_GRACE_MS (30 minutes) since the last good answer (or sign-in), then ends: an outage can't extend
//   access indefinitely.
//
// Results are kept in this pod's memory per access token (a hash of it, never the token), so a page that calls
// auth() several times asks GizmoData Cloud at most once per 10 minutes.
import { createHash } from 'node:crypto';

export const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
export const RECHECK_MS = 10 * 60 * 1000;
export const OUTAGE_GRACE_MS = 30 * 60 * 1000;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 1000;

/**
 * @param {{ fetch?: typeof fetch, now?: () => number, log?: (line: string) => void }} [options]
 */
export function createSessionChecker({ fetch: fetchImpl = fetch, now = Date.now, log = line => console.warn(line) } = {}) {
  const entries = new Map();
  const discovery = new Map();

  function remember(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }

  async function userinfoEndpoint(issuer) {
    const hit = discovery.get(issuer);
    if (hit && now() - hit.at < DISCOVERY_TTL_MS) return hit.url;
    const response = await fetchImpl(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`discovery answered HTTP ${response.status}`);
    const url = (await response.json())?.userinfo_endpoint;
    if (typeof url !== 'string' || !url) throw new Error('discovery lists no userinfo_endpoint');
    discovery.set(issuer, { at: now(), url });
    return url;
  }

  /** @returns {Promise<{ kind: 'ok', claims: Record<string, unknown> } | { kind: 'revoked', reason: string } | { kind: 'unavailable', reason: string }>} */
  async function ask(issuer, accessToken, sub) {
    let response;
    try {
      response = await fetchImpl(await userinfoEndpoint(issuer), { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
    } catch (error) {
      return { kind: 'unavailable', reason: error?.message ?? 'unreachable' };
    }
    if (response.status === 401 || response.status === 403) return { kind: 'revoked', reason: `userinfo answered ${response.status}` };
    if (!response.ok) return { kind: 'unavailable', reason: `userinfo answered HTTP ${response.status}` };
    let claims;
    try {
      claims = await response.json();
    } catch {
      return { kind: 'unavailable', reason: 'userinfo answered with no JSON' };
    }
    if (!claims || typeof claims !== 'object') return { kind: 'unavailable', reason: 'userinfo answered with no claims' };
    if (claims.sub !== sub) return { kind: 'revoked', reason: 'userinfo answered for another user' };
    return { kind: 'ok', claims };
  }

  return {
    /** Record what sign-in established, so the first check is RECHECK_MS later. */
    seed({ accessToken, claims }) {
      const at = now();
      remember(hash(accessToken), { checkedAt: at, okAt: at, claims, pending: null });
    },

    /**
     * Is this session still allowed? Asks GizmoData Cloud at most every RECHECK_MS per access token.
     * @param {{ issuer: string, accessToken: string | undefined, sub: string | undefined, signedInAt: number | undefined }} session
     * @returns {Promise<{ active: true, claims: Record<string, unknown> | null } | { active: false, reason: string }>}
     */
    async check({ issuer, accessToken, sub, signedInAt }) {
      const t = now();
      if (typeof signedInAt !== 'number' || t - signedInAt >= SESSION_MAX_AGE_MS) return { active: false, reason: 'the session is older than 8 hours' };
      if (!accessToken || !sub) return { active: false, reason: 'the session has no access token to check' };
      const key = hash(accessToken);
      const entry = entries.get(key) ?? { checkedAt: -Infinity, okAt: signedInAt, claims: null, pending: null };
      if (entry.revoked) return { active: false, reason: entry.revoked };
      if (t - entry.checkedAt < RECHECK_MS) return { active: true, claims: entry.claims };
      entry.pending ??= ask(issuer, accessToken, sub).finally(() => { entry.pending = null; });
      remember(key, entry);
      const answer = await entry.pending;
      const at = now();
      if (answer.kind === 'ok') {
        Object.assign(entry, { checkedAt: at, okAt: at, claims: answer.claims });
        return { active: true, claims: answer.claims };
      }
      if (answer.kind === 'revoked') {
        entry.revoked = answer.reason;
        return { active: false, reason: answer.reason };
      }
      // Unavailable: keep going on the last good answer within the grace period; ask again in a minute.
      if (at - entry.okAt < OUTAGE_GRACE_MS) {
        log(`[auth] could not check the session with GizmoData Cloud (${answer.reason}); trying again shortly`);
        entry.checkedAt = at - RECHECK_MS + 60_000;
        return { active: true, claims: entry.claims };
      }
      return { active: false, reason: `GizmoData Cloud could not confirm the session for 30 minutes (${answer.reason})` };
    },
  };
}

function hash(token) {
  return createHash('sha256').update(String(token)).digest('base64url');
}
