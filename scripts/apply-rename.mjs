// Does what GizmoData Cloud does to a new app's repository, so CI can prove the template stays renameable:
// in each file .gizmodata/rename.json lists, replace the template's name with the app's name and its display
// name with the app's display name. Nothing else is renamed; the running app reads its name from APP_NAME.
//
//   node scripts/apply-rename.mjs --name <app> --title "<Display Name>" [--cloud-url <app page>]   # rename this checkout
//   node scripts/apply-rename.mjs --check                                 # fail if a template name remains
//   node scripts/apply-rename.mjs --state                                 # print "template" or "renamed"
//
// The Deploy workflow uses --state: a repository GitHub has just generated from the template has the template's
// content on main until GizmoData Cloud's rename commit lands, and that first commit must not deploy or release.
// The marker is package.json's "name", which the rename always changes (package.json is in rename.json).
//
// With the app's page in GizmoData Cloud (--cloud-url; GizmoData Cloud always passes it), the README's link marker,
// an HTML comment under its title that GitHub doesn't show, becomes an "Open in GizmoData Cloud" line.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const TEMPLATE_NAME = 'gizmodata-app' + '-template';
export const TEMPLATE_TITLE = 'GizmoData App' + ' Template';
export const CLOUD_LINK_MARKER = '<!-- gizmodata-cloud-link -->';
const APP_NAME = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
// The display name is written into JSON, Markdown and page source, so it is limited to characters that need no
// escaping in any of them.
const APP_TITLE = /^[A-Za-z0-9][A-Za-z0-9 &.,()+-]{0,59}$/;

/** @returns {string | null} why the name can't be an app name, or null */
export function appNameProblem(name) {
  if (!APP_NAME.test(name ?? '')) return 'an app name is 3-40 lowercase letters, digits and hyphens, starting with a letter and ending in a letter or digit';
  if (name.endsWith('-dev')) return 'an app name may not end in -dev (the dev environment adds it)';
  return null;
}

/** @returns {string | null} why the title can't be a display name, or null */
export function appTitleProblem(title) {
  if (!APP_TITLE.test(title ?? '')) return 'a display name is 1-60 letters, digits, spaces and & . , ( ) + -, starting with a letter or digit';
  return null;
}

/** @param {string} root */
export function renameManifest(root) {
  const manifest = JSON.parse(readFileSync(join(root, '.gizmodata', 'rename.json'), 'utf8'));
  if (!Array.isArray(manifest.files) || manifest.files.some(file => typeof file !== 'string')) {
    throw new Error('.gizmodata/rename.json must be {"files": ["<path>", ...]}');
  }
  return manifest.files;
}

/** The README line that links the app's page in GizmoData Cloud. */
export function cloudLinkLine(cloudUrl) {
  return `**[Open in GizmoData Cloud](${cloudUrl})**: this app's page (environments, deploys, monitoring).`;
}

/** @returns {string | null} why the URL can't be the app's page link, or null */
export function cloudUrlProblem(cloudUrl) {
  if (!/^https?:\/\/[^\s()<>]+$/.test(cloudUrl ?? '')) return 'the app\'s page is an http(s) URL without spaces or ( ) < >';
  return null;
}

/**
 * @param {string} text
 * @param {{ name: string, title: string, cloudUrl?: string }} app
 */
export function renameText(text, { name, title, cloudUrl }) {
  const renamed = text.replaceAll(TEMPLATE_NAME, name).replaceAll(TEMPLATE_TITLE, title);
  return cloudUrl ? renamed.replaceAll(CLOUD_LINK_MARKER, cloudLinkLine(cloudUrl)) : renamed;
}

/** Tracked files (git ls-files) holding either template name. */
export function filesNamingTemplate(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return files.filter(file => {
    let text;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      return false;
    }
    return text.includes(TEMPLATE_NAME) || text.includes(TEMPLATE_TITLE);
  });
}

/**
 * "template" while package.json still has the template's name (the rename hasn't landed), else "renamed".
 * @param {string} root
 * @returns {'template' | 'renamed'}
 */
export function renameState(root) {
  const { name } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (typeof name !== 'string' || !name) throw new Error('package.json has no "name".');
  return name === TEMPLATE_NAME ? 'template' : 'renamed';
}

function main() {
  const { values } = parseArgs({ options: { name: { type: 'string' }, title: { type: 'string' }, 'cloud-url': { type: 'string' }, check: { type: 'boolean' }, state: { type: 'boolean' } } });
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  if (values.state) {
    console.log(renameState(root));
    return;
  }
  if (values.check) {
    const left = filesNamingTemplate(root);
    if (left.length) {
      console.error(`Template names remain in: ${left.join(', ')}`);
      process.exit(1);
    }
    console.log('No template names remain.');
    return;
  }
  const cloudUrl = values['cloud-url'];
  const problem = appNameProblem(values.name) ?? appTitleProblem(values.title) ?? (cloudUrl === undefined ? null : cloudUrlProblem(cloudUrl));
  if (problem) {
    console.error(`Usage: node scripts/apply-rename.mjs --name <app> --title "<Display Name>" [--cloud-url <app page>] (${problem})`);
    process.exit(1);
  }
  for (const file of renameManifest(root)) {
    const path = join(root, file);
    writeFileSync(path, renameText(readFileSync(path, 'utf8'), { name: values.name, title: values.title, cloudUrl }));
  }
  console.log(`Renamed to ${values.name} ("${values.title}").`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
