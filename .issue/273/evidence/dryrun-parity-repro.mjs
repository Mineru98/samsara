#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(process.argv[2] ?? 'skills/issue-start/scripts/issue-start.mjs');

function scenario(name, layout, prepare) {
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-295-repro-'));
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
      for (const n of readdirSync(d)) {
        const p = path.join(d, n);
        if (p === skip) continue;
        if (statSync(p).isDirectory()) { out[`${path.relative(root, p)}/`] = null; walk(p); }
        else out[path.relative(root, p)] = readFileSync(p, 'utf8');
      }
    };
    if (existsSync(root)) walk(root);
    return out;
  };
  const snapshot = () => JSON.stringify({
    dir: readdirSync(dir).sort(),
    repo: tree(repo, path.join(repo, '.git')),
    refs: sh(repo, 'git', ['for-each-ref']).out,
    home: tree(home),
  });
  try {
    mkdirSync(path.join(home, '.issue'), { recursive: true });
    writeFileSync(path.join(home, '.issue/settings.json'), JSON.stringify({ worktree: { layout } }));
    sh(dir, 'git', ['init', '--bare', '-b', 'main', path.join(dir, 'origin.git')]);
    sh(dir, 'git', ['init', '-b', 'main', repo]);
    writeFileSync(path.join(repo, 'README.md'), 'x\n');
    prepare({ dir, repo });
    sh(repo, 'git', ['add', '-A']);
    sh(repo, 'git', ['commit', '-m', 'init']);
    sh(repo, 'git', ['remote', 'add', 'origin', path.join(dir, 'origin.git')]);
    sh(repo, 'git', ['push', 'origin', 'main']);
    sh(repo, 'git', ['fetch', 'origin']);
    sh(repo, 'git', ['remote', 'set-head', 'origin', 'main']);
    const run = (...extra) => sh(repo, process.execPath, [script, 'worktree', '902', '--slug', 'x', '--no-status', ...extra]);
    const before = snapshot();
    const dry = run('--dry-run');
    const unchanged = snapshot() === before;
    const real = run();
    const first = (r) => (r.err.split('\n').find((l) => /ERROR|✗|Error/.test(l)) ?? '').trim();
    console.log(`\n## ${name}`);
    console.log(`  dry-run   exit=${dry.code} ${first(dry)}`);
    console.log(`  실제 실행 exit=${real.code} ${first(real)}`);
    console.log(`  dry-run 전후 파일·ref·홈 설정 동일: ${unchanged}`);
    console.log(`  판정 일치: ${(dry.code === 0) === (real.code === 0)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

scenario('A. children, 블록 없음, .issue/worktrees/.gitignore 가 디렉터리', 'children', ({ repo }) => {
  mkdirSync(path.join(repo, '.issue/worktrees/.gitignore'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/worktrees/.gitignore/keep'), 'x\n');
});
scenario('B. sibling, 워크트리 경로가 이미 있음', 'sibling', ({ dir }) => {
  mkdirSync(path.join(dir, 'repo-issue-902'));
});
scenario('C. sibling, 워크트리 경로에 깨진 심볼릭 링크가 있음', 'sibling', ({ dir }) => {
  symlinkSync(path.join(dir, 'missing'), path.join(dir, 'repo-issue-902'));
});
