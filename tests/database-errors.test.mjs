import test from 'node:test';
import assert from 'node:assert/strict';
import { HardchargerError } from '@gizmodata/hardcharger';
import { classifyDatabaseError, databaseFailure, describeDatabaseError } from '../lib/database-errors.mjs';
import { ConfigError } from '../lib/runtime-config.mjs';

// The shapes below are the ones the client raised against a running Hardcharger 2.14 and a stand-in for a stopped
// cluster (code, status, sqlstate); the message never matters.
const error = fields => Object.assign(new Error('SELECT secret FROM somewhere; host 10.0.0.1'), fields);

test('a stopped or starting cluster reads as waking up', () => {
  assert.equal(classifyDatabaseError(error({ code: 'server_resuming', status: 503 })), 'waking');
  assert.equal(classifyDatabaseError(error({ code: 'client_transport_error' })), 'waking');
  assert.equal(classifyDatabaseError(error({ code: 'server_draining', status: 503 })), 'waking');
  for (const status of [502, 503, 504]) assert.equal(classifyDatabaseError(error({ code: 'client_http_error', status })), 'waking');
  assert.equal(classifyDatabaseError(error({ code: 'client_http_error', status: 404 })), 'other');
});

test('only a permission error or a missing object gets the roles hint', () => {
  assert.equal(classifyDatabaseError(error({ code: 'permission_denied', status: 403, sqlstate: '42501' })), 'not-readable');
  assert.equal(classifyDatabaseError(error({ code: 'sql_error', status: 400, sqlstate: '42P01' })), 'not-readable');
  assert.equal(classifyDatabaseError(error({ code: 'sql_error', status: 400, sqlstate: '42601' })), 'other');
  assert.equal(classifyDatabaseError(error({ code: 'execution_error', status: 422 })), 'other');
});

test('refused credentials, configuration problems and unknown errors are told apart', () => {
  assert.equal(classifyDatabaseError(error({ code: 'invalid_credentials', status: 401 })), 'credentials');
  assert.equal(classifyDatabaseError(new ConfigError('/x/database.json: missing "hostname".')), 'config');
  assert.equal(classifyDatabaseError(new Error('boom')), 'other');
  assert.equal(classifyDatabaseError(undefined), 'other');
});

test("the driver's own error class classifies by its code", () => {
  const real = new HardchargerError({ code: 'server_resuming', status: 503, detail: 'starting' });
  assert.equal(real.code, 'server_resuming');
  assert.equal(classifyDatabaseError(real), 'waking');
});

test('descriptions never carry the driver message', () => {
  assert.equal(describeDatabaseError(error({ code: 'sql_error' })), 'The database answered "sql_error".');
  assert.equal(describeDatabaseError(new Error('secret')), 'The database could not be reached.');
  assert.deepEqual(databaseFailure(error({ code: 'server_resuming' })), { kind: 'waking', message: 'The database answered "server_resuming".' });
});
