import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLOUD_LINK_MARKER, TEMPLATE_NAME, TEMPLATE_TITLE, appNameProblem, appTitleProblem, cloudLinkLine, cloudUrlProblem, filesNamingTemplate, renameManifest, renameText } from '../scripts/apply-rename.mjs';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const isTemplate = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name === TEMPLATE_NAME;

test('the manifest lists files that exist', () => {
  const files = renameManifest(root);
  assert.ok(files.length > 0);
  for (const file of files) assert.doesNotThrow(() => readFileSync(join(root, file)), file);
  assert.equal(new Set(files).size, files.length, 'no duplicates');
});

test('every tracked file that names the template is in the manifest', () => {
  const listed = new Set(renameManifest(root));
  const unlisted = filesNamingTemplate(root).filter(file => !listed.has(file));
  assert.deepEqual(unlisted, [], 'add these to .gizmodata/rename.json, or drop the template name from them');
});

test('in the template, every manifest file names the template (nothing is listed for nothing)', { skip: !isTemplate && 'renamed app' }, () => {
  const naming = new Set(filesNamingTemplate(root));
  assert.deepEqual(renameManifest(root).filter(file => !naming.has(file)), []);
});

test('renaming the manifest files leaves no template name and keeps them valid', () => {
  const app = { name: 'fi-chargeback', title: 'FI Chargeback (Beta) & More' };
  for (const file of renameManifest(root)) {
    const text = renameText(readFileSync(join(root, file), 'utf8'), app);
    assert.equal(text.includes(TEMPLATE_NAME), false, file);
    assert.equal(text.includes(TEMPLATE_TITLE), false, file);
    if (file.endsWith('.json')) assert.doesNotThrow(() => JSON.parse(text), file);
  }
  if (isTemplate) {
    const pkg = JSON.parse(renameText(readFileSync(join(root, 'package.json'), 'utf8'), app));
    assert.equal(pkg.name, 'fi-chargeback');
    assert.equal(pkg.displayName, 'FI Chargeback (Beta) & More');
  }
});

test('the README links the app\'s page in GizmoData Cloud once renamed', { skip: !isTemplate && 'renamed app' }, () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.equal(readme.split(CLOUD_LINK_MARKER).length, 2, 'the README carries the marker exactly once');
  const cloudUrl = 'https://cloud.example.com/apps/00000000-0000-0000-0000-000000000001';
  const renamed = renameText(readme, { name: 'fi-chargeback', title: 'FI Chargeback', cloudUrl });
  assert.equal(renamed.includes(CLOUD_LINK_MARKER), false);
  assert.ok(renamed.startsWith(`# FI Chargeback\n\n${cloudLinkLine(cloudUrl)}\n`));
  // Idempotent, and without a URL the (invisible) marker stays.
  assert.equal(renameText(renamed, { name: 'fi-chargeback', title: 'FI Chargeback', cloudUrl }), renamed);
  assert.ok(renameText(readme, { name: 'fi-chargeback', title: 'FI Chargeback' }).includes(CLOUD_LINK_MARKER));
});

test('the app page URL is a plain http(s) URL', () => {
  assert.equal(cloudUrlProblem('https://cloud.example.com/apps/x'), null);
  for (const bad of ['', 'javascript:alert(1)', 'https://x/a b', 'https://x/a)', '/apps/x']) assert.notEqual(cloudUrlProblem(bad), null, bad);
});

test('app names and display names follow the contract', () => {
  for (const good of ['fi-chargeback', 'abc', 'a1-b2', `a${'b'.repeat(38)}c`]) assert.equal(appNameProblem(good), null, good);
  for (const bad of ['ab', 'Fi', '1abc', 'abc-', 'my-app-dev', `a${'b'.repeat(39)}c`, 'a_b', '']) assert.notEqual(appNameProblem(bad), null, bad);
  assert.equal(appTitleProblem('FI Chargeback (Beta) & More, v2.1+'), null);
  for (const bad of ['', ' lead', 'quote"', 'a<b', 'back\\slash', 'x'.repeat(61)]) assert.notEqual(appTitleProblem(bad), null, bad);
});

test('the rename state: "template" until package.json carries the app name (Deploy skips until then)', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { renameState } = await import('../scripts/apply-rename.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'rename-state-'));
  try {
    writeFileSync(join(dir, 'package.json'), readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(renameState(dir), isTemplate ? 'template' : 'renamed');
    writeFileSync(join(dir, 'package.json'), renameText(readFileSync(join(root, 'package.json'), 'utf8'), { name: 'fi-chargeback', title: 'FI Chargeback' }));
    assert.equal(renameState(dir), 'renamed');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: TEMPLATE_NAME }));
    assert.equal(renameState(dir), 'template');
    writeFileSync(join(dir, 'package.json'), '{}');
    assert.throws(() => renameState(dir), /no "name"/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
