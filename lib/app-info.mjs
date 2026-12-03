// What is deployed, for the About dialog. package.json is the single source of the semantic version and the
// app's display name. GizmoData Cloud sets the rest in the pod's environment: APP_ENVIRONMENT (dev |
// production), APP_COMMIT_SHA, APP_REPOSITORY_URL, APP_CLOUD_URL (the app's page in GizmoData Cloud). None of it is
// a secret, but it is shown only after sign-in.
import packageJson from '../package.json' with { type: 'json' };

export const APP_TITLE = packageJson.displayName;

const GITHUB_REPOSITORY = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** An absolute http(s) URL without credentials, else null (never a javascript: or other scheme). */
function webUrl(value) {
  let url;
  try {
    url = new URL((value ?? '').trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  return url.href;
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ title: string, version: string, environment: string, commit: string | null, commitUrl: string | null, releaseUrl: string | null, repositoryUrl: string | null, cloudUrl: string | null }}
 */
export function appInfo(env = process.env) {
  const environment = env.APP_ENVIRONMENT || 'local';
  const sha = /^[0-9a-f]{7,40}$/.test(env.APP_COMMIT_SHA ?? '') ? env.APP_COMMIT_SHA : null;
  const repository = (env.APP_REPOSITORY_URL ?? '').replace(/\/+$/, '');
  const repositoryUrl = GITHUB_REPOSITORY.test(repository) ? repository : null;
  return {
    title: APP_TITLE,
    version: packageJson.version,
    environment,
    commit: sha ? sha.slice(0, 7) : null,
    commitUrl: sha && repositoryUrl ? `${repositoryUrl}/commit/${sha}` : null,
    // Only production deploys are tagged releases; a dev build may be ahead of the last tag.
    releaseUrl: environment === 'production' && repositoryUrl ? `${repositoryUrl}/releases/tag/v${packageJson.version}` : null,
    repositoryUrl,
    // The app's page in GizmoData Cloud (environments, deploys, monitoring), when GizmoData Cloud set it.
    cloudUrl: webUrl(env.APP_CLOUD_URL),
  };
}
