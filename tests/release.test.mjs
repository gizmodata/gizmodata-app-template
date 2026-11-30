import test from 'node:test';
import assert from 'node:assert/strict';
import { changelogSection, compareVersions, isReleaseVersion, nextVersion, releaseProblems, rollChangelog } from '../scripts/release.mjs';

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
