import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigError, DEFAULT_CONFIG_DIR, configDir, connectOptions, hardchargerUrl, quoteIdentifier, readAuthSecret, readDatabaseConfig, readOidcConfig,
  readSecretFile,
} from '../lib/runtime-config.mjs';

const database = {
  hostname: 'my-cluster.us-east-1.aws.sql.example.com',
  port: 443,
  use_tls: true,
  catalog: 'lake',
  schema: 'fi_chargeback_dev',
  username: 'fi-chargeback-dev@acme.gizmodata.app',
  sample_schema: 'tpch_gizmodata',
};
const oidc = {
  issuer: 'https://cloud.example.com/api/oidc/apps/1234',
  client_id: 'client-1',
  client_secret: 'client-secret-1',
  redirect_uri: 'https://fi-chargeback-dev.acme.gizmodata.app/api/auth/callback/gizmodata',
};

function mount(files) {
  const dir = mkdtempSync(join(tmpdir(), 'gizmodata-app-'));
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  return dir;
}

// A Kubernetes Secret volume replaces its files by swapping a symlinked directory; a rename is the closest
// a test gets to that: the path stays, the content changes underneath.
function replace(dir, name, value) {
  const staging = join(dir, `.${name}.new`);
  writeFileSync(staging, typeof value === 'string' ? value : JSON.stringify(value));
  renameSync(staging, join(dir, name));
}

test('the files live in /var/run/gizmodata-app unless GIZMODATA_APP_CONFIG_DIR says otherwise', () => {
  assert.equal(DEFAULT_CONFIG_DIR, '/var/run/gizmodata-app');
  assert.equal(configDir({}), '/var/run/gizmodata-app');
  assert.equal(configDir({ GIZMODATA_APP_CONFIG_DIR: '/tmp/x' }), '/tmp/x');
});

test('database.json and database-password are read in full', t => {
  const dir = mount({ 'database.json': database, 'database-password': 'p@ss:w0rd;)"\'' });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.deepEqual(readDatabaseConfig({ dir }), {
    hostname: database.hostname,
    port: 443,
    useTls: true,
    tlsServerName: null,
    catalog: 'lake',
    schema: 'fi_chargeback_dev',
    username: 'fi-chargeback-dev@acme.gizmodata.app',
    password: 'p@ss:w0rd;)"\'',
    sampleSchema: 'tpch_gizmodata',
  });
});

test('a replaced password or setting is read on the next call, without a restart', t => {
  const dir = mount({ 'database.json': database, 'database-password': 'first' });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.equal(readDatabaseConfig({ dir }).password, 'first');
  replace(dir, 'database-password', 'second');
  replace(dir, 'database.json', { ...database, port: 31337 });
  const now = readDatabaseConfig({ dir });
  assert.equal(now.password, 'second');
  assert.equal(now.port, 31337);
  replace(dir, 'oidc.json', oidc);
  assert.equal(readOidcConfig({ dir }).clientSecret, 'client-secret-1');
  replace(dir, 'oidc.json', { ...oidc, client_secret: 'client-secret-2' });
  assert.equal(readOidcConfig({ dir }).clientSecret, 'client-secret-2');
});

test('only one trailing line break is dropped from the password', t => {
  const dir = mount({ 'database.json': database, 'database-password': ' spaced \n' });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.equal(readDatabaseConfig({ dir }).password, ' spaced ');
});

test('defaults: port 443, TLS on, sample schema tpch_gizmodata', t => {
  const { port, use_tls, sample_schema, ...rest } = database;
  const dir = mount({ 'database.json': rest, 'database-password': 'x' });
  t.after(() => rmSync(dir, { recursive: true }));
  const config = readDatabaseConfig({ dir });
  assert.equal(config.port, 443);
  assert.equal(config.useTls, true);
  assert.equal(config.sampleSchema, 'tpch_gizmodata');
});

test('a missing file is named, with what to do', t => {
  const dir = mount({ 'database.json': database });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.throws(() => readDatabaseConfig({ dir }), error => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, new RegExp(`^Missing ${join(dir, 'database-password').replaceAll('/', '\\/')}\\.`));
    assert.match(error.message, /GIZMODATA_APP_CONFIG_DIR/);
    return true;
  });
  assert.throws(() => readOidcConfig({ dir }), /Missing .*oidc\.json/);
  assert.throws(() => readAuthSecret({ dir }), /Missing .*auth-secret/);
  assert.throws(() => readDatabaseConfig({ dir: join(dir, 'nowhere') }), /Missing .*nowhere\/database\.json/);
});

test('missing fields are named, every one of them', t => {
  const dir = mount({ 'database.json': { hostname: database.hostname, catalog: '' }, 'database-password': 'x', 'oidc.json': { issuer: oidc.issuer } });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.throws(() => readDatabaseConfig({ dir }), /database\.json is missing "catalog", "schema", "username"\.$/);
  assert.throws(() => readOidcConfig({ dir }), /oidc\.json is missing "client_id", "client_secret"\.$/);
});

test('bad values are refused with the field named, never the value', t => {
  const dir = mount({ 'database-password': 'secret-value' });
  t.after(() => rmSync(dir, { recursive: true }));
  const cases = [
    [{ ...database, port: '443' }, /"port" must be a whole number/],
    [{ ...database, port: 70000 }, /"port" must be a whole number/],
    [{ ...database, use_tls: 'yes' }, /"use_tls" must be true or false/],
    [{ ...database, hostname: 'host/with/path' }, /"hostname" is not a host name/],
    [{ ...database, sample_schema: '' }, /"sample_schema" must be a schema name/],
  ];
  for (const [value, message] of cases) {
    replace(dir, 'database.json', value);
    assert.throws(() => readDatabaseConfig({ dir }), error => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /secret-value/);
      return true;
    });
  }
  replace(dir, 'database.json', '{not json');
  assert.throws(() => readDatabaseConfig({ dir }), /database\.json is not valid JSON\./);
  replace(dir, 'database.json', '[1]');
  assert.throws(() => readDatabaseConfig({ dir }), /must hold a JSON object/);
  replace(dir, 'database.json', database);
  replace(dir, 'database-password', '\n');
  assert.throws(() => readDatabaseConfig({ dir }), /database-password is empty/);
});

test('the sign-in client: an https issuer, its secret, and the redirect URI', t => {
  const dir = mount({ 'oidc.json': oidc, 'auth-secret': `${'a'.repeat(43)}=\n` });
  t.after(() => rmSync(dir, { recursive: true }));
  assert.deepEqual(readOidcConfig({ dir }), { issuer: oidc.issuer, clientId: 'client-1', clientSecret: 'client-secret-1', redirectUri: oidc.redirect_uri });
  assert.equal(readAuthSecret({ dir }), `${'a'.repeat(43)}=`);
  replace(dir, 'oidc.json', { ...oidc, issuer: 'http://cloud.example.com/api' });
  assert.throws(() => readOidcConfig({ dir }), /"issuer" must be an https URL/);
  replace(dir, 'oidc.json', { ...oidc, issuer: 'not a url' });
  assert.throws(() => readOidcConfig({ dir }), /"issuer" is not a URL/);
  replace(dir, 'auth-secret', 'short');
  assert.throws(() => readAuthSecret({ dir }), /at least 32 characters/);
});

test('the Hardcharger URL keeps TLS on unless use_tls is false', () => {
  assert.equal(hardchargerUrl({ hostname: 'db.example.com', port: 443, useTls: true }), 'hardcharger://db.example.com:443');
  assert.equal(hardchargerUrl({ hostname: '127.0.0.1', port: 31337, useTls: false }), 'hardcharger://127.0.0.1:31337?tls=false');
});

test('identifiers are quoted, quotes doubled', () => {
  assert.equal(quoteIdentifier('tpch_gizmodata'), '"tpch_gizmodata"');
  assert.equal(quoteIdentifier('we"ird'), '"we""ird"');
  assert.throws(() => quoteIdentifier(''), ConfigError);
  assert.throws(() => quoteIdentifier('a\0b'), ConfigError);
});

test('tls_server_name: read when TLS is on, checked, ignored without TLS', t => {
  const dir = mount({ 'database.json': { ...database, hostname: 'hc.cluster-ns.svc.cluster.local', port: 31337, tls_server_name: 'my-cluster.us-east-1.aws.sql.example.com' }, 'database-password': 'x' });
  t.after(() => rmSync(dir, { recursive: true }));
  const config = readDatabaseConfig({ dir });
  assert.equal(config.hostname, 'hc.cluster-ns.svc.cluster.local');
  assert.equal(config.port, 31337);
  assert.equal(config.tlsServerName, 'my-cluster.us-east-1.aws.sql.example.com');
  replace(dir, 'database.json', { ...database, use_tls: false, tls_server_name: 'my-cluster.example.com' });
  assert.equal(readDatabaseConfig({ dir }).tlsServerName, null);
  for (const bad of ['', 'has space', 'a/b', 42, '10.0.0.1']) {
    replace(dir, 'database.json', { ...database, tls_server_name: bad });
    assert.throws(() => readDatabaseConfig({ dir }), /"tls_server_name" must be a host name/, String(bad));
  }
});

test('connect options: verify against tls_server_name, never skip verification', () => {
  const base = { hostname: 'hc.ns.svc.cluster.local', port: 31337, catalog: 'lake', schema: 'app_dev', username: 'u', password: 'p', sampleSchema: 'tpch_gizmodata' };
  assert.deepEqual(connectOptions({ ...base, useTls: true, tlsServerName: 'my-cluster.example.com' }), {
    url: 'hardcharger://hc.ns.svc.cluster.local:31337',
    username: 'u',
    password: 'p',
    catalog: 'lake',
    schema: 'app_dev',
    tls: { servername: 'my-cluster.example.com' },
  });
  assert.equal('tls' in connectOptions({ ...base, useTls: true, tlsServerName: null }), false);
  const plain = connectOptions({ ...base, useTls: false, tlsServerName: 'ignored.example.com' });
  assert.equal(plain.url, 'hardcharger://hc.ns.svc.cluster.local:31337?tls=false');
  assert.equal('tls' in plain, false);
  for (const options of [connectOptions({ ...base, useTls: true, tlsServerName: 'x.example.com' }), plain]) {
    assert.equal(JSON.stringify(options).includes('skipVerify'), false);
  }
});

test('a secret file is read from APP_SECRETS_DIR exactly as stored', t => {
  const content = '{"type": "service_account", "private_key": "not-a-real-key"}\n';
  const dir = mount({ 'service-account.json': content, 'smtp_password.txt': 'not-a-real-password' });
  t.after(() => rmSync(dir, { recursive: true }));
  const env = { APP_SECRETS_DIR: dir };
  assert.equal(readSecretFile('service-account.json', { env }), content);
  assert.equal(readSecretFile('smtp_password.txt', { env }), 'not-a-real-password');
  replace(dir, 'smtp_password.txt', 'second');
  assert.equal(readSecretFile('smtp_password.txt', { env }), 'second');
});

test('a secret file name with a directory, a leading dot or other characters is refused before any read', t => {
  const dir = mount({ 'ok.txt': 'x' });
  t.after(() => rmSync(dir, { recursive: true }));
  const env = { APP_SECRETS_DIR: dir };
  for (const bad of ['', '../ok.txt', 'a/b', 'a\\b', '/etc/passwd', '.hidden', '..', 'with space', 'a\0b', 'x'.repeat(129), 42, undefined]) {
    assert.throws(() => readSecretFile(bad, { env }), error => error instanceof ConfigError && /bare file name/.test(error.message), String(bad));
  }
  // The longest name allowed (128 characters) passes the check and is simply not there.
  assert.throws(() => readSecretFile('x'.repeat(128), { env }), /^ConfigError: Missing /);
});

test('without APP_SECRETS_DIR, or without the file, the error says where to map it', t => {
  assert.throws(() => readSecretFile('service-account.json', { env: {} }),
    error => error instanceof ConfigError && /APP_SECRETS_DIR is not set/.test(error.message) && /"service-account\.json"/.test(error.message));
  assert.throws(() => readSecretFile('service-account.json', { env: { APP_SECRETS_DIR: '' } }), /APP_SECRETS_DIR is not set/);
  const dir = mount({});
  t.after(() => rmSync(dir, { recursive: true }));
  assert.throws(() => readSecretFile('service-account.json', { env: { APP_SECRETS_DIR: dir } }),
    error => error instanceof ConfigError && error.message.startsWith(`Missing ${join(dir, 'service-account.json')}.`) && /Secrets section/.test(error.message));
});
