import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativeGitProvider } from '../../../../tools/shared/worktree-provider.mjs';
const dir = mkdtempSync(path.join(os.tmpdir(), 'issue454-before-'));
const repo = path.join(dir, 'repo');
const git = (cwd, ...args) => { const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw Error(`${args}: ${r.stderr}`); return r.stdout.trim(); };
try {
  git(dir, 'init', '--bare', '-b', 'main', 'origin.git');
  git(dir, 'clone', 'origin.git', 'repo');
  writeFileSync(path.join(repo, 'file'), 'test\n');
  git(repo, 'add', 'file'); git(repo, 'commit', '-m', 'init'); git(repo, 'push', '-u', 'origin', 'main');
  const hook = path.join(repo, '.git/hooks/post-checkout');
  writeFileSync(hook, '#!/bin/sh\ngit rev-parse --abbrev-ref @{upstream} > "$GIT_WORK_TREE_HOOK_OUTPUT"\n'); chmodSync(hook, 0o755);
  process.env.GIT_WORK_TREE_HOOK_OUTPUT = path.join(dir, 'hook-output');
  const plan = nativeGitProvider.planCreate({ repositoryRoot: repo, remote: 'origin', branch: 'fix/454-test', baseRef: 'main', worktreePath: path.join(dir, 'wt') });
  const result = nativeGitProvider.create(plan);
  const upstream = spawnSync('git', ['rev-parse', '--abbrev-ref', 'fix/454-test@{upstream}'], { cwd: repo, encoding: 'utf8' });
  console.log(JSON.stringify({ result, hookOutput: readFileSync(process.env.GIT_WORK_TREE_HOOK_OUTPUT, 'utf8'), upstreamExit: upstream.status, upstreamStderr: upstream.stderr.trim() }, null, 2));
} finally { rmSync(dir, { recursive: true, force: true }); }
