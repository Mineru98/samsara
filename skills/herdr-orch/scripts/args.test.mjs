import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const DIR = import.meta.dirname;
const WATCHDOG = '../../issue-watch/scripts/watchdog.sh';

const HERDR_STUB = `#!/usr/bin/env bash
echo "herdr $*" >> "$STUB_FIX/calls.log"
case "$1 $2" in
  "agent get") [ -e "$STUB_FIX/agent.json" ] || { echo '{"error":{"code":"agent_not_found"}}'; exit 1; }; cat "$STUB_FIX/agent.json";;
  "agent read") [ -z "\${READ_FAIL:-}" ] || { echo "$READ_FAIL" >&2; exit 1; };;
  "tab list") echo '{"result":{"tabs":[]}}';;
  "tab create") echo '{"result":{"tab":{"tab_id":"w9:tNEW"},"root_pane":{"pane_id":"w9:pNEW"}}}';;
  *) :;;
esac
`;

function run(t, script, args, { agent, env = {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'herdr-args-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'herdr'), HERDR_STUB, { mode: 0o755 });
  if (agent) writeFileSync(path.join(root, 'agent.json'), JSON.stringify({ result: { agent } }));
  const base = { ...process.env };
  for (const key of ['HERDR_PANE_ID', 'GH_TOKEN', 'GITHUB_TOKEN']) delete base[key];
  const r = spawnSync('bash', [path.join(DIR, script), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...base, HOME: root, PATH: `${bin}:${process.env.PATH}`, STUB_FIX: root, HERDR_WORKSPACE_ID: 'w9', ...env },
  });
  const log = path.join(root, 'calls.log');
  return { ...r, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

const USAGE = {
  'merge-launch.sh': '사용법: [ORCH=codex] merge-launch.sh <rung 1..> <issue numbers...>',
  'start-tab.sh': '사용법: [ORCH=codex] [LAUNCH="<cmd>"] [WORKTREE=<path>] start-tab.sh <agent-name> <tab-label> <prompt>',
  'start-finish.sh': '사용법: start-finish.sh <agent-name> <main-checkout>',
  'end-tab.sh': '사용법: end-tab.sh [--close] <agent-name>',
  'handle.sh': '사용법: handle.sh <agent-name>...',
  'watch.sh': '사용법: watch.sh [--interval 15] <agent-name>...',
  'watch-tab.sh': '사용법: watch-tab.sh <version X.Y.Z> <orch agent name> [issues 850,852]',
};

// [script, args, 원인 줄에 보여야 할 받은 값]
const BAD_ARGS = [
  ...['abc', '0', '850,abc', '-1', '#0', ','].map((v) => ['watch-tab.sh', ['0.4.0', 'orch', v], v]),
  ['watch-tab.sh', ['0.4.0', 'orch', ''], "''"],
  ['watch-tab.sh', ['0.4.0'], '0.4.0'],
  ['watch-tab.sh', ['0.4.0', 'orch', '850', 'x'], '0.4.0 orch 850 x'],
  ['watch-tab.sh', ['0.4.0', ''], ''],
  ['merge-launch.sh', ['abc', '1'], 'abc'],
  ['merge-launch.sh', ['0', '1'], '0'],
  ['merge-launch.sh', ['1', 'abc'], 'abc'],
  ['merge-launch.sh', ['1', '0'], '0'],
  ['merge-launch.sh', ['2'], '2'],
  ['start-tab.sh', ['abc'], 'abc'],
  ['start-tab.sh', ['0'], '0'],
  ['start-tab.sh', ['-x', 'label', 'prompt'], '-x'],
  ['start-tab.sh', ['', 'label', 'prompt'], ''],
  ['start-finish.sh', ['abc'], 'abc'],
  ['start-finish.sh', ['a', '/없는경로'], '/없는경로'],
  ['start-finish.sh', ['-x', '/'], '-x'],
  ['watch.sh', ['--interval'], '--interval'],
  ['watch.sh', ['--interval', '', 'a1'], '--interval'],
  ['watch.sh', ['--bogus', 'a1'], '--bogus'],
  ['watch.sh', ['--interval', '5'], ''],
  ['end-tab.sh', ['-x'], '-x'],
  ['end-tab.sh', ['--bogus'], '--bogus'],
  ['end-tab.sh', ['a', 'b'], 'a b'],
  ['end-tab.sh', [''], ''],
  ['handle.sh', ['-x'], '-x'],
  ['handle.sh', ['a1', '--bogus'], '--bogus'],
];

for (const [script, args, value] of BAD_ARGS) {
  test(`${script} ${args.map((a) => a || "''").join(' ')} 는 ✗ 원인·빈 줄·사용법을 내고 herdr 를 부르지 않고 exit 2 다`, (t) => {
    const r = run(t, script, args);
    assert.equal(r.status, 2, r.stderr);
    const [cause, blank, usage] = r.stderr.split('\n');
    assert.match(cause, /^✗ \S/);
    assert.ok(cause.includes(value), `받은 값 ${value} 이 원인 줄에 없다: ${cause}`);
    assert.equal(blank, '');
    assert.equal(usage, USAGE[script]);
    assert.equal(r.stdout, '');
    assert.equal(r.calls, '');
  });
}

for (const script of Object.keys(USAGE)) {
  for (const args of [[], ['--help'], ['-h']]) {
    test(`${script} ${args.join(' ') || '(인자 없음)'} 은 사용법만 내고 exit 2 다`, (t) => {
      const r = run(t, script, args);
      assert.equal(r.status, 2);
      assert.equal(r.stderr.split('\n')[0], USAGE[script]);
      assert.doesNotMatch(r.stderr, /✗/);
      assert.equal(r.calls, '');
    });
  }
}

test('watch-tab.sh 는 # 붙은 번호도 받아 watchdog 을 연다', (t) => {
  const r = run(t, 'watch-tab.sh', ['0.4.0', 'orch', '#850,852']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'STARTED w9:tNEW w9:pNEW\n');
});

test('merge-launch.sh 는 올바른 인자에 지금처럼 LADDER·RUNG·LAUNCH 를 낸다', (t) => {
  const r = run(t, 'merge-launch.sh', ['1', '850', '852']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^LADDER=(cx|cc)\nRUNG=1\/\d\nCODEX_REMAINING=\S+\nLAUNCH=\S.*\nPROMPT=.*#850 #852/);
  assert.match(r.stdout, /PROMPT=.*herdr 배치 참고 리뷰 표.*verify-and-close\.md/);
});

// #621. run 의 HOME 은 임시 폴더라 사용자 설정으로 준다
const withSettings = (t, settings, args, env = {}) => {
  const home = mkdtempSync(path.join(tmpdir(), 'merge-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, '.issue'));
  writeFileSync(path.join(home, '.issue/settings.json'), JSON.stringify(settings));
  return run(t, 'merge-launch.sh', args, { env: { HOME: home, ORCH: '', ...env } });
};

test('session.merge 설정이 있으면 merge-launch 는 그 명령 하나만 쓰고 다음 단계는 EXHAUSTED 다', (t) => {
  const cc = { session: { merge: { runner: 'cc', model: 'sol' } } };
  const first = withSettings(t, cc, ['1', '850']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^LADDER=cc\nRUNG=1\/1\n.*\nLAUNCH=cc --mode=dev --model=sol --effort=high\nPROMPT=\/issue-merge #850 /);
  assert.match(withSettings(t, cc, ['2', '850']).stdout, /^EXHAUSTED=1 LADDER=cc /);
  const cx = { session: { merge: { runner: 'cx' } } };
  assert.match(withSettings(t, cx, ['1', '850']).stdout, /\nLAUNCH=cx --model gpt-6\.1-terra -c model_reasoning_effort=high\nPROMPT=\$issue-merge #850 — 이 저장소는 GitHub CI 가 없다/);
  assert.match(withSettings(t, cx, ['1', '850'], { ORCH: 'codex' }).stdout, /^LOW_USAGE=1 LADDER=cx /, 'Codex 오케스트레이터의 사용량 확인은 그대로다');
});

test('session.merge 값이 잘못되면 merge-launch 는 LAUNCH 를 내지 않고 exit 1 이다', (t) => {
  const r = withSettings(t, { session: { merge: { model: 'x;id' } } }, ['1', '850']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^✗ SETTINGS_INVALID: .*session\.merge\.model/);
});

test('merge.noCi=false 인 저장소의 cx merge 프롬프트에는 CI 없음 안내를 붙이지 않는다', (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'merge-repo-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', repo]);
  mkdirSync(path.join(repo, '.issue'));
  const prompt = (noCi) => {
    writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ merge: { noCi }, session: { merge: { runner: 'cx' } } }));
    return spawnSync('bash', [path.join(DIR, 'merge-launch.sh'), '1', '850'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: repo, ORCH: '' } }).stdout;
  };
  assert.match(prompt(false), /PROMPT=\$issue-merge #850 — 보정 push/);
  assert.match(prompt(true), /GitHub CI 가 없다/);
});

test('merge-launch 는 claim 응답 경로를 참고 전용으로 전달한다', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'claim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const claim = path.join(dir, 'claim.json');
  const expected = path.join(dir, 'expected.json');
  writeFileSync(claim, '{}');
  writeFileSync(expected, '{}');
  const r = run(t, 'merge-launch.sh', ['1', '850'], { env: { REVIEW_CLAIM_FILE: claim, REVIEW_EXPECTED_FILE: expected } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`schedule --claim 응답 파일은 ${claim}`));
  assert.ok(r.stdout.includes(`독립 기대 배치 파일은 ${expected}`));
  assert.match(r.stdout, /참고 표시 전용이며 merge 대상을 추가하지 않는다/);
});

// [받은 값, 가린 뒤 보여야 할 값, 드러나면 안 되는 비밀]
const SECRETS = [
  ['ghp_QAsecretTOKEN0123456789abcdefghijklmn', '[REDACTED]', 'QAsecretTOKEN'],
  ['GITHUB_TOKEN=supersecretvalue123', 'GITHUB_TOKEN=[REDACTED]', 'supersecretvalue123'],
  ['github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUV', '[REDACTED]', 'abcdefghijklmnopqrstuvwxyz'],
  ['sk-QAexploreSECRET0123456789abcdef', '[REDACTED]', 'QAexploreSECRET'],
  ['token=abcd1234efgh5678', 'token=[REDACTED]', 'abcd1234efgh5678'],
  ['AKIAABCDEFGHIJKLMNOP', '[REDACTED]', 'AKIAABCDEFGHIJKLMNOP'],
  ['xoxb-1234567890-abcdefghijkl', '[REDACTED]', '1234567890-abcdefghijkl'],
  ['Bearer abcdefghijklmnop1234567890', '[REDACTED]', 'abcdefghijklmnop1234567890'],
  ['https://qa:hunter2secret@example.invalid/x', 'https://[REDACTED]@example.invalid/x', 'hunter2secret'],
  ['key: -----BEGIN RSA PRIVATE KEY-----MIIEpAIBAAKCAQEA', 'key: [REDACTED]', 'MIIEpAIBAAKCAQEA'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', '[REDACTED]', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0'],
];

for (const [value, expected, secret] of SECRETS) {
  test(`받은 값 ${value.slice(0, 24)}… 은 어느 스크립트의 원인 줄에서도 가려진다`, (t) => {
    const interval = run(t, 'watch.sh', ['--interval', value, 'a1']);
    assert.equal(interval.stderr.split('\n')[0], `✗ --interval 은 1 이상의 정수(초)다: ${expected}`);
    for (const [script, args] of [
      ['watch-tab.sh', [value, 'orch']],
      ['watch-tab.sh', ['0.4.0', 'orch', value]],
      ['merge-launch.sh', [value, '1']],
      ['start-tab.sh', [value]],
      ['start-finish.sh', [value]],
      ['end-tab.sh', [value]],
      ['handle.sh', [value]],
      [WATCHDOG, ['--repo', '/', '--version', value, '--orch', 'o', '--workspace', 'w9']],
    ]) {
      const r = run(t, script, args);
      const out = r.stdout + r.stderr;
      assert.ok(!out.includes(secret), `${script} 가 비밀을 드러냈다: ${out}`);
      assert.ok(out.includes('[REDACTED]'), `${script} 출력에 가린 표시가 없다: ${out}`);
    }
  });
}

test('여러 줄 PEM 개인 키는 BEGIN 부터 END 까지 통째로 가리고 뒤의 문장은 남긴다', (t) => {
  const pem = 'key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEbodySECRETline\n-----END RSA PRIVATE KEY-----\ntail-ok';
  const r = run(t, 'start-tab.sh', ['agent-1', pem]);
  assert.equal(r.status, 2);
  assert.ok(!r.stderr.includes('MIIEbodySECRETline') && !r.stderr.includes('-----END'), r.stderr);
  assert.match(r.stderr, /key:\n\[REDACTED\]\ntail-ok/);
});

test('end-tab.sh 는 herdr agent read 가 낸 오류 문장의 토큰도 가린다', (t) => {
  const agent = { name: 'issue-1', pane_id: 'w9:p1', tab_id: 'w9:t1', agent_status: 'idle' };
  const r = run(t, 'end-tab.sh', ['issue-1'], { agent, env: { READ_FAIL: 'HTTP 401 token ghp_QAsecretTOKEN0123456789abcdefghijklmn' } });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, '✗ herdr agent read 가 실패했다: issue-1 (HTTP 401 token [REDACTED])\n');
});

test('이름이 민감한 환경변수의 값은 어디에 섞여도 가리고, 작성자 이름 같은 값은 그대로 둔다', (t) => {
  const env = { QA_API_KEY: 'plainlookingvalue42', GIT_AUTHOR_NAME: 'JohnathanQA' };
  const r = run(t, 'watch.sh', ['--interval', 'x-plainlookingvalue42-JohnathanQA', 'a1'], { env });
  assert.equal(r.stderr.split('\n')[0], '✗ --interval 은 1 이상의 정수(초)다: x-[REDACTED]-JohnathanQA');
});

test('handle.sh·end-tab.sh·watch.sh 는 평범한 agent 이름을 그대로 되돌려 보인다', (t) => {
  const name = 'desk-review-issue-850-fixups-long';
  assert.equal(run(t, 'handle.sh', [name]).stdout, `OK ${name} gone\n`);
  assert.equal(run(t, 'end-tab.sh', [name]).stderr, `✗ herdr 에서 agent 를 찾지 못했다: ${name}\n`);
  const watch = run(t, 'watch.sh', ['--interval', '1', name], { agent: { agent_status: 'blocked' } });
  assert.equal(watch.status, 0, watch.stderr);
  assert.match(watch.stdout, new RegExp(`^\\d\\d:\\d\\d:\\d\\d ${name} blocked\\nEVENT ${name} blocked\\n$`));
});

test('handle.sh·watch.sh 는 agent 이름으로 받은 토큰을 출력 줄에서 가린다', (t) => {
  const token = 'ghp_QAsecretTOKEN0123456789abcdefghijklmn';
  assert.equal(run(t, 'handle.sh', [token]).stdout, 'OK [REDACTED] gone\n');
  const watch = run(t, 'watch.sh', ['--interval', '1', token], { agent: { agent_status: 'done' } });
  assert.match(watch.stdout, /^\d\d:\d\d:\d\d \[REDACTED\] done\nEVENT \[REDACTED\] done\n$/);
});
