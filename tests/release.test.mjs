import test from 'node:test';
import assert from 'node:assert/strict';
import { changelogSection, compareVersions, isReleaseVersion, nextVersion, parseTags, planRelease, releaseProblems, rollChangelog } from '../scripts/release.mjs';

const unreleased = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- About dialog\n\n## [1.2.3] - 2026-01-01\n\n### Fixed\n\n- old fix\n';
const released = '# Changelog\n\n## [Unreleased]\n\n## [1.3.0] - 2026-02-01\n\n### Added\n\n- About dialog\n\n## [1.2.3] - 2026-01-01\n\n### Fixed\n\n- old fix\n';

test('only plain X.Y.Z versions are release versions', () => {
  for (const good of ['0.1.0', '1.2.3', '10.20.30']) assert.equal(isReleaseVersion(good), true, good);
  for (const bad of ['1.2', 'v1.2.3', '1.2.3-beta.1', '01.2.3', '1.2.3+build', '']) assert.equal(isReleaseVersion(bad), false, bad);
});

test('versions compare numerically, not as text', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('0.9.9', '1.0.0') < 0);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
});

test('the next version is a semantic bump or an explicit higher version', () => {
  assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(nextVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(nextVersion('1.2.3', '1.4.0'), '1.4.0');
  assert.throws(() => nextVersion('1.2.3', '1.2.3'), /not greater/);
  assert.throws(() => nextVersion('1.2.3', 'next'), /not major, minor, patch/);
});

test('a changelog section is extracted without its heading', () => {
  assert.equal(changelogSection(unreleased, '1.2.3'), '### Fixed\n\n- old fix');
  assert.equal(changelogSection(unreleased, 'Unreleased'), '### Added\n\n- About dialog');
  assert.equal(changelogSection(released, 'Unreleased'), '');
  assert.equal(changelogSection(unreleased, '9.9.9'), null);
  // "1.2" must not match the 1.2.3 section.
  assert.equal(changelogSection(unreleased, '1.2'), null);
});

test('preparing a release moves the unreleased entries under the new version', () => {
  assert.equal(rollChangelog(unreleased, '1.3.0', '2026-02-01'), released);
  assert.throws(() => rollChangelog(released, '1.4.0', '2026-03-01'), /nothing under \[Unreleased\]/);
  assert.throws(() => rollChangelog(unreleased, '1.2.3', '2026-03-01'), /already has a \[1.2.3\] section/);
});

test('version files must agree', () => {
  assert.deepEqual(releaseProblems({ packageVersion: '1.2.3', lockVersions: ['1.2.3', '1.2.3'], changelog: unreleased }), []);
  assert.match(releaseProblems({ packageVersion: '1.2.3', lockVersions: ['1.2.2', '1.2.3'], changelog: unreleased })[0], /package-lock\.json/);
  assert.match(releaseProblems({ packageVersion: '1.2.3-rc.1', lockVersions: [], changelog: unreleased })[0], /not a plain X\.Y\.Z/);
  assert.match(releaseProblems({ packageVersion: '1.2.3', lockVersions: [], changelog: '# Changelog\n' })[0], /no "## \[Unreleased\]"/);
});

test('a release needs a dated changelog section and an empty [Unreleased]', () => {
  const lockVersions = ['1.3.0'];
  assert.deepEqual(releaseProblems({ packageVersion: '1.3.0', lockVersions, changelog: released, release: true, previous: '1.2.3' }), []);
  // A redeploy of main compares the version with itself.
  assert.deepEqual(releaseProblems({ packageVersion: '1.3.0', lockVersions, changelog: released, release: true, previous: '1.3.0' }), []);
  assert.match(releaseProblems({ packageVersion: '1.3.0', lockVersions, changelog: unreleased, release: true })[0], /no "## \[1\.3\.0\]/);
  assert.match(releaseProblems({ packageVersion: '1.2.3', lockVersions: ['1.2.3'], changelog: unreleased, release: true })[0], /still has entries under \[Unreleased\]/);
  assert.match(releaseProblems({ packageVersion: '1.3.0', lockVersions, changelog: released.replace(' - 2026-02-01', ''), release: true })[0], /YYYY-MM-DD/);
  assert.match(releaseProblems({ packageVersion: '1.3.0', lockVersions, changelog: released, release: true, previous: '2.0.0' })[0], /lower than 2\.0\.0/);
});

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const TAG_OBJECT = 'c'.repeat(40);
const plan = (packageVersion, changelog, tags) => planRelease({ packageVersion, changelog, tags: new Map(Object.entries(tags)), sha: HEAD, date: '2026-12-01' });

test('released versions come from ls-remote, the peeled commit winning for annotated tags', () => {
  const tags = parseTags([
    `${OTHER}\trefs/tags/v1.2.3`,
    `${TAG_OBJECT}\trefs/tags/v1.3.0`,
    `${HEAD}\trefs/tags/v1.3.0^{}`,
    `${OTHER}\trefs/tags/v1.4.0-rc.1`,
    `${OTHER}\trefs/tags/vnext`,
    '',
  ].join('\n'));
  assert.deepEqual([...tags], [['1.2.3', OTHER], ['1.3.0', HEAD]]);
});

test('a merge to main whose version is released deploys the next patch, with [Unreleased] moved under it', () => {
  const result = plan('1.2.3', unreleased, { '1.2.3': OTHER });
  assert.equal(result.version, '1.2.4');
  assert.equal(result.versionChanged, true);
  assert.equal(result.redeploy, false);
  assert.equal(result.changelog, unreleased.replace('## [Unreleased]\n\n', '## [Unreleased]\n\n## [1.2.4] - 2026-12-01\n\n'));
  assert.deepEqual(releaseProblems({ packageVersion: '1.2.4', lockVersions: ['1.2.4'], changelog: result.changelog, release: true }), []);
});

test('with nothing under [Unreleased] the release says which commit was deployed', () => {
  const result = plan('1.3.0', released, { '1.3.0': OTHER, '1.2.3': OTHER });
  assert.equal(result.version, '1.3.1');
  assert.equal(changelogSection(result.changelog, '1.3.1'), '### Changed\n\n- Deployed from commit aaaaaaa.');
  assert.equal(changelogSection(result.changelog, 'Unreleased'), '');
  assert.equal(changelogSection(result.changelog, '1.3.0'), '### Added\n\n- About dialog');
});

test('the patch follows the highest release when package.json is behind it', () => {
  // A bump commit that never reached main (its push was refused, say) still has its tag: never reuse a number.
  assert.equal(plan('1.2.3', unreleased, { '1.2.3': OTHER, '1.2.4': OTHER }).version, '1.2.5');
  assert.equal(plan('1.2.0', unreleased, { '1.2.3': OTHER }).version, '1.2.4');
});

test('a version bumped by hand and not yet released is used as it is', () => {
  // prepare minor was run and committed: nothing to change.
  const prepared = plan('1.3.0', released, { '1.2.3': OTHER });
  assert.equal(prepared.version, '1.3.0');
  assert.equal(prepared.versionChanged, false);
  assert.equal(prepared.changelogChanged, false);
  // package.json bumped by hand without a CHANGELOG section: [Unreleased] becomes its section.
  const bumped = plan('2.0.0', unreleased, { '1.2.3': OTHER });
  assert.equal(bumped.version, '2.0.0');
  assert.equal(bumped.versionChanged, false);
  assert.equal(changelogSection(bumped.changelog, '2.0.0'), '### Added\n\n- About dialog');
  // A prepared section that later changes joined under [Unreleased]: they move into it.
  const later = released.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n\n- late fix\n');
  const merged = plan('1.3.0', later, { '1.2.3': OTHER });
  assert.equal(changelogSection(merged.changelog, 'Unreleased'), '');
  assert.match(changelogSection(merged.changelog, '1.3.0'), /late fix[\s\S]*About dialog/);
});

test('a rerun of the released commit redeploys it unchanged', () => {
  const result = plan('1.3.0', released, { '1.3.0': HEAD });
  assert.deepEqual(result, { version: '1.3.0', changelog: released, redeploy: true, versionChanged: false, changelogChanged: false });
});

test('the first release of a new app is its package.json version', () => {
  assert.equal(plan('0.1.0', unreleased, {}).version, '0.1.0');
});

test('the planner refuses what it cannot release', () => {
  assert.throws(() => plan('1.2.3-rc.1', unreleased, {}), /not a plain X\.Y\.Z/);
  assert.throws(() => plan('1.2.3', '# Changelog\n', { '1.2.3': OTHER }), /no "## \[Unreleased\]"/);
  assert.throws(() => planRelease({ packageVersion: '1.2.3', changelog: unreleased, tags: new Map(), sha: 'main', date: '2026-12-01' }), /not a commit SHA/);
});
