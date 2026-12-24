import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { flowReaches, readFlowRecord } from './issue-settings.mjs';

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const wt = path.join(dir, 'wt');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir };
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir, env }).status, 0, args.join(' '));
  git('init', '-q', '-b', 'main', repo);
  git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('-C', repo, 'worktree', 'add', '-q', '-b', 'feat/59-x', wt);
  const settings = (base, until) => {
    mkdirSync(path.join(base, '.issue'), { recursive: true });
    writeFileSync(path.join(base, '.issue', 'settings.json'), JSON.stringify({ flow: { until } }));
  };
  return {
    repo, wt,
    record: path.join(repo, '.git', 'samsara', 'flows', '59.json'),
    repoUntil: (until) => settings(repo, until),
    userUntil: (until) => settings(dir, until),
    flow: (...args) => {
      const r = spawnSync(process.execPath, [SCRIPT, 'flow', '59', ...args], { cwd: wt, env, encoding: 'utf8' });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
  };
}

test('#618 옵션이 저장소 설정보다 우선하고, 근거와 함께 모든 워크트리가 읽는 곳에 기록한다', (t) => {
  const f = fixture(t);
  f.repoUntil('pr');
  assert.equal(f.flow().out, 'FLOW_UNTIL=pr\nFLOW_SOURCE=repo\n');
  assert.equal(readFlowRecord(f.repo, 59).source, 'repo');
  assert.equal(f.flow('--until', 'release').out, 'FLOW_UNTIL=release\nFLOW_SOURCE=option\n');
  const { until, source } = readFlowRecord(f.repo, 59);
  assert.deepEqual({ until, source }, { until: 'release', source: 'option' });
  assert.equal(readFlowRecord(f.repo, 60), null);
});

test('#618 옵션과 저장소 설정이 없으면 지난 기록을 지우고, 사용자 설정은 읽지 않는다', (t) => {
  const f = fixture(t);
  f.userUntil('merge');
  f.flow('--until', 'merge');
  assert.ok(existsSync(f.record));
  assert.equal(f.flow().out, 'FLOW_UNTIL=\nFLOW_SOURCE=none\n');
  assert.equal(existsSync(f.record), false);
});

test('#618 잘못된 값은 기록을 바꾸지 않고 거절한다', (t) => {
  const f = fixture(t);
  f.flow('--until', 'pr');
  const before = readFileSync(f.record, 'utf8');
  for (const args of [['--until', 'deploy'], ['--until', ''], ['--until'], ['--until', 'pr', '--clear']]) {
    assert.notEqual(f.flow(...args).code, 0, args.join(' '));
  }
  for (const [value, reason] of [['release', /저장소 기본값으로 둘 수 없다.*--until release/], ['deploy', /가능: pr, merge/]]) {
    f.repoUntil(value);
    const r = f.flow();
    assert.equal(r.code, 1);
    assert.match(r.err, reason);
  }
  assert.equal(readFileSync(f.record, 'utf8'), before);
});

test('#618 --dry-run 은 값만 검사하고 진행 중인 기록을 바꾸지 않는다', (t) => {
  const f = fixture(t);
  f.flow('--until', 'pr');
  const before = readFileSync(f.record, 'utf8');
  f.repoUntil('merge');
  assert.equal(f.flow('--dry-run').out, 'FLOW_UNTIL=merge\nFLOW_SOURCE=repo\n');
  assert.equal(f.flow('--until', 'deploy', '--dry-run').code, 1);
  assert.equal(readFileSync(f.record, 'utf8'), before);
});

test('#618 --clear 는 저장소 설정이 있어도 기록을 지우고, 손상된 기록은 없는 것으로 본다', (t) => {
  const f = fixture(t);
  f.repoUntil('merge');
  f.flow();
  writeFileSync(f.record, '{"until":"release"}');
  assert.equal(readFlowRecord(f.repo, 59), null);
  assert.equal(f.flow('--clear').code, 0);
  assert.equal(existsSync(f.record), false);
});

test('#618 정한 범위가 단계를 포함하는지', () => {
  assert.deepEqual([null, 'pr', 'merge', 'release', 'x'].map((until) => flowReaches(until, 'merge')), [false, false, true, true, false]);
});
