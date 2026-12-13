import fs from 'node:fs';
import path from 'node:path';

const PHASE_MAP = {
  specify: 'spec',
  design: 'design',
  plan: 'plan',
  implementation: 'execution',
  retro: 'retro',
  idle: 'ad-hoc',
};

// Mirrors .harness/cli.mjs deriveTelemetry: the harness state on disk is the
// source of truth at export time, not the CLI process's launch environment.
export function deriveContext(repoRoot) {
  try {
    const active = JSON.parse(
      fs.readFileSync(path.join(repoRoot, '.harness', 'state', 'active.json'), 'utf8')
    );
    const feature = active.activeFeatureDir ? path.basename(active.activeFeatureDir) : 'none';
    let task = 'none';
    if (active.activeFeatureDir) {
      const tasksPath = path.join(repoRoot, active.activeFeatureDir, 'tasks.md');
      if (fs.existsSync(tasksPath)) {
        const match = fs.readFileSync(tasksPath, 'utf8').match(/^- \[ \] \*\*(T\d+):/m);
        if (match) task = match[1];
      }
    }
    return {
      'sdd.feature': feature,
      'sdd.phase': PHASE_MAP[active.phase] || 'ad-hoc',
      'sdd.task': task,
      'sdd.milestone': active.milestone || 'standalone',
    };
  } catch {
    return null;
  }
}

export function resolveRepoRoot(reposRoot, repoName) {
  if (!repoName || repoName === 'none') return null;
  if (/[/\\]/.test(repoName) || repoName.includes('..')) return null;
  const repoRoot = path.join(reposRoot, repoName);
  if (!fs.existsSync(path.join(repoRoot, '.harness', 'state'))) return null;
  return repoRoot;
}