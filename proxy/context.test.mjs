import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deriveContext, resolveRepoRoot } from './context.mjs';

function fixtureRepo(state, tasks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-proxy-'));
  const repo = path.join(root, 'test-repo');
  fs.mkdirSync(path.join(repo, '.harness', 'state'), { recursive: true });
  if (state) {
    fs.writeFileSync(path.join(repo, '.harness', 'state', 'active.json'), JSON.stringify(state));
  }
  if (tasks) {
    const dir = path.join(repo, state.activeFeatureDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tasks.md'), tasks);
  }
  return { root, repo };
}

test('deriveContext mirrors the harness mapping', () => {
  const { repo } = fixtureRepo(
    { activeFeatureDir: 'specs/009-demo', phase: 'implementation', milestone: 'v1-mvp' },
    '- [x] **T01:** done\n- [ ] **T02:** pending\n'
  );
  assert.deepEqual(deriveContext(repo), {
    'sdd.feature': '009-demo',
    'sdd.phase': 'execution',
    'sdd.task': 'T02',
    'sdd.milestone': 'v1-mvp',
  });
});

test('deriveContext idle defaults', () => {
  const { repo } = fixtureRepo({ activeFeatureDir: null, phase: 'idle' });
  assert.deepEqual(deriveContext(repo), {
    'sdd.feature': 'none',
    'sdd.phase': 'ad-hoc',
    'sdd.task': 'none',
    'sdd.milestone': 'standalone',
  });
});

test('deriveContext returns null without state', () => {
  const { repo } = fixtureRepo(null);
  assert.equal(deriveContext(repo), null);
});

test('resolveRepoRoot rejects none, traversal and missing harness', () => {
  const { root } = fixtureRepo({ activeFeatureDir: null, phase: 'idle' });
  assert.equal(resolveRepoRoot(root, 'none'), null);
  assert.equal(resolveRepoRoot(root, '../escape'), null);
  assert.equal(resolveRepoRoot(root, 'a/b'), null);
  assert.equal(resolveRepoRoot(root, 'missing-repo'), null);
  assert.equal(resolveRepoRoot(root, 'test-repo'), path.join(root, 'test-repo'));
});