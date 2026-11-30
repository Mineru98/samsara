#!/usr/bin/env node
/**
 * git.provider 값마다 `issue-start.mjs worktree` 가 실제로 무엇을 하는지 격리 저장소에서 확인한다.
 *   node provider-mode-check.mjs <issue-start.mjs> [wt 가 있는 폴더]
 * 두 번째 인자가 없으면 PATH 에서 wt 를 뺀다. HOME 은 임시 폴더라 사용자 설정을 건드리지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [script, wtDir] = process.argv.slice(2).map((p) => path.resolve(p));
const basePath = (process.env.PATH ?? '').split(path.delimiter)
  .filter((dir) => spawnSync('test', ['-x', path.join(dir, 'wt')]).status !== 0);
const PATH = [wtDir, ...basePath].filter(Boolean).join(path.delimiter);

function scenario(provider) {
  const dir = mkdtempSync(path.join(tmpdir(), 'provider-mode-'));
  try {
    const home = path.join(dir, 'home');
    mkdirSync(path.join(home, '.issue'), { recursive: true });
    const settings = { worktree: { layout: 'sibling' }, ...(provider ? { git: { provider } } : {}) };
    writeFileSync(path.join(home, '.issue', 'settings.json'), JSON.stringify(settings));
    const env = {
      PATH, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    };
    const repo = path.join(dir, 'repo');
    const git = (...args) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(dir, 'origin.git')], { env });
    spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
    writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
    git('add', '-A'); git('commit', '-qm', 'init');
    git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    git('push', '-q', 'origin', 'main'); git('fetch', '-q', 'origin'); git('remote', 'set-head', 'origin', 'main');
    mkdirSync(path.join(repo, '.issue/7'), { recursive: true });
    writeFileSync(path.join(repo, '.issue/7/issue.json'), JSON.stringify({ number: 7, labels: [{ name: 'bug' }], body: '' }));

    const r = spawnSync(process.execPath, [script, 'worktree', '7', '--slug', 'demo', '--no-status'], { cwd: repo, env, encoding: 'utf8' });
    const strip = (s) => s.replaceAll(dir, '<tmp>').trim();
    console.log(`## git.provider=${provider ?? '(미설정)'}  wt=${wtDir ? 'PATH 에 있음' : '없음'}`);
    console.log(`exit=${r.status}`);
    console.log(`stdout:\n${strip(r.stdout)}`);
    console.log(`stderr:\n${strip(r.stderr) || '(없음)'}`);
    const list = git('worktree', 'list', '--porcelain').stdout.split('\n').filter((l) => l.startsWith('branch ')).map((l) => l.slice(7));
    console.log(`git worktree 브랜치: ${list.join(', ')}`);
    const upstream = git('config', '--get', 'branch.fix/7-demo.merge').stdout.trim();
    console.log(`fix/7-demo upstream: ${upstream || '(없음)'}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const provider of [null, 'native', 'worktrunk', 'auto']) scenario(provider);
