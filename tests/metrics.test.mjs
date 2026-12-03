import test from 'node:test';
import assert from 'node:assert/strict';
import {
  metrics, metricsPort, parseVital, recordVital, serverErrorLabels, startMetricsServer, timeDbWork, observePoolWait,
  DEFAULT_METRICS_PORT,
} from '../lib/metrics.mjs';
import { readLimitedText } from '../lib/limited-body.mjs';
import { onRequestError } from '../instrumentation.ts';

const quiet = { warn() {}, info() {} };

async function scrape(port, path = '/metrics', method = 'GET') {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method });
  return { status: response.status, type: response.headers.get('content-type'), body: await response.text() };
}

test('the metrics listener serves the contract names on GET /metrics and 404 elsewhere', async () => {
  await timeDbWork(async () => 'rows');
  await assert.rejects(timeDbWork(async () => { throw Object.assign(new Error('boom'), { code: 'sql_error' }); }), /boom/);
  observePoolWait(12);
  recordVital(/** @type {any} */ (parseVital({ name: 'LCP', value: 1800 })));
  recordVital(/** @type {any} */ (parseVital({ name: 'CLS', value: 0.07 })));
  metrics().serverErrors.inc({ route: '/notes', route_type: 'render' });

  // Port 0 here is an ephemeral port for the test; METRICS_PORT=0 turns the listener off (metricsPort below).
  const server = startMetricsServer({ port: 0, host: '127.0.0.1', log: quiet });
  assert.ok(server);
  try {
    await new Promise(resolve => server.listening ? resolve() : server.once('listening', resolve));
    assert.equal(startMetricsServer({ port: 0, log: quiet }), server, 'a second start reuses the first listener');
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    const { status, type, body } = await scrape(port);
    assert.equal(status, 200);
    assert.match(type ?? '', /^text\/plain/);
    for (const name of [
      'nodejs_eventloop_lag_p99_seconds', 'nodejs_heap_size_used_bytes', 'nodejs_heap_size_total_bytes',
      'nodejs_gc_duration_seconds', 'process_cpu_seconds_total', 'process_resident_memory_bytes',
      'app_db_query_duration_seconds', 'app_db_pool_wait_seconds', 'app_server_errors_total',
      'app_web_vital_seconds', 'app_web_vital_cls',
    ]) {
      assert.match(body, new RegExp(`^# TYPE ${name} `, 'm'), name);
    }
    assert.match(body, /^app_db_query_duration_seconds_count\{outcome="ok"\} 1$/m);
    assert.match(body, /^app_db_query_duration_seconds_count\{outcome="error"\} 1$/m);
    assert.match(body, /^app_db_query_duration_seconds_bucket\{le="30",outcome="ok"\} 1$/m);
    assert.match(body, /^app_db_pool_wait_seconds_bucket\{le="0.025"\} 1$/m);
    assert.match(body, /^app_web_vital_seconds_bucket\{le="2",name="LCP"\} 1$/m);
    assert.match(body, /^app_web_vital_seconds_bucket\{le="1.5",name="LCP"\} 0$/m);
    assert.match(body, /^app_web_vital_cls_bucket\{le="0.1"\} 1$/m);
    // Nothing outside the names GizmoData Cloud keeps.
    for (const line of body.split('\n').filter(line => line && !line.startsWith('#'))) {
      assert.match(line, /^(app_|nodejs_|process_)/, line);
    }
    assert.equal((await scrape(port, '/')).status, 404);
    assert.equal((await scrape(port, '/metrics/x')).status, 404);
    assert.equal((await scrape(port, '/metrics', 'POST')).status, 404);
    assert.equal((await scrape(port, '/metrics?x=1')).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    metrics().server = null;
  }
});

test('METRICS_PORT: unset is 9464, 0 or junk turns the listener off', () => {
  assert.equal(metricsPort({}), DEFAULT_METRICS_PORT);
  assert.equal(metricsPort({ METRICS_PORT: '' }), 9464);
  assert.equal(metricsPort({ METRICS_PORT: '9100' }), 9100);
  for (const off of ['0', '-1', '65536', '9464abc', '1e3', 'http']) assert.equal(metricsPort({ METRICS_PORT: off }), null, off);
  assert.equal(startMetricsServer({ port: null, log: quiet }), null);
});

test('only TTFB, FCP, LCP, INP and CLS are accepted', () => {
  for (const name of ['TTFB', 'FCP', 'LCP', 'INP', 'CLS']) assert.equal(parseVital({ name, value: 1 }).ok, true, name);
  for (const report of [
    { name: 'FID', value: 10 }, { name: 'Next.js-hydration', value: 10 }, { name: 'lcp', value: 10 }, { name: '', value: 1 },
    { name: 'LCP', value: '100' }, { name: 'LCP', value: Number.NaN }, { name: 'LCP', value: Infinity }, { name: 'LCP' },
    null, 'LCP', [{ name: 'LCP', value: 1 }], { name: ['LCP'], value: 1 },
  ]) {
    assert.equal(parseVital(report).ok, false, JSON.stringify(report));
  }
});

test('vitals are recorded in seconds and clamped to sane ranges', () => {
  assert.deepEqual(parseVital({ name: 'TTFB', value: 250 }), { ok: true, name: 'TTFB', value: 0.25 });
  assert.deepEqual(parseVital({ name: 'LCP', value: 3_600_000 }), { ok: true, name: 'LCP', value: 60 });
  assert.deepEqual(parseVital({ name: 'INP', value: -5 }), { ok: true, name: 'INP', value: 0 });
  assert.deepEqual(parseVital({ name: 'CLS', value: 0.12 }), { ok: true, name: 'CLS', value: 0.12 });
  assert.deepEqual(parseVital({ name: 'CLS', value: 1e9 }), { ok: true, name: 'CLS', value: 10 });
});

test('a vitals body over the limit is refused, by header or by size', async () => {
  const small = JSON.stringify({ name: 'LCP', value: 1 });
  assert.equal(await readLimitedText(new Request('http://x/', { method: 'POST', body: small }), 256), small);
  assert.equal(await readLimitedText(new Request('http://x/', { method: 'POST', body: 'x'.repeat(257) }), 256), null);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(200)); c.enqueue(new Uint8Array(200)); c.close(); } });
  assert.equal(await readLimitedText(new Request('http://x/', { method: 'POST', body: stream, duplex: 'half' }), 256), null);
});

test('server errors are labelled by route pattern, never a URL', () => {
  assert.deepEqual(serverErrorLabels({ routePath: '/notes/[id]', routeType: 'render' }), { route: '/notes/[id]', route_type: 'render' });
  assert.deepEqual(serverErrorLabels({ routePath: '/api/vitals?token=abc', routeType: 'route' }), { route: '/api/vitals', route_type: 'route' });
  assert.deepEqual(serverErrorLabels({ routePath: 'https://evil.example/x', routeType: 'middleware' }), { route: 'unknown', route_type: 'unknown' });
  assert.deepEqual(serverErrorLabels(undefined), { route: 'unknown', route_type: 'unknown' });
  assert.equal(serverErrorLabels({ routePath: `/${'a'.repeat(500)}`, routeType: 'action' }).route.length, 200);
});

test("instrumentation's onRequestError counts the error under its route pattern", async () => {
  const previous = process.env.NEXT_RUNTIME;
  process.env.NEXT_RUNTIME = 'nodejs';
  try {
    const context = { routerKind: 'App Router', routePath: '/notes/[id]', routeType: 'render', renderSource: 'react-server-components' };
    const request = { path: '/notes/42?secret=1', method: 'GET', headers: {} };
    await onRequestError(new Error('boom'), request, /** @type {any} */ (context));
    await onRequestError(new Error('boom'), request, /** @type {any} */ (context));
    const body = await metrics().registry.metrics();
    assert.match(body, /^app_server_errors_total\{route="\/notes\/\[id\]",route_type="render"\} 2$/m);
    assert.doesNotMatch(body, /notes\/42|secret/);
  } finally {
    if (previous === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = previous;
  }
});
