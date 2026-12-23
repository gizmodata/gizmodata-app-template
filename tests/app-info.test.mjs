import { readFile } from 'node:fs/promises';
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
    cloudUrl: null,
  });
});

test('the app\'s page in GizmoData Cloud: any http(s) URL, nothing else', () => {
  const page = 'https://cloud.example.com/apps/00000000-0000-0000-0000-000000000001';
  assert.equal(appInfo({ APP_CLOUD_URL: page }).cloudUrl, page);
  assert.equal(appInfo({ APP_CLOUD_URL: 'http://localhost:8080/apps/x' }).cloudUrl, 'http://localhost:8080/apps/x');
  for (const bad of [undefined, '', 'javascript:alert(1)', 'data:text/html,x', '/apps/x', 'https://user:pw@cloud.example.com/apps/x']) {
    assert.equal(appInfo({ APP_CLOUD_URL: bad }).cloudUrl, null, String(bad));
  }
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
  assert.equal(info.cloudUrl, null);
});

test('every link in the About dialog opens in a new tab', async () => {
  const source = await readFile(new URL('../app/components/about-dialog.tsx', import.meta.url), 'utf8');
  const links = source.match(/<a\s[^>]*>/g) ?? [];
  assert.equal(links.length, 4);
  for (const link of links) assert.match(link, /target="_blank" rel="noopener noreferrer"/, link);
});
