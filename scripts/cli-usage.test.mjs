import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 이슈 #356. docs/architecture/0.4.0/19-error-code-map.md 의 "CLI 출력 규칙"을 진입점마다 실행해 확인한다.
 * gh·herdr 는 호출 기록만 남기고 실패하는 가짜로 바꿔 외부 호출이 없게 한다.
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 인자 없음이 정상 실행(scan·dry-run)인 CLI 는 none 을 false 로 둔다. */
const NODE_CLIS = [
  ['skills/issue-create/scripts/issue-create.mjs', true],
  ['skills/issue-start/scripts/issue-start.mjs', true],
  ['skills/issue-end/scripts/issue-end.mjs', true],
  ['skills/issue-merge/scripts/issue-merge.mjs', true],
  ['skills/issue-review/scripts/issue-review.mjs', true],
  ['skills/issue-version/scripts/issue-version.mjs', true],
  ['skills/gh-setup/scripts/gh-env.mjs', true],
  ['skills/github-issue-pr-convention/scripts/convention.mjs', false],
  ['skills/issue-create/scripts/attribution-cleanup.mjs', false],
  ['tools/shared/capture.mjs', false],
];
const HERDR_SCRIPTS = ['end-tab', 'handle', 'merge-launch', 'start-finish', 'start-tab', 'watch', 'watch-tab'];

function sandbox(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls.log');
  writeFileSync(log, '');
  for (const name of ['gh', 'herdr']) {
    const bin = path.join(dir, name);
    writeFileSync(bin, `#!/bin/sh\necho "${name} $*" >>"${log}"\nexit 1\n`);
    chmodSync(bin, 0o755);
  }
  const env = { ...process.env, HOME: dir, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8', input: '' });
  return { run, calls: () => readFileSync(log, 'utf8') };
}

test('Node CLI 는 --help·-h 를 stdout·exit 0 으로, 인자 없음·모르는 명령을 원인 한 줄·사용법·exit 2 로 낸다', (t) => {
  const { run } = sandbox(t);
  for (const [script, needsCommand] of NODE_CLIS) {
    for (const flag of ['--help', '-h']) {
      const r = run('node', [script, flag]);
      assert.equal(r.status, 0, `${script} ${flag}: ${r.stderr}`);
      assert.match(r.stdout, /^사용법:/m, `${script} ${flag}`);
      assert.equal(r.stderr, '', `${script} ${flag}`);
    }
    const bogus = run('node', [script, 'bogus-cmd']);
    assert.equal(bogus.status, 2, `${script} bogus-cmd: ${bogus.stderr}`);
    assert.match(bogus.stderr, /^✗ .*bogus-cmd/, script);
    assert.match(bogus.stderr, /^사용법:/m, script);
    if (!needsCommand) continue;
    const none = run('node', [script]);
    assert.equal(none.status, 2, `${script}: ${none.stderr}`);
    assert.equal(none.stdout, '', script);
    assert.match(none.stderr, /^✗ 명령이 필요하다\n\n사용법:/, script);
  }
});

test('usage 에 overview·phase 가 있고 overview 의 숫자 아닌 인자는 번호 오류다', (t) => {
  const { run } = sandbox(t);
  assert.match(run('node', ['skills/issue-start/scripts/issue-start.mjs', '--help']).stdout, /issue-start\.mjs overview <issue-number>/);
  for (const skill of ['issue-start', 'issue-end', 'issue-merge']) {
    const script = `skills/${skill}/scripts/${skill}.mjs`;
    assert.match(run('node', [script, '--help']).stdout, /phase --request/, skill);
    const phase = run('node', [script, 'phase']);
    assert.equal(phase.status, 2, skill);
    assert.match(phase.stderr, /^✗ PHASE_(USAGE|REQUEST_INVALID): .*--request <JSON 파일의 절대 경로>/, skill);
  }
  const r = run('node', ['skills/issue-start/scripts/issue-start.mjs', 'overview', 'abc']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /이슈 번호가 아니다: abc/);
});

test('상태 인자가 없거나 틀리면 undefined 대신 가능한 값을 알린다', (t) => {
  const { run } = sandbox(t);
  for (const skill of ['issue-create', 'issue-start', 'issue-end', 'issue-merge']) {
    const missing = run('node', [`skills/${skill}/scripts/${skill}.mjs`, 'status', '7']);
    assert.equal(missing.status, 2, skill);
    assert.match(missing.stderr, /상태가 필요하다 \(가능: open\|plan\|in-process\|review\|close\)/, skill);
    assert.doesNotMatch(missing.stderr + missing.stdout, /undefined/, skill);
  }
  const wrong = run('node', ['skills/issue-merge/scripts/issue-merge.mjs', 'status', '7', 'bogus']);
  assert.match(wrong.stderr, /모르는 상태: bogus \(가능: /);
});

test('스킬 스크립트는 ERROR: 접두어로 출력하지 않는다', () => {
  const r = spawnSync('git', ['grep', '-nE', String.raw`(console\.(error|warn|log)|stderr\.write)\(.?ERROR:`, '--', 'skills/*.mjs', 'tools/*.mjs', ':!*.test.mjs'],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(r.stdout, '');
});

test('herdr-orch 스크립트는 인자 없음·--help 에 한국어 사용법과 exit 2 를 내고 herdr 를 부르지 않는다', (t) => {
  const { run, calls } = sandbox(t);
  for (const name of HERDR_SCRIPTS) {
    for (const args of [[], ['--help']]) {
      const r = run('bash', [`skills/herdr-orch/scripts/${name}.sh`, ...args]);
      assert.equal(r.status, 2, `${name} ${args}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^사용법: .*${name}\\.sh`), name);
    }
  }
  assert.equal(calls(), '');
});

test('gh-env 는 허용값 밖 --os 와 빈 배열 값을 거부하고 비배열 키는 바꿀 곳을 알린다', (t) => {
  const { run } = sandbox(t);
  const impls = [['node', 'skills/gh-setup/scripts/gh-env.mjs']];
  if (spawnSync('python3', ['--version']).status === 0) impls.push(['python3', 'skills/gh-setup/scripts/gh_env.py']);
  for (const [cmd, script] of impls) {
    for (const value of ['darwin', 'plan9']) {
      const r = run(cmd, [script, 'plan', '--os', value]);
      assert.equal(r.status, 2, `${script} ${value}`);
      assert.match(r.stderr, new RegExp(`--os 는 macos\\|linux\\|wsl\\|windows 중 하나다: ${value}`));
      assert.equal(r.stdout, '');
    }
    const missing = run(cmd, [script, 'plan', '--os']);
    assert.equal(missing.status, 2, script);
    assert.match(missing.stderr, /--os 에 값이 필요하다/);
    const empty = run(cmd, [script, 'config', 'set', 'terminals', ' , ']);
    assert.equal(empty.status, 2, script);
    assert.match(empty.stderr, /terminals 에 값이 하나 이상 필요하다/);
    const other = run(cmd, [script, 'config', 'set', 'merge.noCi', 'maybe']);
    assert.equal(other.status, 2, script);
    assert.match(other.stderr, /issue-merge ci --set/);
  }
});

test('issue-review record 는 없는 커밋·없는 입력·깨진 JSON 을 원인대로 알린다', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-usage-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  writeFileSync(path.join(dir, '.git', 'info', 'exclude'), '.issue/\nbad.json\n');
  writeFileSync(path.join(dir, 'bad.json'), 'not json');
  git('add', 'a.txt');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const record = (target, input) => spawnSync('node', [path.join(repo, 'skills/issue-review/scripts/issue-review.mjs'),
    'record', '--issue', '7', '--target', target, '--input', input], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir } });

  const sha = record('deadbeef', path.join(dir, 'bad.json'));
  assert.equal(sha.status, 2);
  assert.match(sha.stderr, /--target 의 커밋을 이 저장소에서 찾지 못했다: deadbeef/);
  const missing = record(head, path.join(dir, 'nope.json'));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--input 파일이 없다: .*nope\.json/);
  const bad = record(head, path.join(dir, 'bad.json'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--input 파일이 JSON 이 아니다/);
  assert.doesNotMatch(missing.stderr + bad.stderr, /ENOENT|Unexpected token/);
});
