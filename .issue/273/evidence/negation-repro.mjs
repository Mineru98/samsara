#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2] ?? 'skills/issue-start/scripts/issue-start.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'issue-273-repro-'));
const home = path.join(dir, 'home');
const repo = path.join(dir, 'repo');
const env = {
  ...process.env, HOME: home,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const sh = (cwd, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const tree = (root, skip) => {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (p === skip) continue;
      if (statSync(p).isDirectory()) { out[`${path.relative(root, p)}/`] = null; walk(p); }
      else out[path.relative(root, p)] = readFileSync(p, 'utf8');
    }
  };
  if (existsSync(root)) walk(root);
  return out;
};
const snapshot = () => JSON.stringify({
  repo: tree(repo, path.join(repo, '.git')),
  refs: sh(repo, 'git', ['for-each-ref']).out,
  worktrees: sh(repo, 'git', ['worktree', 'list', '--porcelain']).out,
  home: tree(home),
});

try {
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  writeFileSync(path.join(home, '.issue/settings.json'), '{"worktree":{"layout":"children"}}\n');
  sh(dir, 'git', ['init', '--bare', '-b', 'main', path.join(dir, 'origin.git')]);
  sh(dir, 'git', ['init', '-b', 'main', repo]);
  writeFileSync(path.join(repo, 'README.md'), 'x\n');
  mkdirSync(path.join(repo, '.issue/worktrees'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/worktrees/.gitignore'), '!*\n');
  sh(repo, 'git', ['add', '-A']);
  sh(repo, 'git', ['commit', '-m', 'init']);
  sh(repo, 'git', ['remote', 'add', 'origin', path.join(dir, 'origin.git')]);
  sh(repo, 'git', ['push', 'origin', 'main']);
  sh(repo, 'git', ['fetch', 'origin']);
  sh(repo, 'git', ['remote', 'set-head', 'origin', 'main']);

  console.log('조건: children 배치, 루트 .gitignore 에 .issue 블록 없음, .issue/worktrees/.gitignore = "!*"');
  const run = (...extra) => sh(repo, process.execPath, [script, 'worktree', '902', '--slug', 'x', '--no-status', ...extra]);

  const before = snapshot();
  const dry = run('--dry-run');
  const unchanged = snapshot() === before;
  console.log(`\n[dry-run]  exit=${dry.code}`);
  console.log((dry.err + dry.out).trim().split('\n').map((l) => `  ${l}`).join('\n'));
  console.log(`  전후 파일·ref·홈 설정 동일: ${unchanged}`);

  const real = run();
  console.log(`\n[실제 실행] exit=${real.code}`);
  console.log((real.err + real.out).trim().split('\n').map((l) => `  ${l}`).join('\n'));

  const same = (dry.code === 0) === (real.code === 0);
  console.log(`\n판정 일치(dry-run 성공 여부 == 실제 실행 성공 여부): ${same}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
