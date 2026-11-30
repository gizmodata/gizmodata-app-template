import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleQueries, normalizeRows } from '../lib/sample-queries.mjs';
import { NOTE_MAX_LENGTH, notesSql, parseNote, utcTimestamp } from '../lib/notes-sql.mjs';

test('the sample queries read the configured catalog and sample schema, quoted', () => {
  const queries = sampleQueries({ catalog: 'lake', sampleSchema: 'tpch_gizmodata' });
  assert.deepEqual(queries.map(q => q.id), ['top-customers', 'revenue-by-nation']);
  for (const { sql } of queries) {
    assert.match(sql, /FROM "lake"\."tpch_gizmodata"\.customer AS c/);
    assert.doesNotMatch(sql, /\?/);
  }
  assert.match(sampleQueries({ catalog: 'we"ird', sampleSchema: 's' })[0].sql, /"we""ird"\."s"\.customer/);
});

test('BIGINT becomes decimal text and column names lower case', () => {
  assert.deepEqual(normalizeRows([{ ORDERS: 12345678901234567890n, Revenue: 1.5, nation: 'FRANCE' }]), [
    { orders: '12345678901234567890', revenue: 1.5, nation: 'FRANCE' },
  ]);
});

test('the notes table is named in full, in the app schema, and every value is bound', () => {
  const sql = notesSql({ catalog: 'lake', schema: 'fi_chargeback_dev' });
  assert.equal(sql.table, '"lake"."fi_chargeback_dev".notes');
  assert.match(sql.create, /^CREATE TABLE IF NOT EXISTS "lake"\."fi_chargeback_dev"\.notes/);
  assert.equal(sql.insert.split('?').length - 1, 4);
  assert.match(sql.list, /ORDER BY created_at DESC\nLIMIT 50$/);
});

test('a note is trimmed, required, and bounded', () => {
  assert.equal(parseNote('  hello  '), 'hello');
  assert.throws(() => parseNote('   '), /Write a note first/);
  assert.throws(() => parseNote(null), /Write a note first/);
  assert.equal(parseNote('x'.repeat(NOTE_MAX_LENGTH)).length, NOTE_MAX_LENGTH);
  assert.throws(() => parseNote('x'.repeat(NOTE_MAX_LENGTH + 1)), /at most/);
});

test('timestamps are UTC in DuckDB TIMESTAMP form', () => {
  assert.equal(utcTimestamp(new Date('2026-11-30T17:59:01.123Z')), '2026-11-30 17:59:01.123');
});
