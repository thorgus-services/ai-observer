import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import grpc from '@grpc/grpc-js';
import { writeFields } from './lens.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-proxy-e2e-'));
const repo = path.join(root, 'test-repo');
fs.mkdirSync(path.join(repo, '.harness', 'state'), { recursive: true });
fs.mkdirSync(path.join(repo, 'specs', '009-demo'), { recursive: true });
fs.writeFileSync(
  path.join(repo, '.harness', 'state', 'active.json'),
  JSON.stringify({ activeFeatureDir: 'specs/009-demo', phase: 'implementation' })
);
fs.writeFileSync(
  path.join(repo, 'specs', '009-demo', 'tasks.md'),
  '- [x] **T01:** done\n- [ ] **T02:** pending\n- [ ] **T03:** later\n'
);

const proxy = spawn(process.execPath, ['server.mjs'], {
  cwd: path.dirname(new URL(import.meta.url).pathname),
  env: { ...process.env, LISTEN: '127.0.0.1:4319', COLLECTOR_TARGET: '127.0.0.1:4317', REPOS_ROOT: root },
  stdio: ['ignore', 'pipe', 'pipe'],
});
proxy.stdout.on('data', (d) => process.stdout.write(`[proxy] ${d}`));
proxy.stderr.on('data', (d) => process.stderr.write(`[proxy-err] ${d}`));

const kv = (k, v) =>
  writeFields([
    { num: 1, wire: 2, data: Buffer.from(k) },
    { num: 2, wire: 2, data: writeFields([{ num: 1, wire: 2, data: Buffer.from(v) }]) },
  ]);
const fixed64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

function buildRequest(value) {
  const now = Date.now() * 1e6;
  const attrs = [
    kv('service.name', 'proxy-e2e-test'),
    kv('sdd.repo', 'test-repo'),
    kv('sdd.milestone', 'standalone'),
    kv('sdd.feature', '001-old'),
    kv('sdd.phase', 'spec'),
    kv('sdd.task', 'T01'),
    kv('llm.provider', 'test-provider'),
  ];
  const resource = writeFields(attrs.map((a) => ({ num: 1, wire: 2, data: a })));
  const dataPoint = writeFields([
    { num: 2, wire: 1, data: fixed64(now - 1e9) },
    { num: 3, wire: 1, data: fixed64(now) },
    { num: 6, wire: 1, data: fixed64(value) },
    { num: 7, wire: 2, data: kv('model', 'e2e-model') },
    { num: 7, wire: 2, data: kv('type', 'input') },
  ]);
  const sum = writeFields([
    { num: 1, wire: 2, data: dataPoint },
    { num: 2, wire: 0, data: Buffer.from([2]) },
    { num: 3, wire: 0, data: Buffer.from([1]) },
  ]);
  const metric = writeFields([
    { num: 1, wire: 2, data: Buffer.from('qwen-code.token.usage') },
    { num: 7, wire: 2, data: sum },
  ]);
  const scopeMetrics = writeFields([
    { num: 1, wire: 2, data: writeFields([{ num: 1, wire: 2, data: Buffer.from('e2e') }]) },
    { num: 2, wire: 2, data: metric },
  ]);
  const resourceMetrics = writeFields([
    { num: 1, wire: 2, data: resource },
    { num: 2, wire: 2, data: scopeMetrics },
  ]);
  return writeFields([{ num: 1, wire: 2, data: resourceMetrics }]);
}

const def = {
  path: '/opentelemetry.proto.collector.metrics.v1.MetricsService/Export',
  requestStream: false, responseStream: false,
  requestSerialize: (b) => b, requestDeserialize: (b) => b,
  responseSerialize: (b) => b, responseDeserialize: (b) => b,
};
const client = new (grpc.makeGenericClientConstructor({ Export: def }, 'Push'))(
  '127.0.0.1:4319', grpc.credentials.createInsecure()
);
const push = (buf) => new Promise((res, rej) => client.Export(buf, (e, r) => (e ? rej(e) : res(r))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scrape() {
  const out = await fetch('http://localhost:8889/metrics').then((r) => r.text());
  return out.split('\n').filter((l) => l.includes('ai_agent="proxy-e2e-test"') && l.includes('type="input"'));
}

try {
  await sleep(1200);
  await push(buildRequest(123));
  console.log('push 1 sent (launch attrs: phase=spec task=T01 feature=001-old)');
  await sleep(7000);
  const s1 = await scrape();
  console.log('SAMPLE1:', s1[0] || 'MISSING');

  // mid-stream transition: T02 done, T03 now pending — same "process", new disk state
  fs.writeFileSync(
    path.join(repo, 'specs', '009-demo', 'tasks.md'),
    '- [x] **T01:** done\n- [x] **T02:** done\n- [ ] **T03:** later\n'
  );
  await push(buildRequest(246));
  console.log('push 2 sent after disk state change (T02 done)');
  await sleep(7000);
  const s2 = await scrape();
  console.log('SAMPLE2:', s2.join('\n') || 'MISSING');

  const ok1 = s1[0] && s1[0].includes('sdd_phase="execution"') && s1[0].includes('sdd_task="T02"') && s1[0].includes('sdd_feature="009-demo"');
  const ok2 = s2.some((l) => l.includes('sdd_task="T03"') && l.trim().endsWith('246'));
  console.log(ok1 ? 'PASS: launch attrs rewritten from disk' : 'FAIL: rewrite');
  console.log(ok2 ? 'PASS: mid-stream transition picked up (T03)' : 'FAIL: transition');
  process.exitCode = ok1 && ok2 ? 0 : 1;
} finally {
  client.close();
  proxy.kill('SIGTERM');
  fs.rmSync(root, { recursive: true, force: true });
}