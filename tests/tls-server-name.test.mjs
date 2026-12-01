// The Hardcharger client really verifies the server's certificate against tls.servername: a TLS server on
// 127.0.0.1 holds a certificate for db.example.test only (made with openssl for this test, from a CA made with
// it). Connecting to 127.0.0.1 with servername db.example.test gets past TLS (the server then answers 404, as
// it isn't Hardcharger); without servername, or with another name, the handshake is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from '@gizmodata/hardcharger';
import { connectOptions } from '../lib/runtime-config.mjs';

function makeCertificates(dir) {
  const run = args => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Test CA', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=db.example.test', '-keyout', 'server.key', '-out', 'server.csr']);
  writeFileSync(join(dir, 'ext.cnf'), 'subjectAltName=DNS:db.example.test\nextendedKeyUsage=serverAuth\n');
  run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'ext.cnf', '-out', 'server.pem']);
  return { ca: readFileSync(join(dir, 'ca.pem'), 'utf8'), cert: readFileSync(join(dir, 'server.pem'), 'utf8'), key: readFileSync(join(dir, 'server.key'), 'utf8') };
}

test('the client checks the certificate against tls_server_name, and refuses a mismatch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tls-name-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const { ca, cert, key } = makeCertificates(dir);
  const sniSeen = [];
  const server = createServer({ cert, key }, (req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not here');
  });
  server.on('secureConnection', socket => sniSeen.push(socket.servername));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const database = { hostname: '127.0.0.1', port, useTls: true, catalog: 'lake', schema: 's', username: 'u', password: 'p', sampleSchema: 'tpch_gizmodata' };

  async function attempt(tlsServerName) {
    const options = connectOptions({ ...database, tlsServerName });
    // The test CA stands in for the public CA a real cluster's certificate chains to.
    try {
      const conn = await connect({ ...options, tls: { ...options.tls, ca }, resumeTimeout: 0 });
      await conn.close();
      return { ok: true };
    } catch (error) {
      const causes = [];
      for (let e = error; e; e = e.cause) causes.push(`${e.code ?? ''} ${e.message ?? ''}`);
      return { ok: false, code: error.code, causes: causes.join(' | ') };
    }
  }

  const matching = await attempt("db.example.test");
  // Past TLS: the client reached the server's HTTP answer (404: it isn't Hardcharger), not a certificate error.
  assert.equal(matching.code, 'client_protocol_error', matching.causes);
  assert.match(matching.causes, /HTTP 404/);
  assert.doesNotMatch(matching.causes, /ERR_TLS|altname|certificate|UNABLE_TO_VERIFY/i, matching.causes);
  assert.ok(sniSeen.includes('db.example.test'), `SNI sent: ${JSON.stringify(sniSeen)}`);

  const without = await attempt(null);
  assert.equal(without.ok, false);
  assert.match(without.causes, /ERR_TLS_CERT_ALTNAME_INVALID|altname|does not match/i, without.causes);

  const wrong = await attempt('other.example.test');
  assert.equal(wrong.ok, false);
  assert.match(wrong.causes, /ERR_TLS_CERT_ALTNAME_INVALID|altname|does not match/i, wrong.causes);
});
