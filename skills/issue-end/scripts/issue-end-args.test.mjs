import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-end.mjs');

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

test('--issue 가 이슈 번호가 아니면 저장소 밖에 만들거나 지우지 않고 거부한다', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-end-args-'));
  try {
    const repo = path.join(tmp, 'w', 'repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const victim = path.join(tmp, 'w', 'victim', 'pure-tree', 'f.txt');
    mkdirSync(path.dirname(victim), { recursive: true });
    writeFileSync(victim, 'keep\n');
    const env = { ...process.env, HOME: tmp, PATH: `${path.join(tmp, 'nobin')}${path.delimiter}${process.env.PATH}` };

    for (const args of [
      ['pure-tree', '--remove', '--issue', '../../victim'],
      ['pure-tree', '--issue', '../../outside'],
      ['init', '--issue', '../../outside'],
      ['commit', '--issue', '../../outside'],
      ['mirror', '--issue', '../../outside'],
      ['urls', '--issue', '../../outside'],
      ['context', '--issue', 'abc'],
      ['init', '--issue'],
    ]) {
      const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /INVALID_REQUEST/, args.join(' '));
    }
    assert.ok(existsSync(victim));
    assert.equal(existsSync(path.join(tmp, 'w', 'outside')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
