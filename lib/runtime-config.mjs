// Run-time configuration that GizmoData Cloud mounts into the app's pods.
//
// The platform mounts a Secret as a directory (read-only) at /var/run/gizmodata-app/:
//
//   database.json       {"hostname", "port", "use_tls", "tls_server_name", "catalog", "schema", "username",
//                        "sample_schema"}
//   database-password   the app environment's Hardcharger password (text)
//   oidc.json           {"issuer", "client_id", "client_secret", "redirect_uri"}
//   auth-secret         Auth.js AUTH_SECRET (32+ random bytes, base64)
//
// A replaced value appears in the same files without a restart (Reset database credentials, for one), so every
// reader below reads the files again on each call. Callers read them per new connection or per sign-in request;
// never keep the values for the life of the process.
//
// GIZMODATA_APP_CONFIG_DIR points somewhere else, for local development (see README "Run it locally").
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_CONFIG_DIR = '/var/run/gizmodata-app';
export const DEFAULT_SAMPLE_SCHEMA = 'tpch_gizmodata';

/** A configuration problem. The message names the file and field, never a secret value. */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function configDir(env = process.env) {
  return env.GIZMODATA_APP_CONFIG_DIR || DEFAULT_CONFIG_DIR;
}

function readText(dir, name) {
  const path = join(dir, name);
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new ConfigError(`Missing ${path}. GizmoData Cloud mounts it into the app's pods; for local development, create it (see README "Run it locally") or set GIZMODATA_APP_CONFIG_DIR.`);
    }
    throw new ConfigError(`Cannot read ${path} (${error?.code ?? 'error'}).`);
  }
}

function readJson(dir, name) {
  const path = join(dir, name);
  const text = readText(dir, name);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(`${path} is not valid JSON.`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(`${path} must hold a JSON object.`);
  }
  return value;
}

function requireStrings(path, object, names) {
  const missing = names.filter(name => typeof object[name] !== 'string' || object[name] === '');
  if (missing.length) {
    throw new ConfigError(`${path} is missing ${missing.map(name => `"${name}"`).join(', ')}.`);
  }
}

// Only a single trailing line break is dropped (a file written by hand often has one); a password may otherwise
// contain any character.
function stripTrailingNewline(text) {
  return text.replace(/\r?\n$/, '');
}

const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/**
 * The Hardcharger connection settings and password, read from the files now.
 *
 * `hostname` may be the cluster's address inside the Kubernetes cluster, whose name is not the one on the
 * server's certificate; `tls_server_name` then names the certificate's host, and the certificate is verified
 * against it (never skipped). Without it the certificate must match `hostname`.
 * @param {{ dir?: string }} [options]
 * @returns {{ hostname: string, port: number, useTls: boolean, tlsServerName: string | null, catalog: string, schema: string, username: string, password: string, sampleSchema: string }}
 */
export function readDatabaseConfig({ dir = configDir() } = {}) {
  const path = join(dir, 'database.json');
  const config = readJson(dir, 'database.json');
  requireStrings(path, config, ['hostname', 'catalog', 'schema', 'username']);
  if (!HOSTNAME.test(config.hostname)) throw new ConfigError(`${path}: "hostname" is not a host name.`);
  const port = config.port ?? 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError(`${path}: "port" must be a whole number from 1 to 65535.`);
  const useTls = config.use_tls ?? true;
  if (typeof useTls !== 'boolean') throw new ConfigError(`${path}: "use_tls" must be true or false.`);
  const tlsServerName = config.tls_server_name ?? null;
  if (tlsServerName !== null && (typeof tlsServerName !== 'string' || !HOSTNAME.test(tlsServerName) || /^[0-9.]+$/.test(tlsServerName))) {
    throw new ConfigError(`${path}: "tls_server_name" must be a host name.`);
  }
  const sampleSchema = config.sample_schema ?? DEFAULT_SAMPLE_SCHEMA;
  if (typeof sampleSchema !== 'string' || sampleSchema === '') throw new ConfigError(`${path}: "sample_schema" must be a schema name.`);
  const password = stripTrailingNewline(readText(dir, 'database-password'));
  if (!password) throw new ConfigError(`${join(dir, 'database-password')} is empty.`);
  return {
    hostname: config.hostname,
    port,
    useTls,
    // Only meaningful over TLS; ignored when "use_tls" is false.
    tlsServerName: useTls ? tlsServerName : null,
    catalog: config.catalog,
    schema: config.schema,
    username: config.username,
    password,
    sampleSchema,
  };
}

/**
 * The URL the Hardcharger client takes. TLS (with certificate verification) unless database.json says
 * "use_tls": false, which only a local development server should.
 * @param {{ hostname: string, port: number, useTls: boolean }} database
 * @returns {string}
 */
export function hardchargerUrl({ hostname, port, useTls }) {
  return `hardcharger://${hostname}:${port}${useTls ? '' : '?tls=false'}`;
}

/**
 * The options for @gizmodata/hardcharger's connect(). Over TLS the certificate is always verified: against
 * `tls_server_name` when database.json gives one (passed as the client's `tls.servername`, which sets both
 * the SNI name and the name the certificate is checked against), else against the host name. This function
 * never sets `tls.skipVerify`.
 * @param {ReturnType<typeof readDatabaseConfig>} database
 */
export function connectOptions(database) {
  return {
    url: hardchargerUrl(database),
    username: database.username,
    password: database.password,
    catalog: database.catalog,
    schema: database.schema,
    ...(database.useTls && database.tlsServerName ? { tls: { servername: database.tlsServerName } } : {}),
  };
}

/**
 * The sign-in client GizmoData Cloud registered for this app environment, read from the file now.
 * @param {{ dir?: string }} [options]
 * @returns {{ issuer: string, clientId: string, clientSecret: string, redirectUri: string | null }}
 */
export function readOidcConfig({ dir = configDir() } = {}) {
  const path = join(dir, 'oidc.json');
  const config = readJson(dir, 'oidc.json');
  requireStrings(path, config, ['issuer', 'client_id', 'client_secret']);
  let issuer;
  try {
    issuer = new URL(config.issuer);
  } catch {
    throw new ConfigError(`${path}: "issuer" is not a URL.`);
  }
  if (issuer.protocol !== 'https:' && issuer.hostname !== '127.0.0.1' && issuer.hostname !== 'localhost') {
    throw new ConfigError(`${path}: "issuer" must be an https URL.`);
  }
  return {
    issuer: config.issuer,
    clientId: config.client_id,
    clientSecret: config.client_secret,
    redirectUri: typeof config.redirect_uri === 'string' && config.redirect_uri ? config.redirect_uri : null,
  };
}

/**
 * Auth.js's secret (it encrypts the session cookie), read from the file now.
 * @param {{ dir?: string }} [options]
 * @returns {string}
 */
export function readAuthSecret({ dir = configDir() } = {}) {
  const secret = readText(dir, 'auth-secret').trim();
  if (secret.length < 32) throw new ConfigError(`${join(dir, 'auth-secret')} must hold at least 32 characters.`);
  return secret;
}

// Secrets of the app's own, mapped as files on the app's page in GizmoData Cloud (README "Secrets"). They are
// mounted read-only in APP_SECRETS_DIR (/var/run/gizmodata-app-secrets), which is set only when the environment
// has at least one secret mapped. A file name is a bare name: no directories, no leading dot.
const SECRET_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * A secret file's content, exactly as stored (no trimming), read from APP_SECRETS_DIR now. Server code only.
 * @param {string} name the file name the secret is mapped as, e.g. "service-account.json"
 * @param {{ env?: Record<string, string | undefined> }} [options]
 * @returns {string}
 */
export function readSecretFile(name, { env = process.env } = {}) {
  if (typeof name !== 'string' || !SECRET_FILE_NAME.test(name)) {
    throw new ConfigError('A secret file name is a bare file name (letters, digits, ".", "_" and "-", not starting with "." and with no "/").');
  }
  const dir = env.APP_SECRETS_DIR;
  if (!dir) {
    throw new ConfigError(`APP_SECRETS_DIR is not set, so there is no secret file "${name}". Map a secret as a file on the app's page in GizmoData Cloud (the environment's Secrets section); for local development, set APP_SECRETS_DIR to a folder (see README "Secrets").`);
  }
  const path = join(dir, name);
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new ConfigError(`Missing ${path}. Map a secret as the file "${name}" in this environment's Secrets section on the app's page in GizmoData Cloud; for local development, create it (see README "Secrets").`);
    }
    throw new ConfigError(`Cannot read ${path} (${error?.code ?? 'error'}).`);
  }
}

/**
 * A SQL identifier, quoted. Only names from configuration or the application's own code go through here;
 * values a user types are always bound with `?`.
 * @param {string} name
 * @returns {string}
 */
export function quoteIdentifier(name) {
  if (typeof name !== 'string' || name === '' || name.includes('\0')) throw new ConfigError('Invalid SQL identifier.');
  return `"${name.replaceAll('"', '""')}"`;
}
