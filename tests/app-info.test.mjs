import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appInfo } from '../lib/app-info.mjs';

const { version, displayName } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const sha = '0123456789abcdef0123456789abcdef01234567';
const repo = 'https://github.com/acme/fi-chargeback';

test('production: version linked to its release, commit linked to GitHub, repository link', () => {
  assert.deepEqual(appInfo({ APP_ENVIRONMENT: 'production', APP_COMMIT_SHA: sha, APP_REPOSITORY_URL: repo }), {
    title: displayName,
    version,
    environment: 'production',
    commit: '0123456',
    commitUrl: `${repo}/commit/${sha}`,
    releaseUrl: `${repo}/releases/tag/v${version}`,
    repositoryUrl: repo,
  });
});

test('dev builds have no release link', () => {
  const info = appInfo({ APP_ENVIRONMENT: 'dev', APP_COMMIT_SHA: sha, APP_REPOSITORY_URL: `${repo}/` });
  assert.equal(info.releaseUrl, null);
  assert.equal(info.repositoryUrl, repo);
});

test('unset or malformed values are left out, never shown raw', () => {
  const info = appInfo({ APP_COMMIT_SHA: 'unknown', APP_REPOSITORY_URL: 'javascript:alert(1)' });
  assert.equal(info.environment, 'local');
  assert.equal(info.commit, null);
  assert.equal(info.commitUrl, null);
  assert.equal(info.repositoryUrl, null);
  assert.equal(info.releaseUrl, null);
});
