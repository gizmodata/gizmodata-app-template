// Semantic-version release helper. package.json is the single source of the
// app version; CHANGELOG.md (Keep a Changelog) holds each version's notes.
//
//   node scripts/release.mjs check                       # version files agree
//   node scripts/release.mjs check --release [--previous 1.2.3]
//                                                        # ready to merge to main
//   node scripts/release.mjs prepare <X.Y.Z|major|minor|patch>
//                                                        # bump + roll [Unreleased]
//   node scripts/release.mjs notes <X.Y.Z>               # print that version's notes
//   node scripts/release.mjs auto --sha <commit> --tags-file <file> [--dry-run]
//                                                        # the version main deploys (below)
//
// A merge to main is a release. The Deploy workflow runs `auto` first: when main's version is already released
// (its tag exists), it picks the next patch version and rolls CHANGELOG.md's [Unreleased] entries into a dated
// section for it (or one line, "Deployed from commit <sha>", when [Unreleased] is empty), and the workflow commits
// that as the release commit, deploys it, and tags vX.Y.Z after production rolls out. A version someone bumped by
// hand (`prepare minor`, say) that isn't released yet is used as it is.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const UNRELEASED_HEADING = /^## \[Unreleased\][^\n]*\n/m;

/**
 * @param {string} version
 * @returns {boolean} true for a plain X.Y.Z release version
 */
export function isReleaseVersion(version) {
  return SEMVER.test(version);
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number} negative when a < b, zero when equal, positive when a > b
 */
export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * @param {string} current
 * @param {string} target "major", "minor", "patch", or an explicit X.Y.Z
 * @returns {string}
 */
export function nextVersion(current, target) {
  const [major, minor, patch] = current.split('.').map(Number);
  if (target === 'major') return `${major + 1}.0.0`;
  if (target === 'minor') return `${major}.${minor + 1}.0`;
  if (target === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (!isReleaseVersion(target)) throw new Error(`"${target}" is not major, minor, patch, or an X.Y.Z version`);
  if (compareVersions(target, current) <= 0) throw new Error(`${target} is not greater than the current version ${current}`);
  return target;
}

/**
 * @param {string} changelog
 * @param {string} heading "Unreleased" or a version
 * @returns {string | null} the section body without its heading, or null when absent
 */
export function changelogSection(changelog, heading) {
  const lines = changelog.split('\n');
  const start = lines.findIndex(line => line.startsWith(`## [${heading}]`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => line.startsWith('## ['));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

/**
 * Move the [Unreleased] entries into a dated version section.
 * @param {string} changelog
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 * @returns {string}
 */
export function rollChangelog(changelog, version, date) {
  const unreleased = changelogSection(changelog, 'Unreleased');
  if (unreleased === null) throw new Error('CHANGELOG.md has no "## [Unreleased]" section');
  if (!unreleased) throw new Error('CHANGELOG.md has nothing under [Unreleased] to release');
  if (changelogSection(changelog, version) !== null) throw new Error(`CHANGELOG.md already has a [${version}] section`);
  return changelog.replace(UNRELEASED_HEADING, match => `${match}\n## [${version}] - ${date}\n`);
}

/**
 * @param {{ packageVersion: string, lockVersions: string[], changelog: string, release?: boolean, previous?: string }} state
 * @returns {string[]} problems; empty when the version files are consistent
 */
export function releaseProblems({ packageVersion, lockVersions, changelog, release = false, previous }) {
  const problems = [];
  if (!isReleaseVersion(packageVersion)) problems.push(`package.json version "${packageVersion}" is not a plain X.Y.Z semantic version`);
  if (lockVersions.some(version => version !== packageVersion)) problems.push(`package-lock.json version does not match package.json ${packageVersion}; run "npm install --package-lock-only"`);
  if (changelogSection(changelog, 'Unreleased') === null) problems.push('CHANGELOG.md has no "## [Unreleased]" section');
  if (!release || problems.length) return problems;

  const heading = changelog.split('\n').find(line => line.startsWith(`## [${packageVersion}]`));
  if (!heading) problems.push(`CHANGELOG.md has no "## [${packageVersion}] - YYYY-MM-DD" section; run "npm run release:prepare -- <major|minor|patch>"`);
  else if (!/^## \[[^\]]+\] - \d{4}-\d{2}-\d{2}$/.test(heading)) problems.push(`CHANGELOG.md heading "${heading}" must be "## [${packageVersion}] - YYYY-MM-DD"`);
  else if (!changelogSection(changelog, packageVersion)) problems.push(`CHANGELOG.md section [${packageVersion}] is empty`);
  if (changelogSection(changelog, 'Unreleased')) problems.push('CHANGELOG.md still has entries under [Unreleased]; a release moves them into the version section');
  if (previous !== undefined) {
    if (!isReleaseVersion(previous)) problems.push(`previous version "${previous}" is not a plain X.Y.Z semantic version`);
    else if (compareVersions(packageVersion, previous) < 0) problems.push(`version ${packageVersion} is lower than ${previous} on the target branch`);
  }
  return problems;
}

/**
 * Write the version to package.json and package-lock.json, the way npm formats them.
 * @param {string} root
 * @param {string} version
 */
export function writeVersion(root, version) {
  const packagePath = join(root, 'package.json');
  const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
  packageJson.version = version;
  writeFileSync(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  const lockPath = join(root, 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

/**
 * Released versions from `git ls-remote --tags origin 'refs/tags/v*'`: version -> commit. An annotated tag's
 * peeled line (`^{}`) names its commit and wins over the tag object's own line.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseTags(text) {
  const tags = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{40})\trefs\/tags\/v([^\s^]+)(\^\{\})?$/.exec(line.trim());
    if (!match || !isReleaseVersion(match[2])) continue;
    if (match[3] || !tags.has(match[2])) tags.set(match[2], match[1]);
  }
  return tags;
}

/**
 * What production deploys for this commit, and the CHANGELOG.md it needs.
 *
 * - The version's tag is on this very commit: a redeploy; nothing changes.
 * - The version is released (from another commit), or isn't above the highest release: the next patch version
 *   after the higher of the two.
 * - Otherwise (someone bumped it by hand and it isn't released yet): that version.
 *
 * The version gets a dated CHANGELOG section: [Unreleased]'s entries move into it (into the section already there,
 * if someone prepared one), or, with nothing under [Unreleased], one line saying which commit was deployed.
 * @param {{ packageVersion: string, changelog: string, tags: Map<string, string>, sha: string, date: string }} state
 * @returns {{ version: string, changelog: string, redeploy: boolean, versionChanged: boolean, changelogChanged: boolean }}
 */
export function planRelease({ packageVersion, changelog, tags, sha, date }) {
  if (!isReleaseVersion(packageVersion)) throw new Error(`package.json version "${packageVersion}" is not a plain X.Y.Z semantic version`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`"${sha}" is not a commit SHA`);
  if (tags.get(packageVersion) === sha) {
    return { version: packageVersion, changelog, redeploy: true, versionChanged: false, changelogChanged: false };
  }
  const highest = [...tags.keys()].sort(compareVersions).at(-1);
  let version = packageVersion;
  if (tags.has(packageVersion) || (highest && compareVersions(packageVersion, highest) <= 0)) {
    const base = highest && compareVersions(highest, packageVersion) > 0 ? highest : packageVersion;
    version = nextVersion(base, 'patch');
  }

  const unreleased = changelogSection(changelog, 'Unreleased');
  if (unreleased === null) throw new Error('CHANGELOG.md has no "## [Unreleased]" section');
  const lines = changelog.split('\n');
  const headingAt = lines.findIndex(line => line.startsWith(`## [${version}]`));
  let text;
  if (headingAt === -1) {
    const body = unreleased || `### Changed\n\n- Deployed from commit ${sha.slice(0, 7)}.`;
    text = removeUnreleasedBody(changelog).replace(UNRELEASED_HEADING, match => `${match}\n## [${version}] - ${date}\n\n${body}\n`);
  } else {
    // A section prepared by hand: date it if it isn't, and move anything added under [Unreleased] since into it.
    if (!/ - \d{4}-\d{2}-\d{2}$/.test(lines[headingAt])) lines[headingAt] = `## [${version}] - ${date}`;
    if (unreleased) lines.splice(headingAt + 1, 0, '', unreleased);
    text = removeUnreleasedBody(lines.join('\n'));
  }
  return { version, changelog: text, redeploy: false, versionChanged: version !== packageVersion, changelogChanged: text !== changelog };
}

// [Unreleased] with nothing under it, followed by one blank line.
function removeUnreleasedBody(changelog) {
  const lines = changelog.split('\n');
  const start = lines.findIndex(line => line.startsWith('## [Unreleased]'));
  const rest = lines.slice(start + 1);
  const next = rest.findIndex(line => line.startsWith('## ['));
  const after = next === -1 ? [] : rest.slice(next);
  return [...lines.slice(0, start + 1), '', ...after].join('\n').replace(/\n*$/, '\n');
}

function readState(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  return {
    packageVersion: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
    lockVersions: [lock.version, lock.packages?.['']?.version].filter(version => version !== undefined),
    changelog: readFileSync(join(root, 'CHANGELOG.md'), 'utf8'),
  };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      release: { type: 'boolean' },
      previous: { type: 'string' },
      sha: { type: 'string' },
      'tags-file': { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  });
  const [command, argument] = positionals;
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const state = readState(root);

  if (command === 'check') {
    const problems = releaseProblems({ ...state, release: values.release, previous: values.previous });
    if (problems.length) {
      for (const problem of problems) console.error(`release check: ${problem}`);
      process.exit(1);
    }
    console.log(values.release ? `Version ${state.packageVersion} is ready to release.` : `Version ${state.packageVersion}: version files are consistent.`);
    return;
  }
  if (command === 'notes' && argument) {
    const notes = changelogSection(state.changelog, argument);
    if (!notes) {
      console.error(`CHANGELOG.md has no notes for ${argument}.`);
      process.exit(1);
    }
    console.log(notes);
    return;
  }
  if (command === 'prepare' && argument) {
    try {
      const version = nextVersion(state.packageVersion, argument);
      const changelog = rollChangelog(state.changelog, version, new Date().toISOString().slice(0, 10));
      writeVersion(root, version);
      writeFileSync(join(root, 'CHANGELOG.md'), changelog);
      console.log(`Prepared ${version} (was ${state.packageVersion}). Review CHANGELOG.md, commit, and open the pull request to main.`);
    } catch (error) {
      console.error(`release prepare: ${error.message}`);
      process.exit(1);
    }
    return;
  }
  if (command === 'auto' && values.sha && values['tags-file']) {
    // Prints key=value lines for $GITHUB_OUTPUT: version, redeploy, changed (files were rewritten).
    try {
      const plan = planRelease({
        packageVersion: state.packageVersion,
        changelog: state.changelog,
        tags: parseTags(readFileSync(values['tags-file'], 'utf8')),
        sha: values.sha,
        date: new Date().toISOString().slice(0, 10),
      });
      const changed = plan.versionChanged || plan.changelogChanged;
      if (changed && !values['dry-run']) {
        if (plan.versionChanged) writeVersion(root, plan.version);
        writeFileSync(join(root, 'CHANGELOG.md'), plan.changelog);
      }
      console.log(`version=${plan.version}\nredeploy=${plan.redeploy}\nchanged=${changed}`);
    } catch (error) {
      console.error(`release auto: ${error.message}`);
      process.exit(1);
    }
    return;
  }
  console.error('Usage: node scripts/release.mjs check [--release] [--previous X.Y.Z] | prepare <X.Y.Z|major|minor|patch> | notes <X.Y.Z> | auto --sha <commit> --tags-file <file> [--dry-run]');
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
