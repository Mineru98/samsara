#!/usr/bin/env node
// R-30 재현: 다른 프로세스가 워크트리를 만들고 지우는 동안 연결된 워크트리에서 `git worktree list --porcelain` 을 읽는다.
// mode=raw 는 git 을 그대로, mode=retry 는 tools/shared/issue-lock.mjs 의 readWorktreeList 로 읽는다.
// 사용: node worktree-list-race.mjs <raw|retry> [seconds=20] [writers=6] [readers=6]
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [mode = 'raw', seconds = '20', writers = '6', readers = '6'] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
// R30_LOCK_MODULE 로 다른 커밋의 issue-lock.mjs 를 시험한다(수정 전 비교용).
const lockModule = pathToFileURL(process.env.R30_LOCK_MODULE ?? path.join(repoRoot, 'tools/shared/issue-lock.mjs')).href;

if (mode === 'reader') {
  const [cwd, until, how] = process.argv.slice(3);
  const { readWorktreeList } = await import(lockModule);
  const tally = { reads: 0, failures: {} };
  while (Date.now() < Number(until)) {
    tally.reads += 1;
    const r = how === 'retry'
      ? readWorktreeList(cwd)
      : (() => {
        const x = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
        return { code: x.status ?? 1, out: (x.stdout || '').trim(), err: (x.stderr || '').trim() };
      })();
    const main = r.code === 0 && r.out.split('\n\n')[0].split('\n').find((l) => l.startsWith('worktree '));
    if (!main) {
      const why = `exit ${r.code}: ${r.err.split('\n')[0] || '(empty stdout)'}`.replace(/\/worktrees\/[^/' ]+/, '/worktrees/<x>').replace(/\/\S+?\/repo\//, '<repo>/');
      tally.failures[why] = (tally.failures[why] ?? 0) + 1;
    }
  }
  process.stdout.write(JSON.stringify(tally));
  process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), 'r30-race-'));
const repo = path.join(dir, 'repo');
const g = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8' });
spawnSync('git', ['init', '-q', '-b', 'main', repo]);
g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']);
const reader = path.join(dir, 'reader-wt');
g(['worktree', 'add', '-q', '-b', 'reader', reader]);

const until = Date.now() + Number(seconds) * 1000;
const writer = (i) => spawn('sh', ['-c', `n=0; while [ $(date +%s%3N) -lt ${until} ]; do n=$((n+1)); git worktree add -q -b w${i}-$n ../w${i}-$n >/dev/null 2>&1; git worktree remove --force ../w${i}-$n >/dev/null 2>&1; git branch -q -D w${i}-$n >/dev/null 2>&1; done; echo $n`], { cwd: repo });
const collect = (child) => new Promise((resolve) => { let out = ''; child.stdout.on('data', (d) => { out += d; }); child.on('close', () => resolve(out.trim())); });

const ws = Array.from({ length: Number(writers) }, (_, i) => collect(writer(i)));
const rs = Array.from({ length: Number(readers) }, () => collect(spawn(process.execPath, [fileURLToPath(import.meta.url), 'reader', reader, String(until), mode])));
const cycles = (await Promise.all(ws)).reduce((a, b) => a + Number(b || 0), 0);
const tallies = (await Promise.all(rs)).map((s) => JSON.parse(s));
const failures = {};
for (const t of tallies) for (const [k, v] of Object.entries(t.failures)) failures[k] = (failures[k] ?? 0) + v;
const reads = tallies.reduce((a, t) => a + t.reads, 0);
const failed = Object.values(failures).reduce((a, b) => a + b, 0);
console.log(JSON.stringify({ mode, lockModule, git: g(['--version']).stdout.trim(), seconds: Number(seconds), writers: Number(writers), readers: Number(readers), addRemoveCycles: cycles, reads, failed, failures }, null, 2));
rmSync(dir, { recursive: true, force: true });
