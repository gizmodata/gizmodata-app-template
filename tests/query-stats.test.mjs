import test from 'node:test';
import assert from 'node:assert/strict';
import { describePage, describeResult, formatAge, formatConnect, formatDuration, MAX_WAKE_RETRIES, refreshRequest, wakeRetryDelaySeconds } from '../lib/query-stats.mjs';

const ids = ['top-customers', 'revenue-by-nation'];

test('a refresh names all queries or one known query; anything else is ignored', () => {
  assert.deepEqual([...refreshRequest('all', ids)], ids);
  assert.deepEqual([...refreshRequest('top-customers', ids)], ['top-customers']);
  for (const junk of [undefined, '', 'ALL', 'sample:top-customers', 'nope', ['all', 'all'], ['top-customers']]) {
    assert.equal(refreshRequest(junk, ids).size, 0, String(junk));
  }
});

test('durations read as people expect', () => {
  assert.equal(formatDuration(0.42), '0.4 ms');
  assert.equal(formatDuration(37.4), '37 ms');
  assert.equal(formatDuration(9.97), '10 ms');
  assert.equal(formatDuration(999.6), '1.00 s');
  assert.equal(formatDuration(999.4), '999 ms');
  assert.equal(formatDuration(1234), '1.23 s');
  assert.equal(formatDuration(-1), '–');
  assert.equal(formatDuration(Number.NaN), '–');
});

test('ages read as people expect', () => {
  assert.equal(formatAge(200), 'just now');
  assert.equal(formatAge(12_400), '12 s ago');
  assert.equal(formatAge(4 * 60_000 + 10_000), '4 min ago');
});

const timing = { connectMs: 12.3, queryMs: 85.6, totalMs: 97.9, rows: 10, queriedAt: 1_000_000 };

test('a result queried now shows its rows and times', () => {
  assert.equal(describeResult({ timing, fromCache: false, now: 1_000_050 }), '10 rows in 98 ms (connect 12 ms, query 86 ms). Queried now.');
  assert.equal(describeResult({ timing: { ...timing, rows: 1 }, fromCache: false, now: 1_000_050 }), '1 row in 98 ms (connect 12 ms, query 86 ms). Queried now.');
});

test("a cached result shows the original query's times and its age, never as if just queried", () => {
  assert.equal(describeResult({ timing, fromCache: true, now: 1_042_000 }), "10 rows in 98 ms (connect 12 ms, query 86 ms), from this pod's cache (queried 42 s ago).");
  assert.match(describeResult({ timing, fromCache: true, now: 1_002_000, refreshThrottled: true }), /Refreshed moments ago, so that result is shown \(at most one refresh every 5 s\)\.$/);
});

test('the page line counts queries by where they came from', () => {
  assert.equal(describePage([{ failed: false, fromCache: false }, { failed: false, fromCache: true }], 143.2), '2 queries in 143 ms: 1 queried now, 1 from cache.');
  assert.equal(describePage([{ failed: true, fromCache: false }], 2051), '1 query in 2.05 s: 1 failed.');
  assert.equal(describePage([], 0.2), '0 queries in 0.2 ms.');
});

test('wake-up retries back off and stop', () => {
  const delays = Array.from({ length: MAX_WAKE_RETRIES }, (_, index) => wakeRetryDelaySeconds(index + 1));
  assert.deepEqual(delays, [5, 10, 15, 20, 30, 30, 30, 30]);
  assert.equal(wakeRetryDelaySeconds(MAX_WAKE_RETRIES + 1), null);
  assert.equal(wakeRetryDelaySeconds(0), null);
  assert.equal(wakeRetryDelaySeconds(1.5), null);
});

test('a reused pooled connection reads as connect 0 ms (pooled)', () => {
  assert.equal(formatConnect({ connectMs: 0, pooled: true }), '0 ms (pooled)');
  assert.equal(formatConnect({ connectMs: 55.2 }), '55 ms');
  assert.equal(
    describeResult({ timing: { connectMs: 0, pooled: true, queryMs: 9.6, totalMs: 9.6, rows: 10, queriedAt: 5 }, fromCache: false, now: 6 }),
    '10 rows in 9.6 ms (connect 0 ms (pooled), query 9.6 ms). Queried now.',
  );
});
