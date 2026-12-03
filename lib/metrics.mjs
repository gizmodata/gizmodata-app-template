// Prometheus metrics for GizmoData Cloud's Monitoring tab.
//
// The app serves them on a separate listener (default port 9464, GET /metrics), started once per server process
// from instrumentation.ts. That port is never routed to the internet: GizmoData Cloud's Prometheus scrapes the pod
// directly, so scraping never wakes an asleep app. It collects only the series listed in README "Metrics" and
// drops everything else this endpoint serves.
//
// The names, labels and buckets below are what GizmoData Cloud's charts read. Keep them. Metrics you add are served
// here for your own tools; GizmoData Cloud doesn't collect them.
//
// Next.js loads modules more than once (one copy per route bundle, another for instrumentation.ts), so the registry
// and every metric live on globalThis: all copies record into the same ones.
import { createServer } from 'node:http';
import { collectDefaultMetrics, Counter, Histogram, Registry } from '@prometheus-io/client';

export const DEFAULT_METRICS_PORT = 9464;
export const DB_BUCKETS = Object.freeze([0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30]);
export const VITAL_BUCKETS = Object.freeze([0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]);
export const CLS_BUCKETS = Object.freeze([0.01, 0.05, 0.1, 0.15, 0.25, 0.5, 1]);
/** Web Vitals measured in time (milliseconds from the browser, recorded in seconds). */
export const TIME_VITALS = Object.freeze(['TTFB', 'FCP', 'LCP', 'INP']);
/** The largest time vital recorded, in seconds, and the largest CLS: larger values are recorded as these. */
export const MAX_VITAL_SECONDS = 60;
export const MAX_CLS = 10;
/** A vitals report is one small JSON object; anything bigger is refused unread. */
export const MAX_VITAL_BODY_BYTES = 256;
export const ROUTE_TYPES = Object.freeze(['render', 'route', 'action', 'proxy']);
const MAX_ROUTE_LENGTH = 200;

const STATE = Symbol.for('gizmodata.app.metrics');

function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    dbQueryDuration: new Histogram({
      name: 'app_db_query_duration_seconds',
      help: 'Hardcharger units of work (connect, if needed, plus the statements), by outcome.',
      labelNames: ['outcome'],
      buckets: [...DB_BUCKETS],
      registers: [registry],
    }),
    dbPoolWait: new Histogram({
      name: 'app_db_pool_wait_seconds',
      help: 'Time to get a Hardcharger connection: 0 when the pool had one open, else the time to open one.',
      buckets: [...DB_BUCKETS],
      registers: [registry],
    }),
    serverErrors: new Counter({
      name: 'app_server_errors_total',
      help: 'Errors thrown while serving a request, by route pattern and kind (Next.js onRequestError).',
      labelNames: ['route', 'route_type'],
      registers: [registry],
    }),
    webVitalSeconds: new Histogram({
      name: 'app_web_vital_seconds',
      help: "Core Web Vitals reported by signed-in visitors' browsers, in seconds.",
      labelNames: ['name'],
      buckets: [...VITAL_BUCKETS],
      registers: [registry],
    }),
    webVitalCls: new Histogram({
      name: 'app_web_vital_cls',
      help: "Cumulative Layout Shift reported by signed-in visitors' browsers.",
      buckets: [...CLS_BUCKETS],
      registers: [registry],
    }),
    server: /** @type {import('node:http').Server | null} */ (null),
  };
}

/** The process's metrics (created on first use). */
export function metrics() {
  return (globalThis[STATE] ??= createMetrics());
}

/** The registry, for metrics of your own (served on /metrics; GizmoData Cloud doesn't collect them). */
export function metricsRegistry() {
  return metrics().registry;
}

/**
 * Time one Hardcharger unit of work. Recording never changes what `run` returns or throws.
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function timeDbWork(run) {
  const started = performance.now();
  let outcome = 'error';
  try {
    const result = await run();
    outcome = 'ok';
    return result;
  } finally {
    safely(() => metrics().dbQueryDuration.observe({ outcome }, (performance.now() - started) / 1000));
  }
}

/** @param {number} ms the time it took to get a connection (0 when the pool had one) */
export function observePoolWait(ms) {
  if (Number.isFinite(ms) && ms >= 0) safely(() => metrics().dbPoolWait.observe(ms / 1000));
}

/**
 * The labels for one request error: Next.js's route pattern (never a URL: no query string, bounded length) and kind.
 * @param {unknown} context onRequestError's third argument
 * @returns {{ route: string, route_type: string }}
 */
export function serverErrorLabels(context) {
  const { routePath, routeType } = /** @type {{ routePath?: unknown, routeType?: unknown }} */ (context ?? {});
  let route = typeof routePath === 'string' ? routePath.split(/[?#]/, 1)[0] : '';
  if (!route.startsWith('/')) route = 'unknown';
  if (route.length > MAX_ROUTE_LENGTH) route = route.slice(0, MAX_ROUTE_LENGTH);
  const type = typeof routeType === 'string' && ROUTE_TYPES.includes(routeType) ? routeType : 'unknown';
  return { route, route_type: type };
}

/** @param {unknown} context onRequestError's third argument */
export function recordServerError(context) {
  safely(() => metrics().serverErrors.inc(serverErrorLabels(context)));
}

/**
 * Check one browser report ({ name, value }, value as web-vitals gives it: milliseconds, or CLS's score) and say
 * what to record. Unknown names and values that aren't finite numbers are refused; others are clamped to
 * 0..MAX_VITAL_SECONDS (time) or 0..MAX_CLS.
 * @param {unknown} report
 * @returns {{ ok: true, name: string, value: number } | { ok: false, reason: string }}
 */
export function parseVital(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return { ok: false, reason: 'not an object' };
  const { name, value } = /** @type {{ name?: unknown, value?: unknown }} */ (report);
  if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, reason: 'value is not a number' };
  if (name === 'CLS') return { ok: true, name, value: clamp(value, MAX_CLS) };
  if (typeof name === 'string' && TIME_VITALS.includes(name)) {
    return { ok: true, name, value: clamp(value / 1000, MAX_VITAL_SECONDS) };
  }
  return { ok: false, reason: 'unknown name' };
}

/** @param {{ name: string, value: number }} vital a parseVital result */
export function recordVital({ name, value }) {
  safely(() => {
    if (name === 'CLS') metrics().webVitalCls.observe(value);
    else metrics().webVitalSeconds.observe({ name }, value);
  });
}

/**
 * The metrics port from METRICS_PORT: the default when unset, null (no listener) for 0 or an invalid value.
 * @param {Record<string, string | undefined>} env
 * @returns {number | null}
 */
export function metricsPort(env) {
  const raw = env.METRICS_PORT?.trim();
  if (!raw) return DEFAULT_METRICS_PORT;
  if (!/^\d+$/.test(raw)) return null;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Start the metrics listener once per process: GET /metrics, 404 for anything else. A second call (Next.js dev
 * reloading instrumentation) reuses the first. A port already in use is logged, never fatal: the app keeps serving.
 * @param {{ port?: number | null, host?: string, log?: Pick<Console, 'warn' | 'info'> }} [options]
 * @returns {import('node:http').Server | null}
 */
export function startMetricsServer({ port = metricsPort(process.env), host = '0.0.0.0', log = console } = {}) {
  const state = metrics();
  if (state.server) return state.server;
  if (port == null) {
    if (process.env.METRICS_PORT?.trim() !== '0') log.warn('METRICS_PORT is not a port number (1-65535); metrics are off.');
    return null;
  }
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?', 1)[0];
    if (path !== '/metrics' || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n');
      return;
    }
    state.registry.metrics().then(
      body => {
        response.writeHead(200, { 'content-type': state.registry.contentType });
        response.end(request.method === 'HEAD' ? undefined : body);
      },
      () => response.writeHead(500, { 'content-type': 'text/plain' }).end('Metrics failed\n'),
    );
  });
  server.on('error', error => {
    log.warn(`Metrics listener on port ${port} failed: ${/** @type {NodeJS.ErrnoException} */ (error).code ?? error.message}`);
    if (state.server === server) state.server = null;
  });
  server.listen(port, host);
  server.unref(); // never keeps the process alive on shutdown
  state.server = server;
  return server;
}

function clamp(value, max) {
  return Math.min(Math.max(value, 0), max);
}

// Metrics must never break a request.
function safely(fn) {
  try {
    fn();
  } catch {
    // ignored
  }
}
