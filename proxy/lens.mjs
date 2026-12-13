// Minimal protobuf wire-format lens: enough to rewrite OTLP resource attributes
// without schema files. Unknown fields are copied through byte-identical.

export function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  let byte;
  do {
    byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  return [result, pos];
}

export function writeVarint(value) {
  let v = BigInt(value);
  const out = [];
  while (v > 0x7fn) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

export function readFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag[1];
    const num = Number(tag[0] >> 3n);
    const wire = Number(tag[0] & 7n);
    if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len[1];
      const end = pos + Number(len[0]);
      fields.push({ num, wire, data: buf.subarray(pos, end) });
      pos = end;
    } else if (wire === 0) {
      const start = pos;
      pos = readVarint(buf, pos)[1];
      fields.push({ num, wire, data: buf.subarray(start, pos) });
    } else if (wire === 5) {
      fields.push({ num, wire, data: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else if (wire === 1) {
      fields.push({ num, wire, data: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire} (field ${num})`);
    }
  }
  return fields;
}

export function writeFields(fields) {
  const parts = [];
  for (const f of fields) {
    parts.push(writeVarint((f.num << 3) | f.wire));
    if (f.wire === 2) parts.push(writeVarint(f.data.length));
    parts.push(f.data);
  }
  return Buffer.concat(parts);
}

const SDD_KEYS = new Set(['sdd.feature', 'sdd.phase', 'sdd.task', 'sdd.milestone']);

function stringOf(field) {
  return field ? Buffer.from(field.data).toString('utf8') : null;
}

// Resource.attributes (field 1, repeated KeyValue). KeyValue: key=1 (string),
// value=2 (AnyValue); AnyValue.string_value=1.
function rewriteResource(buf, fresh) {
  let changed = false;
  const out = readFields(buf).map((kvField) => {
    if (kvField.num !== 1 || kvField.wire !== 2) return kvField;
    const kv = readFields(kvField.data);
    const key = stringOf(kv.find((x) => x.num === 1 && x.wire === 2));
    if (!key || !SDD_KEYS.has(key) || fresh[key] === undefined) return kvField;
    const valueField = kv.find((x) => x.num === 2 && x.wire === 2);
    if (!valueField) return kvField;
    const anyValue = readFields(valueField.data);
    const svIndex = anyValue.findIndex((x) => x.num === 1 && x.wire === 2);
    if (svIndex < 0) return kvField;
    if (stringOf(anyValue[svIndex]) === fresh[key]) return kvField;
    const newAny = anyValue.slice();
    newAny[svIndex] = { num: 1, wire: 2, data: Buffer.from(fresh[key], 'utf8') };
    const newKv = kv.map((x) =>
      x === valueField ? { ...x, data: writeFields(newAny) } : x
    );
    changed = true;
    return { ...kvField, data: writeFields(newKv) };
  });
  return changed ? writeFields(out) : buf;
}

// ResourceMetrics/ResourceLogs/ResourceSpans: resource=1.
function rewriteElement(buf, fresh) {
  let changed = false;
  const out = readFields(buf).map((f) => {
    if (f.num !== 1 || f.wire !== 2) return f;
    const rewritten = rewriteResource(f.data, fresh);
    if (rewritten !== f.data) changed = true;
    return { ...f, data: rewritten };
  });
  return changed ? writeFields(out) : buf;
}

// Export*ServiceRequest: repeated resource element = 1. Same shape for all signals.
export function rewriteRequest(buf, fresh) {
  let changed = false;
  const out = readFields(buf).map((f) => {
    if (f.num !== 1 || f.wire !== 2) return f;
    const rewritten = rewriteElement(f.data, fresh);
    if (rewritten !== f.data) changed = true;
    return { ...f, data: rewritten };
  });
  return changed ? writeFields(out) : buf;
}

// Reads sdd.repo / sdd.phase from the first resource of a request (launch-time values).
export function incomingContext(buf) {
  const ctx = {};
  try {
    const element = readFields(buf).find((f) => f.num === 1 && f.wire === 2);
    if (!element) return ctx;
    const resource = readFields(element.data).find((f) => f.num === 1 && f.wire === 2);
    if (!resource) return ctx;
    for (const kvField of readFields(resource.data)) {
      if (kvField.num !== 1 || kvField.wire !== 2) continue;
      const kv = readFields(kvField.data);
      const key = stringOf(kv.find((x) => x.num === 1 && x.wire === 2));
      if (key !== 'sdd.repo' && key !== 'sdd.phase') continue;
      const valueField = kv.find((x) => x.num === 2 && x.wire === 2);
      if (!valueField) continue;
      const sv = readFields(valueField.data).find((x) => x.num === 1 && x.wire === 2);
      if (sv) ctx[key] = stringOf(sv);
    }
  } catch {
    // malformed payload: treat as opaque, pass through
  }
  return ctx;
}