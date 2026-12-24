import '../../../tests/isolate-git-env.mjs';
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
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /^✗ INVALID_REQUEST: --issue (는 이슈 번호여야 한다: .+|에 이슈 번호가 필요하다)\n\n사용법:/, args.join(' '));
    }
    assert.ok(existsSync(victim));
    assert.equal(existsSync(path.join(tmp, 'w', 'outside')), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('context 는 위치 인자를 이슈 번호로 착각하지 않고 gh 를 부르기 전에 사용법 오류로 끝낸다', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'issue-end-args-'));
  try {
    const repo = path.join(tmp, 'repo');
    const bin = path.join(tmp, 'bin');
    const log = path.join(tmp, 'gh.log');
    mkdirSync(repo);
    mkdirSync(bin);
    git(repo, 'init', '-q', '-b', 'fix/7-x');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\necho '[]'\n`, { mode: 0o755 });
    const env = { ...process.env, HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const context = (...args) => spawnSync('node', [SCRIPT, 'context', ...args], { cwd: repo, env, encoding: 'utf8' });

    for (const value of ['abc', '7', '../7']) {
      const r = context(value);
      assert.deepEqual([r.status, r.stdout], [2, ''], value);
      assert.match(r.stderr, new RegExp(`^✗ context .*--issue <번호>.*받은 값: ${value.replace('.', '\\.')}\\n\\n사용법:`), value);
    }
    assert.equal(existsSync(log), false, '위치 인자를 거부할 때는 gh 를 부르지 않는다');

    const ok = context();
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).issue, '7');
    assert.ok(existsSync(log), '인자가 없으면 브랜치에서 추론한 번호로 진행한다');
    assert.equal(JSON.parse(ok.stdout).flow, null, '#618 정한 범위가 없으면 null');
    const flows = path.join(repo, '.git', 'samsara', 'flows');
    mkdirSync(flows, { recursive: true });
    writeFileSync(path.join(flows, '7.json'), JSON.stringify({ schemaVersion: 1, issue: 7, until: 'merge', source: 'option', recordedAt: 't' }));
    assert.deepEqual(JSON.parse(context().stdout).flow, { until: 'merge', source: 'option', recordedAt: 't' });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
