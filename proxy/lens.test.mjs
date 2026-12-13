import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFields, writeFields, rewriteRequest, incomingContext } from './lens.mjs';

function kv(key, value) {
  return writeFields([
    { num: 1, wire: 2, data: Buffer.from(key, 'utf8') },
    {
      num: 2,
      wire: 2,
      data: writeFields([{ num: 1, wire: 2, data: Buffer.from(value, 'utf8') }]),
    },
  ]);
}

function requestWith(attrs, extraResourceFields = [], extraRequestFields = []) {
  const resource = writeFields([
    ...attrs.map((a) => ({ num: 1, wire: 2, data: a })),
    ...extraResourceFields,
  ]);
  const element = writeFields([{ num: 1, wire: 2, data: resource }]);
  return writeFields([{ num: 1, wire: 2, data: element }, ...extraRequestFields]);
}

const BASE_ATTRS = [
  kv('sdd.repo', 'test-repo'),
  kv('sdd.milestone', 'standalone'),
  kv('sdd.feature', '001-old'),
  kv('sdd.phase', 'spec'),
  kv('sdd.task', 'T01'),
  kv('service.name', 'qwen-code'),
];

const FRESH = {
  'sdd.feature': '002-new',
  'sdd.phase': 'execution',
  'sdd.task': 'T02',
  'sdd.milestone': 'v1-mvp',
};

function attrOf(buf, key) {
  const element = readFields(buf).find((f) => f.num === 1 && f.wire === 2);
  const resource = readFields(element.data).find((f) => f.num === 1 && f.wire === 2);
  for (const kvField of readFields(resource.data)) {
    if (kvField.num !== 1 || kvField.wire !== 2) continue;
    const kvFields = readFields(kvField.data);
    const k = Buffer.from(kvFields.find((x) => x.num === 1).data).toString('utf8');
    if (k !== key) continue;
    const anyValue = readFields(kvFields.find((x) => x.num === 2 && x.wire === 2).data);
    return Buffer.from(anyValue.find((x) => x.num === 1 && x.wire === 2).data).toString('utf8');
  }
  return null;
}

test('rewrite replaces the four dynamic sdd attributes and keeps the rest', () => {
  const buf = requestWith(BASE_ATTRS);
  const out = rewriteRequest(buf, FRESH);
  assert.notEqual(out, buf);
  assert.equal(attrOf(out, 'sdd.feature'), '002-new');
  assert.equal(attrOf(out, 'sdd.phase'), 'execution');
  assert.equal(attrOf(out, 'sdd.task'), 'T02');
  assert.equal(attrOf(out, 'sdd.milestone'), 'v1-mvp');
  assert.equal(attrOf(out, 'sdd.repo'), 'test-repo');
  assert.equal(attrOf(out, 'service.name'), 'qwen-code');
});

test('rewrite with identical values returns the original buffer', () => {
  const buf = requestWith(BASE_ATTRS);
  const same = {
    'sdd.feature': '001-old',
    'sdd.phase': 'spec',
    'sdd.task': 'T01',
    'sdd.milestone': 'standalone',
  };
  assert.equal(rewriteRequest(buf, same), buf);
});

test('unknown fields survive byte-identical at every level', () => {
  const opaque = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x7f]);
  const buf = requestWith(
    BASE_ATTRS,
    [{ num: 99, wire: 2, data: opaque }],
    [{ num: 42, wire: 2, data: opaque }]
  );
  const out = rewriteRequest(buf, FRESH);
  const top = readFields(out).find((f) => f.num === 42);
  assert.deepEqual(top.data, opaque);
  const element = readFields(out).find((f) => f.num === 1 && f.wire === 2);
  const resource = readFields(element.data).find((f) => f.num === 1 && f.wire === 2);
  const resUnknown = readFields(resource.data).find((f) => f.num === 99);
  assert.deepEqual(resUnknown.data, opaque);
});

test('multi-byte lengths and varints round-trip', () => {
  const longValue = 'x'.repeat(300);
  const buf = requestWith([kv('sdd.phase', longValue), kv('sdd.repo', 'test-repo')]);
  const out = rewriteRequest(buf, { 'sdd.phase': 'execution' });
  assert.equal(attrOf(out, 'sdd.phase'), 'execution');
  assert.equal(attrOf(out, 'sdd.repo'), 'test-repo');
});

test('incomingContext extracts repo and phase', () => {
  const buf = requestWith(BASE_ATTRS);
  assert.deepEqual(incomingContext(buf), { 'sdd.repo': 'test-repo', 'sdd.phase': 'spec' });
});

test('incomingContext on malformed bytes returns empty object', () => {
  assert.deepEqual(incomingContext(Buffer.from([0xff, 0xff, 0xff])), {});
});

test('non-string AnyValue is left untouched', () => {
  const intAttr = writeFields([
    { num: 1, wire: 2, data: Buffer.from('sdd.phase') },
    { num: 2, wire: 2, data: writeFields([{ num: 2, wire: 0, data: Buffer.from([0x2a]) }]) },
  ]);
  const buf = requestWith([intAttr, kv('sdd.repo', 'test-repo')]);
  const out = rewriteRequest(buf, { 'sdd.phase': 'execution' });
  assert.equal(out, buf);
});