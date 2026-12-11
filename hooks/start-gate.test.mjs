import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// hook 은 사용자 설정(~/.issue/settings.json)의 provider 를 읽는다(#518). 개발자 설정과 무관하게 기본값(GitHub)으로 판정한다.
const testHome = mkdtempSync(path.join(tmpdir(), 'start-gate-home-'));
process.env.HOME = testHome;
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));

test('공개 입력 계약은 리뷰에서 발견된 우회와 정상 대조를 구분한다', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-contract-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const run = (tool_name, tool_input) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  const edit = file_path => run('Write', { file_path, content: 'test' });
  const bash = command => run('Bash', { command });
  await t.test('R1a 끊어진 링크는 issue 예외가 아니다', () => {
    symlinkSync('../missing', path.join(repo, '.issue', 'link'));
    assert.equal(edit(path.join(repo, '.issue', 'link', 'file')), 'deny');
    assert.equal(edit(path.join(repo, '.issue', 'evidence.txt')), 'delegate');
  });
  for (const command of ['env git commit -m x', 'wt switch -c feat/42-new']) {
    await t.test(`R2a ${command}`, () => assert.equal(bash(command), 'deny'));
  }
  await t.test('R2a 출력 문자열은 위임한다', () => assert.equal(bash('printf %s "git commit"'), 'delegate'));
  for (const [name, patch] of Object.entries({ warning: { warnings: [null] }, blocker: { blockers: [null] }, reason: { bypassed: [{ code: 'UNKNOWN', detail: 'x', issues: [42] }] } })) {
    await t.test(`R3a 손상된 ${name}은 ready가 아니다`, () => {
      writeFileSync(record, JSON.stringify({ ...ready, ...patch }));
      assert.equal(edit(path.join(repo, 'file')), 'deny');
    });
  }
  await t.test('R5 선행 0은 정식 번호 기록을 읽는다', () => {
    assert.equal(spawnSync('git', ['-C', repo, 'symbolic-ref', 'HEAD', 'refs/heads/feat/042-test']).status, 0);
    writeFileSync(record, JSON.stringify(ready));
    assert.equal(edit(path.join(repo, 'file')), 'delegate');
  });
});

test('셸 해석이 불확실하면 미통과 이슈에서는 거부하고 ready에서는 위임한다', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-allowlist-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const decide = command => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  const cases = [
    ['glob와 변수 override', 'node issue-star[t].mjs gate 42 --allow-pending-$PRED'],
    ['변수 인자', 'printf %s "$HOME"'],
    ['glob 인자', 'printf %s *.mjs'],
    ['ANSI-C 인용', "printf %s $'safe'"],
    ['locale 인용', 'printf %s $"safe"'],
    ['스크립트 경유', './script.sh'],
    ['인터프리터 경유', 'python3 script.py'],
    ['이름이 같은 다른 gate 스크립트', 'node issue-start.mjs gate 42'],
    ['alias 호출', 'shortcut'],
    ['git 설정 alias', 'git -c alias.shortcut=!true shortcut'],
    ['git alias', 'git shortcut'],
    ['대입', 'ALIAS=foo printf ok'],
    ['하위 셸', '(printf ok)'],
  ];
  for (const state of ['missing', 'ready']) {
    if (state === 'ready') writeFileSync(record, JSON.stringify(ready));
    for (const [name, command] of cases) await t.test(`${state} ${name}`, () => assert.equal(decide(command), state === 'ready' && name !== 'glob와 변수 override' ? 'delegate' : 'deny', command));
  }
  const issueStart = fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url));
  for (const command of ['git status', 'printf %s "literal"', "printf %s '$(literal)'", `node '${issueStart}' gate 42`]) {
    await t.test(`정적 명령 ${command}`, () => assert.equal(decide(command), 'delegate'));
  }
});

test('게이트 기록 없는 이슈 브랜치의 편집을 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8',
    input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example.txt'), content: 'test' } }),
  });
  assert.equal(result.status, 0, result.stderr);
  const decision = JSON.parse(result.stdout).hookSpecificOutput;
  assert.equal(decision.permissionDecision, 'deny');
  assert.match(decision.permissionDecisionReason, /node .*issue-start\.mjs.* gate 42/);
});

test('셸에서 gate 기록 없이 이슈 브랜치를 생성하거나 커밋하면 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-shell-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  for (const command of ['git commit -m message', 'git branch feat/42-new', 'git switch -c feat/42-new', 'git checkout -b feat/42-new', 'git worktree add -b feat/42-new ../new', 'wt switch --create feat/42-new', 'git -C . commit -m message', 'cd . && git commit -m message', 'git -c core.hooksPath=/dev/null commit -m test', 'git --no-pager commit -m test', 'git checkout -B feat/42-x', 'git switch --create=feat/42-x', 'git worktree add -bfeat/42-x ../new']) {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny', command);
  }
});

test('gate 기록 손상은 거부하고 유효한 ready는 허용한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-record-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const dir = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(dir, { recursive: true });
  const record = path.join(dir, '42.json');
  const run = () => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example.txt'), content: 'test' } }),
  }).stdout;
  for (const invalid of ['null', '{"gate":"ready"}']) {
    writeFileSync(record, invalid);
    assert.equal(JSON.parse(run()).hookSpecificOutput.permissionDecision, 'deny');
  }
  writeFileSync(record, JSON.stringify({ schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } }));
  assert.equal(run(), '');
});

test('관리되지 않는 저장소와 .issue 파일은 허용하고 gate 직접 수정은 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-scope-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  const run = file => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: file, content: 'test' } }),
  }).stdout;
  assert.equal(run(path.join(repo, 'file')), '');
  mkdirSync(path.join(repo, '.issue'));
  assert.equal(run(path.join(repo, '.issue', 'plan.md')), '');
  assert.equal(JSON.parse(run(path.join(repo, '.git', 'samsara', 'gates', '42.json'))).hookSpecificOutput.permissionDecision, 'deny');
});

test('다른 cwd와 symlink를 통한 gate 직접 수정과 .issue 우회를 막는다', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-path-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src', 'sub'), { recursive: true });
  symlinkSync('../src/sub', path.join(repo, '.issue', 'link'));
  const run = (cwd, file) => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: file, content: 'test' } }),
  }).stdout;
  assert.equal(JSON.parse(run(parent, path.join(repo, '.git', 'samsara', 'gates', '42.json'))).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(run(repo, `${repo}/.issue/link/../target`)).hookSpecificOutput.permissionDecision, 'deny');
});

test('별도 Git 디렉터리를 쓰는 저장소도 관리 대상으로 판정한다', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-gitdir-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', '--separate-git-dir', path.join(parent, 'metadata'), repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const result = spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'example'), content: 'test' } }),
  });
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('진행 중 merge의 충돌 해소는 허용하고 우회 옵션은 거부한다', t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-merge-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(path.join(repo, 'conflict'), 'base\n');
  assert.equal(git('add', 'conflict').status, 0);
  assert.equal(git('commit', '-qm', 'base').status, 0);
  assert.equal(git('switch', '-qc', 'other').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'other\n');
  assert.equal(git('commit', '-qam', 'other').status, 0);
  assert.equal(git('switch', '-q', 'feat/42-test').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'branch\n');
  assert.equal(git('commit', '-qam', 'branch').status, 0);
  assert.equal(git('merge', 'other').status, 1);
  const run = (tool_name, tool_input) => spawnSync(process.execPath, [hook], {
    encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input, permission_mode: 'bypassPermissions' }),
  }).stdout;
  assert.equal(run('Write', { file_path: path.join(repo, 'conflict'), content: 'resolved' }), '');
  assert.equal(JSON.parse(run('Write', { file_path: path.join(repo, 'unrelated'), content: 'test' })).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(run('Bash', { command: 'git commit -m merge' })).hookSpecificOutput.permissionDecision, 'deny');
  for (const command of ['node issue-start.mjs gate 42 --allow-pending-predecessors', "node issue-start.mjs gate 42 --allow-pending-''predecessors"]) {
    assert.equal(JSON.parse(run('Bash', { command })).hookSpecificOutput.permissionDecision, 'deny');
  }
  const printedOverride = run('Bash', { command: 'printf %s --allow-pending-predecessors' });
  assert.equal(printedOverride ? JSON.parse(printedOverride).hookSpecificOutput.permissionDecision : undefined, 'deny');
});

test('설계서 §6 공개 hook 입력 표', async t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-matrix-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  const git = (...args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src', 'sub'), { recursive: true });
  mkdirSync(path.join(repo, '.issue-other'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const run = (tool_name, tool_input, cwd = repo, extra = {}) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd, tool_name, tool_input, ...extra }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
  };
  const decide = (tool, input, expected, cwd, extra) => {
    const output = run(tool, input, cwd, extra);
    if (expected === 'deny') assert.equal(output?.permissionDecision, 'deny');
    else assert.notEqual(output?.permissionDecision, 'deny');
    return output;
  };
  const edit = (file, expected, cwd = repo, tool = 'Write') => decide(tool, tool === 'NotebookEdit' ? { notebook_path: file, new_source: 'test' } : { file_path: file, content: 'test', old_string: 'old', new_string: 'new' }, expected, cwd);
  const bash = (command, expected, cwd = repo, extra = {}) => decide('Bash', { command }, expected, cwd, extra);
  const setRecord = value => writeFileSync(record, typeof value === 'string' ? value : JSON.stringify(value));
  const clearRecord = () => rmSync(record, { force: true });

  symlinkSync('../missing', path.join(repo, '.issue', 'dangling'));
  symlinkSync('../src/sub', path.join(repo, '.issue', 'through'));
  symlinkSync('cycle-b', path.join(repo, 'cycle-a'));
  symlinkSync('cycle-a', path.join(repo, 'cycle-b'));
  const pathCases = [
    ['R1a 링크 바깥의 없는 대상', '.issue/dangling/file', 'deny'],
    ['R1a 실제 신규 증거', '.issue/new/evidence', 'delegate'],
    ['R1b 유사 접두사', '.issue-other/file', 'deny'],
    ['R1c 상대 경로', 'src/new', 'deny'],
    ['R1c 링크 뒤 상위 경로', '.issue/through/../new', 'deny'],
    ['R1c 순환 링크', 'cycle-a/new', 'deny'],
  ];
  for (const [name, file, expected] of pathCases) {
    await t.test(name, () => { clearRecord(); edit(file, expected); });
  }
  await t.test('R1c 원본과 대상 모두 저장소 밖이면 위임', () => edit(path.join(parent, 'scratch'), 'delegate'));
  for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
    for (const filename of ['42.json', 'new.json']) {
      await t.test(`R1b ${tool} ${filename} 기록 직접 수정 금지`, () => {
        setRecord(ready);
        edit(path.join(gates, filename), 'deny', repo, tool);
      });
    }
  }

  const shellCases = [
    ['로그인 하위 셸', "bash -lc 'git commit -m test'", 'deny'],
    ['비인용 heredoc 치환', "cat <<EOF\n'$(git commit -m test)'\nEOF", 'deny'],
    ['셸 스크립트 파일', 'dash script.sh', 'deny'],
    ['셸 표준 입력', 'ksh', 'deny'],
    ['대화형 셸 명령', 'zsh -ic true', 'deny'],
    ['fish 스크립트', 'fish script.fish', 'deny'],
    ['eval 재해석', "eval 'printf hello'", 'deny'],
    ['source 스크립트', 'source ./script', 'deny'],
    ['점 명령 스크립트', '. ./script', 'deny'],
    ['exec 셸', 'exec bash -c true', 'deny'],
    ['xargs git', 'xargs git status', 'deny'],
    ['nohup 셸', 'nohup sh script.sh', 'deny'],
    ['timeout git', 'timeout 5 git status', 'deny'],
    ['builtin git', 'builtin git status', 'deny'],
    ['env git 조회', 'env git status', 'deny'],
    ['command git 조회', 'command git status', 'deny'],
    ['here-string', 'grep x <<< text', 'deny'],
    ['탭 제거 heredoc', 'cat <<-EOF\nhello\nEOF', 'deny'],
    ['비인용 명령 치환', 'printf %s $(printf x)', 'deny'],
    ['큰따옴표 명령 치환', 'printf %s "$(printf x)"', 'deny'],
    ['백틱 치환', 'printf %s `printf x`', 'deny'],
    ['프로세스 입력 치환', 'diff <(printf a) file', 'deny'],
    ['프로세스 출력 치환', 'printf a > >(cat)', 'deny'],
    ['단일 인용 리터럴 치환', "printf %s '$(printf x)'", 'delegate'],
    ['래퍼 일반 명령', 'timeout 5 printf x', 'deny'],
    ['ANSI-C 명령어', "$'git' commit -m x", 'deny'],
    ['ANSI-C 16진수 명령어', "$'\\x67it' commit -m x", 'deny'],
    ['ANSI-C 8진수 명령어', "$'\\547it' commit -m x", 'deny'],
    ['ANSI-C 8진수 우회 옵션', "node issue-start.mjs gate 42 --allow-pending-$'\\560redecessors'", 'deny'],
    ['ANSI-C 16진수 출력도 거부', "printf %s $'\\x41'", 'deny'],
    ['ANSI-C 유니코드 출력도 거부', "printf %s $'\\u0041'", 'deny'],
    ['ANSI-C NUL 출력도 거부', "printf %s $'\\0'", 'deny'],
    ['ANSI-C 제어 문자 출력도 거부', "printf %s $'\\cA'", 'deny'],
    ['locale 인용 확장 거부', 'printf %s $"$HOME"', 'deny'],
    ['locale 인용 명령 치환 거부', 'printf %s $"`printf x`"', 'deny'],
    ['ANSI-C 이스케이프 없는 출력', "printf %s $'safe'", 'deny'],
    ['locale 인용 출력', 'printf %s $"safe"', 'deny'],
    ['인접 인용 명령어', "g'i't commit -m x", 'deny'],
    ['큰따옴표 명령어', '"git" commit -m x', 'deny'],
    ['동적 명령어', '`printf git` commit -m x', 'deny'],
    ['동적 Git 하위 명령', 'git "${SUBCOMMAND}" -m x', 'deny'],
    ['ANSI-C 우회 옵션', "node issue-start.mjs gate 42 --allow-pending-$'predecessors'", 'deny'],
    ['정상 조회', 'git status', 'delegate'],
    ['R2a env 직접 커밋', 'env git commit -m x', 'deny'],
    ['R2a 대입과 command 직접 커밋', 'LANG=C command -- git commit -m x', 'deny'],
    ['R2a sudo 직접 커밋', 'sudo git commit -m x', 'deny'],
    ['R2a wt 짧은 생성', 'wt switch -c feat/42-new', 'deny'],
    ['R2a wt 옵션 값 뒤 생성', 'wt switch --create --base main --path ../tree feat/42-new', 'deny'],
    ['R2b checkout 붙은 옵션', 'git checkout -bfeat/42-new', 'deny'],
    ['R2b switch 긴 옵션', 'git switch --force-create=feat/42-new', 'deny'],
    ['R2b worktree 붙은 옵션', 'git worktree add -bfeat/42-new ../tree', 'deny'],
    ['R2b branch 추적 옵션', 'git branch --track feat/42-new main', 'deny'],
    ['R2b 빈 -C와 연쇄', 'git -C "" -C ./src -C .. commit -m x', 'deny'],
    ['R2b 리터럴 cd', 'cd ./src && git commit -m x', 'deny'],
    ['R2b 지원 밖 붙은 전역 -C', 'git -C. commit -m x', 'deny'],
    ['R2b 실패한 중간 -C', `git -C ./not-found -C ${repo} commit -m x`, 'delegate'],
    ['R2b 브랜치 조회 필터', 'git branch --list feat/42-new', 'delegate'],
    ['R2b 커밋 메시지의 생성 문자열', 'printf %s "git branch feat/42-new"', 'delegate'],
    ['R2c 동적 생성 대상', 'git switch -c "$BRANCH"', 'deny'],
    ['R2c 지원 밖 위치 옵션', 'git --work-tree ./src commit -m x', 'delegate'],
    ['R2c 파이프 속 커밋 후보', 'git commit -m x | tee output', 'delegate'],
    ['R2c 상태 변경 뒤 커밋', 'git switch other && git commit -m x', 'delegate'],
    ['R2c 무관한 문자열', 'printf %s "git commit"', 'delegate'],
    ['C1 기본 gate', `node '${fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url))}' gate 42`, 'delegate'],
  ];
  for (const [name, command, expected] of shellCases) {
    await t.test(name, () => {
      if (name.startsWith('R2c')) setRecord(ready);
      else clearRecord();
      bash(command, expected);
    });
  }
  for (const [name, command] of [
    ['동적 명령어', '$COMMAND'],
    ['ANSI-C 동적 명령어', "$'printf' safe"],
    ['ANSI-C 16진수 동적 명령어', "$'\\x70rintf' safe"],
    ['ANSI-C 8진수 동적 명령어', "$'\\160rintf' safe"],
    ['ANSI-C 유니코드 동적 명령어', "$'\\u0070rintf' safe"],
    ['동적 Git 하위 명령', 'git "$SUBCOMMAND"'],
  ]) {
    await t.test(`${name}은 위치와 gate 상태에 관계없이 거부`, () => {
      clearRecord();
      assert.equal(run('Bash', { command })?.permissionDecision, 'deny');
      setRecord(ready);
      assert.equal(run('Bash', { command })?.permissionDecision, 'deny');
      git('symbolic-ref', 'HEAD', 'refs/heads/main');
      try {
        assert.equal(run('Bash', { command })?.permissionDecision, 'deny');
        assert.equal(run('Bash', { command }, parent)?.permissionDecision, 'deny');
      } finally {
        git('symbolic-ref', 'HEAD', 'refs/heads/feat/42-test');
      }
    });
  }
  for (const [name, command] of [['eval', "eval 'printf hello'"], ['source', 'source ./script']]) {
    await t.test(`${name}은 ready와 main에서 위임`, () => {
      setRecord(ready);
      assert.equal(run('Bash', { command })?.permissionDecision, undefined);
      git('symbolic-ref', 'HEAD', 'refs/heads/main');
      try {
        assert.equal(run('Bash', { command })?.permissionDecision, undefined);
      } finally {
        git('symbolic-ref', 'HEAD', 'refs/heads/feat/42-test');
      }
    });
  }
  await t.test('재해석되는 쓰기와 조회를 구분한다', () => {
    setRecord(ready);
    for (const command of ["bash -lc 'git commit -m test'", "cat <<EOF\n'$(git commit -m test)'\nEOF", 'printf x; . ./script', 'xargs -I{} git status', 'printf %s $(printf x)', 'cat <<< text']) bash(command, 'delegate');
    bash('env git status', 'delegate');
  });
  await t.test('인용 이스케이프는 ready면 위임한다', () => {
    setRecord(ready);
    bash("printf %s $'\\547'", 'delegate');
    bash('printf %s $"$HOME"', 'delegate');
  });
  await t.test('비관리 저장소에서도 재해석 명령은 거부한다', () => {
    const other = path.join(parent, 'unmanaged');
    assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', other]).status, 0);
    bash("printf %s $'\\547'", 'delegate', other);
    bash("bash -lc 'printf x'", 'deny', other);
    bash('cat <<< text', 'deny', other);
  });
  await t.test('.issue 없는 이슈 브랜치에서도 인용 이스케이프를 거부한다', () => {
    const other = path.join(parent, 'issue-branch');
    assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', other]).status, 0);
    bash("printf %s $'\\547'", 'deny', other);
  });
  await t.test('R2c hook은 검사할 셸 명령을 실행하지 않는다', () => {
    const marker = path.join(parent, 'executed');
    setRecord(ready);
    const output = run('Bash', { command: `git switch other && git commit -m x; touch ${marker}` });
    assert.notEqual(spawnSync('test', ['-e', marker]).status, 0);
    assert.equal(output?.permissionDecision, undefined);
  });
  await t.test('래퍼를 통한 git은 ready면 위임', () => { setRecord(ready); bash('env git commit -m x', 'delegate'); });
  await t.test('wt 생성은 ready면 위임', () => { setRecord(ready); bash('wt switch -c feat/42-new', 'delegate'); });
  for (const permission_mode of ['default', 'bypassPermissions']) {
    await t.test(`C1 override ${permission_mode}`, () => {
      setRecord(ready);
      bash('node issue-start.mjs gate 42 --allow-pending-predecessors', 'deny', repo, { permission_mode });
    });
  }
  await t.test('C1 관리 범위 밖에서도 override 거부', () => bash('node issue-start.mjs gate 42 --allow-pending-predecessors', 'deny', parent));

  const reason = { code: 'BLOCKED_BY', detail: 'blocked', issues: ['#7'] };
  const recordCases = [
    ['R3a 잘린 JSON', '{"schemaVersion":1,', 'deny'],
    ['R3a 중복 키', JSON.stringify(ready).replace('"gate":"ready"', '"gate":"blocked","gate":"ready"'), 'deny'],
    ['R3a 다른 이슈', { ...ready, issue: 43 }, 'deny'],
    ['R3a null 경고', { ...ready, warnings: [null] }, 'deny'],
    ['R3a null blocker', { ...ready, blockers: [null] }, 'deny'],
    ['R3a 잘못된 blocker', { ...ready, blockers: [{ number: 7, url: 'https://example.invalid/7', done: false }] }, 'deny'],
    ['R3a 정규화되지 않은 시각', { ...ready, checkedAt: '2026-01-01' }, 'deny'],
    ['R3a 알 수 없는 필드', { ...ready, extra: true }, 'deny'],
    ['R3b 알 수 없는 사유', { ...ready, bypassed: [{ code: 'UNKNOWN', detail: 'x', issues: [7] }] }, 'deny'],
    ['R3b 닫힌 이슈 우회', { ...ready, bypassed: [{ code: 'ISSUE_CLOSED', detail: 'closed', issues: [42] }] }, 'deny'],
    ['R3b ready와 남은 사유 불일치', { ...ready, reasons: [reason], blockers: [{ number: 7, done: false }] }, 'deny'],
    ['R3b blocked', { ...ready, gate: 'blocked', reasons: [reason], blockers: [{ number: 7, done: false }] }, 'deny'],
    ['R3b unverified', { ...ready, gate: 'unverified', reasons: [{ code: 'UNVERIFIED', detail: 'unknown', issues: [42] }] }, 'deny'],
    ['R3b 유효한 우회 ready', { ...ready, bypassed: [reason], blockers: [{ number: 7, done: false }], warnings: ['warning'] }, 'delegate'],
    ['R3b 빈 ready', ready, 'delegate'],
  ];
  for (const [name, value, expected] of recordCases) {
    await t.test(name, () => { setRecord(value); edit('src/file', expected); });
  }
  await t.test('R3a symlink 기록 거부', () => {
    clearRecord();
    const target = path.join(parent, 'record.json');
    writeFileSync(target, JSON.stringify(ready));
    symlinkSync(target, record);
    try { edit('src/file', 'deny'); } finally { clearRecord(); }
  });
  await t.test('R1c linked worktree 대상의 이슈 번호를 검사한다', () => {
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    writeFileSync(path.join(repo, 'tracked'), 'base\n');
    git('add', 'tracked');
    git('commit', '-qm', 'base');
    const linked = path.join(parent, 'linked');
    git('worktree', 'add', '-qb', 'feat/43-test', linked);
    setRecord(ready);
    const target = path.join(linked, 'new-file');
    const record43 = path.join(gates, '43.json');
    try {
      edit(target, 'deny');
      writeFileSync(record43, JSON.stringify({ ...ready, issue: 43 }));
      edit(target, 'delegate');
    } finally { rmSync(record43, { force: true }); }
  });
  await t.test('R5 정식 번호 기록으로 편집과 커밋 위임', () => {
    git('symbolic-ref', 'HEAD', 'refs/heads/feat/042-test');
    try { setRecord(ready); edit('src/file', 'delegate'); bash('git commit -m x', 'delegate'); }
    finally { git('symbolic-ref', 'HEAD', 'refs/heads/feat/42-test'); }
  });
  for (const [branch, issue] of [['feat/0-test', 0], ['feat/1234567-test', 1234567]]) {
    await t.test(`R5 무효한 이슈 번호 ${branch}`, () => {
      const invalidRecord = path.join(gates, `${issue}.json`);
      writeFileSync(invalidRecord, JSON.stringify({ ...ready, issue }));
      try { bash(`git branch ${branch}`, 'deny'); }
      finally { rmSync(invalidRecord, { force: true }); }
    });
  }
  await t.test('R5 선행 0 파일만 있으면 거부하고 정식 번호 안내', () => {
    git('symbolic-ref', 'HEAD', 'refs/heads/feat/042-test');
    clearRecord();
    const leading = path.join(gates, '042.json');
    writeFileSync(leading, JSON.stringify(ready));
    try {
      const output = edit('src/file', 'deny');
      assert.match(output.permissionDecisionReason, /gate 42(?:\D|$)/);
    } finally {
      rmSync(leading, { force: true });
      git('symbolic-ref', 'HEAD', 'refs/heads/feat/42-test');
    }
  });
});

test('R2 불확실한 셸 후보는 확인된 ready 상태에 따라 판정한다', async t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-uncertain-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  const run = (cwd, command) => {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command } }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision : undefined;
  };
  const uncertainCases = [
    ['if 커밋', repo, 'if git commit -m test; then :; fi'],
    ['time 커밋', repo, 'time git commit -m test'],
    ['time 병합 계속', repo, 'time git merge --continue'],
    ['pushd 커밋', parent, `pushd ${quote(repo)}; git commit -m test`],
    ['관리 저장소에서 pushd 커밋', repo, 'pushd ./src && git commit -m test'],
    ['서브셸 커밋', parent, `(cd ${quote(repo)} && git commit -m test)`],
    ['외부에서 cd 성공 뒤 커밋', parent, `cd ${quote(repo)} && git commit -m test`],
    ['관리 저장소에서 cd 성공 뒤 커밋', repo, 'cd ./src && git commit -m test'],
    ['외부에서 git -C 커밋', parent, `git -C ${quote(repo)} commit -m test`],
    ['관리 저장소에서 git -C 커밋', repo, 'git -C ./src commit -m test'],
    ['외부에서 cd 세미콜론', parent, `cd ${quote(repo)}; git commit -m test`],
    ['외부에서 cd 줄바꿈', parent, `cd ${quote(repo)}\ngit commit -m test`],
    ['외부에서 env -C', parent, `env -C ${quote(repo)} git commit -m test`],
    ['외부에서 env -C git 조회', parent, `env -C ${quote(repo)} git status`],
    ['외부에서 래퍼 git -C 조회', parent, `env git -C ${quote(repo)} status`],
    ['외부에서 git --git-dir', parent, `git --git-dir ${quote(path.join(repo, '.git'))} commit -m test`],
    ['git --work-tree', repo, `git --work-tree ${quote(repo)} commit -m test`],
    ['외부에서 git --git-dir 및 --work-tree', parent, `git --git-dir=${quote(path.join(repo, '.git'))} --work-tree=${quote(repo)} commit -m test`],
    ['if worktree add', repo, 'if git worktree add -b feat/42-new ../new; then :; fi'],
    ['time checkout -b', repo, 'time git checkout -b feat/42-new'],
    ['서브셸 switch -c', repo, '(git switch -c feat/42-new)'],
    ['if branch', repo, 'if git branch feat/42-new; then :; fi'],
    ['time wt switch -c', repo, 'time wt switch -c feat/42-new'],
    ['서브셸 wt switch --create', repo, '(wt switch --create feat/42-new)'],
    ['외부에서 cd 뒤 branch 생성', parent, `cd ${quote(repo)}; git branch feat/42-new`],
    ['외부에서 env -C 뒤 switch 생성', parent, `env -C ${quote(repo)} git switch -c feat/42-new`],
    ['외부에서 git 위치 옵션 뒤 worktree 생성', parent, `git --git-dir=${quote(path.join(repo, '.git'))} --work-tree=${quote(repo)} worktree add -b feat/42-new ../new`],
  ];
  const unresolvedLocations = new Set([
    '외부에서 env -C', '외부에서 env -C git 조회', '외부에서 래퍼 git -C 조회',
    '외부에서 git --git-dir', '외부에서 git --git-dir 및 --work-tree',
    '외부에서 env -C 뒤 switch 생성', '외부에서 git 위치 옵션 뒤 worktree 생성',
  ]);
  for (const [name, cwd, command] of uncertainCases) {
    for (const state of ['missing', 'ready']) {
      await t.test(`${name} (${state})`, () => {
        if (state === 'ready') writeFileSync(record, JSON.stringify(ready));
        else rmSync(record, { force: true });
        assert.equal(run(cwd, command), state === 'ready' && !unresolvedLocations.has(name) ? undefined : 'deny', command);
      });
    }
  }
  const supportedCases = [
    ['직접 커밋', repo, 'git commit -m test'],
    ['직접 병합 계속', repo, 'git merge --continue'],
    ['worktree add', repo, 'git worktree add -b feat/42-new ../new'],
    ['checkout -b', repo, 'git checkout -b feat/42-new'],
    ['switch -c', repo, 'git switch -c feat/42-new'],
    ['branch', repo, 'git branch feat/42-new'],
    ['wt switch -c', repo, 'wt switch -c feat/42-new'],
    ['wt switch --create', repo, 'wt switch --create feat/42-new'],
  ];
  for (const [name, cwd, command] of supportedCases) {
    for (const [state, expected] of [['missing', 'deny'], ['ready', undefined]]) {
      await t.test(`지원 ${name} (${state})`, () => {
        if (state === 'ready') writeFileSync(record, JSON.stringify(ready));
        else rmSync(record, { force: true });
        assert.equal(run(cwd, command), expected, command);
      });
    }
  }
  for (const [name, cwd, command] of [
    ['출력 문자열', repo, 'printf %s "if git commit -m test; then git branch feat/42-new; fi"'],
    ['조회 필터', repo, 'git branch --list feat/42-new'],
    ['관리 범위 밖 조회', parent, 'git status'],
    ['관리 범위 밖 커밋', parent, 'git commit -m test'],
  ]) {
    await t.test(`안전 대조 ${name}`, () => {
      rmSync(record, { force: true });
      assert.equal(run(cwd, command), undefined, command);
    });
  }
  await t.test('hook은 후보 명령을 실행하지 않는다', () => {
    const marker = path.join(parent, 'executed');
    run(parent, `cd ${quote(repo)}; git commit -m test; touch ${quote(marker)}`);
    assert.notEqual(spawnSync('test', ['-e', marker]).status, 0);
  });
});

test('독립 재리뷰 셸 줄 연속과 override 공개 입력', async t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-rereview-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repo = path.join(parent, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const ready = { schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } };
  const issueStart = fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url));
  const run = (command, cwd = repo, extra = {}) => {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command }, ...extra }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision : undefined;
  };
  const setState = state => {
    if (state === 'ready') writeFileSync(record, JSON.stringify(ready));
    else rmSync(record, { force: true });
  };
  const continued = [
    ['git 뒤 줄 연속', 'git\\\n commit -m test'],
    ['git 단어 중간 줄 연속', 'gi\\\nt commit -m test'],
    ['commit 단어 중간 줄 연속', 'git com\\\nmit -m test'],
    ['branch 단어 중간 줄 연속', 'git bran\\\nch feat/42-new'],
  ];
  for (const [name, command] of continued) {
    for (const [state, expected] of [['missing', 'deny'], ['ready', undefined]]) {
      await t.test(`줄 연속 ${name} ${state}`, () => {
        setState(state);
        assert.equal(run(command), expected, JSON.stringify(command));
      });
    }
  }
  const override = '--allow-pending-predecessors';
  const start = `node '${issueStart}' gate 42 ${override}`;
  for (const [name, command] of [
    ['직접 issue-start', start],
    ['if 접두사', `if ${start}; then :; fi`],
    ['time 접두사', `time ${start}`],
    ['exec 접두사', `exec ${start}`],
    ['다른 명령의 인자', `printf %s ${override}`],
    ['인용된 출력 문자열', `printf %s '${override}'`],
    ['다른 문장', `printf hello; printf %s ${override}`],
  ]) {
    for (const state of ['missing', 'ready']) {
      await t.test(`override ${name} ${state}`, () => {
        setState(state);
        assert.equal(run(command), 'deny', command);
      });
    }
  }
  await t.test('override 관리 범위 밖에서도 거부', () => assert.equal(run(`time ${start}`, parent), 'deny'));
  for (const permission_mode of ['default', 'acceptEdits', 'bypassPermissions']) {
    for (const [name, extra] of [['cwd 있음', { permission_mode }], ['cwd 없음', { cwd: undefined, permission_mode }]]) {
      await t.test(`override ${permission_mode} ${name}`, () => {
        assert.equal(run(`printf %s ${override}`, repo, extra), 'deny');
      });
    }
  }
  for (const state of ['missing', 'ready']) {
    for (const command of ['printf %s hello', 'git status', `node '${issueStart}' gate 42`]) {
      await t.test(`무관한 명령 위임 ${state} ${command}`, () => {
        setState(state);
        assert.equal(run(command), undefined, command);
      });
    }
  }
});

test('R4 진행 중 병합의 충돌 경로만 gate 없이 편집한다', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'start-gate-conflict-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  for (const args of [['config', 'user.name', 'test'], ['config', 'user.email', 'test@example.invalid']]) assert.equal(git(...args).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  for (const file of ['conflict', 'automatic', 'caller']) writeFileSync(path.join(repo, file), 'base\n');
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('commit', '-qm', 'base').status, 0);
  assert.equal(git('switch', '-qc', 'other').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'other\n');
  writeFileSync(path.join(repo, 'automatic'), 'other\n');
  assert.equal(git('commit', '-qam', 'other').status, 0);
  assert.equal(git('switch', '-q', 'feat/42-test').status, 0);
  writeFileSync(path.join(repo, 'conflict'), 'ours\n');
  assert.equal(git('commit', '-qam', 'ours').status, 0);
  assert.equal(git('merge', 'other').status, 1);
  const decide = (tool_name, tool_input) => {
    const result = spawnSync(process.execPath, [hook], { encoding: 'utf8', input: JSON.stringify({ cwd: repo, tool_name, tool_input }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision : undefined;
  };
  const edit = file => decide('Write', { file_path: path.join(repo, file), content: 'test' });
  await t.test('R4a 미해소 충돌은 위임', () => assert.notEqual(edit('conflict'), 'deny'));
  await t.test('R4a 자동 병합 파일은 거부', () => assert.equal(edit('automatic'), 'deny'));
  await t.test('R4a 충돌 밖 호출부는 거부', () => assert.equal(edit('caller'), 'deny'));
  await t.test('R4a 직접 병합 커밋은 거부', () => assert.equal(decide('Bash', { command: 'git commit -m merge' }), 'deny'));
  await t.test('R4c 최초 충돌 기록 없는 stage 후 재편집은 거부', () => {
    writeFileSync(path.join(repo, 'conflict'), 'resolved\n');
    assert.equal(git('add', 'conflict').status, 0);
    assert.equal(edit('conflict'), 'deny');
  });
  await t.test('R4c 병합 중단 뒤 편집은 거부', () => {
    assert.equal(git('merge', '--abort').status, 0);
    assert.equal(edit('conflict'), 'deny');
  });
  await t.test('R4c 병합 중단 뒤 ready 기록이 있으면 편집 위임', () => {
    const gates = path.join(repo, '.git', 'samsara', 'gates');
    mkdirSync(gates, { recursive: true });
    writeFileSync(path.join(gates, '42.json'), JSON.stringify({ schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } }));
    assert.notEqual(edit('conflict'), 'deny');
  });
});

test('R4b R4c resolve 최초 충돌 기록은 같은 병합의 stage 0 경로에만 적용된다', async t => {
  const resolver = fileURLToPath(new URL('../skills/issue-merge/scripts/issue-merge.mjs', import.meta.url));
  const conflicts = ['space name', 'tab\tname', 'line\nname', 'deleted'];
  const setup = () => {
    const parent = mkdtempSync(path.join(tmpdir(), 'start-gate-resolve-'));
    const origin = path.join(parent, 'origin.git');
    const root = path.join(parent, 'root');
    const wt = path.join(parent, 'issue');
    const git = (cwd, ...args) => {
      const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    assert.equal(spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]).status, 0);
    assert.equal(spawnSync('git', ['clone', '-q', origin, root]).status, 0);
    git(root, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
    git(root, 'config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git');
    git(root, 'config', 'user.name', 'test');
    git(root, 'config', 'user.email', 'test@example.invalid');
    git(root, 'config', 'commit.gpgsign', 'false');
    for (const file of [...conflicts, 'automatic']) writeFileSync(path.join(root, file), 'base\n');
    git(root, 'add', '--', ...conflicts, 'automatic');
    git(root, 'commit', '-qm', 'base');
    git(root, 'push', '-qu', 'origin', 'main');
    git(root, 'remote', 'set-head', 'origin', 'main');
    git(root, 'worktree', 'add', '-qb', 'feat/42-test', wt);
    mkdirSync(path.join(wt, '.issue'));
    for (const file of conflicts) writeFileSync(path.join(wt, file), 'ours\n');
    git(wt, 'commit', '-qam', 'ours');
    for (const file of [...conflicts, 'automatic']) writeFileSync(path.join(root, file), 'theirs\n');
    git(root, 'commit', '-qam', 'theirs');
    git(root, 'push', '-q', 'origin', 'main');
    const gitdir = git(wt, 'rev-parse', '--absolute-git-dir');
    const record = path.join(gitdir, 'samsara', 'merge-conflicts.json');
    const resolve = (...args) => {
      const result = spawnSync(process.execPath, [resolver, 'resolve', '--worktree', wt, ...args], { cwd: root, encoding: 'utf8' });
      assert.ok(result.stdout, result.stderr);
      return { status: result.status, output: JSON.parse(result.stdout) };
    };
    const start = () => {
      const result = resolve();
      assert.equal(result.status, 1, JSON.stringify(result.output));
      assert.equal(result.output.started, true);
      assert.equal(result.output.clean, false);
    };
    const edit = (file, cwd = wt) => {
      const result = spawnSync(process.execPath, [hook], {
        encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'Write', tool_input: { file_path: path.join(cwd, file), content: 'edit' } }),
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision : undefined;
    };
    const stage = (cwd, file) => {
      writeFileSync(path.join(cwd, file), 'resolved\n');
      git(cwd, 'add', '--', file);
    };
    return { parent, root, wt, git, record, resolve, start, edit, stage };
  };
  const scenario = async (name, run) => t.test(name, () => {
    const f = setup();
    try { run(f); } finally { rmSync(f.parent, { recursive: true, force: true }); }
  });

  for (const file of conflicts.slice(0, 3)) {
    await scenario(`R4b 특수 경로 stage 후 재편집 ${JSON.stringify(file)}`, f => {
      f.start();
      assert.notEqual(f.edit(file), 'deny');
      f.stage(f.wt, file);
      assert.notEqual(f.edit(file), 'deny');
      assert.equal(f.edit(`${file} `), 'deny');
      assert.equal(f.edit('automatic'), 'deny');
    });
  }
  await scenario('R4b 최초 충돌 경로라도 stage 삭제는 거부', f => {
    f.start();
    f.git(f.wt, 'rm', '-q', '--', 'deleted');
    assert.equal(f.edit('deleted'), 'deny');
  });
  for (const state of ['missing', 'malformed']) {
    await scenario(`R4c ${state} 기록으로 stage 후 재편집 거부`, f => {
      f.start();
      f.stage(f.wt, 'space name');
      if (state === 'missing') rmSync(f.record, { force: true });
      else {
        mkdirSync(path.dirname(f.record), { recursive: true });
        writeFileSync(f.record, '{invalid');
      }
      assert.equal(f.edit('space name'), 'deny');
    });
  }
  await scenario('R4c 같은 OID의 새 병합에는 이전 기록을 쓰지 않는다', f => {
    f.start();
    const originalRecord = readFileSync(f.record);
    const firstHead = f.git(f.wt, 'rev-parse', 'HEAD');
    const firstMergeHead = f.git(f.wt, 'rev-parse', 'MERGE_HEAD');
    f.git(f.wt, 'merge', '--abort');
    const again = spawnSync('git', ['-C', f.wt, 'merge', '--no-edit', 'origin/main'], { encoding: 'utf8' });
    assert.equal(again.status, 1, again.stderr);
    assert.equal(f.git(f.wt, 'rev-parse', 'HEAD'), firstHead);
    assert.equal(f.git(f.wt, 'rev-parse', 'MERGE_HEAD'), firstMergeHead);
    mkdirSync(path.dirname(f.record), { recursive: true });
    writeFileSync(f.record, originalRecord);
    f.stage(f.wt, 'space name');
    assert.equal(f.edit('space name'), 'deny');
  });
  await scenario('R4c 다른 linked worktree에는 기록을 복사해도 위임하지 않는다', f => {
    f.start();
    const linked = path.join(f.parent, 'other-issue');
    f.git(f.root, 'worktree', 'add', '-qb', 'feat/43-test', linked, 'feat/42-test');
    mkdirSync(path.join(linked, '.issue'));
    const merge = spawnSync('git', ['-C', linked, 'merge', '--no-edit', 'origin/main'], { encoding: 'utf8' });
    assert.equal(merge.status, 1, merge.stderr);
    assert.equal(f.git(linked, 'rev-parse', 'HEAD'), f.git(f.wt, 'rev-parse', 'HEAD'));
    assert.equal(f.git(linked, 'rev-parse', 'MERGE_HEAD'), f.git(f.wt, 'rev-parse', 'MERGE_HEAD'));
    const otherRecord = path.join(f.git(linked, 'rev-parse', '--absolute-git-dir'), 'samsara', 'merge-conflicts.json');
    mkdirSync(path.dirname(otherRecord), { recursive: true });
    writeFileSync(otherRecord, readFileSync(f.record));
    f.stage(linked, 'space name');
    assert.equal(f.edit('space name', linked), 'deny');
  });
  for (const side of ['HEAD', 'MERGE_HEAD']) {
    await scenario(`R4c ${side} OID 불일치 기록은 거부`, f => {
      f.start();
      readFileSync(f.record);
      f.stage(f.wt, 'space name');
      assert.notEqual(f.edit('space name'), 'deny');
      const base = f.git(f.wt, 'rev-parse', 'HEAD^');
      if (side === 'HEAD') f.git(f.wt, 'update-ref', 'HEAD', base);
      else writeFileSync(path.join(f.git(f.wt, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'), `${base}\n`);
      assert.equal(f.edit('space name'), 'deny');
    });
  }
  await scenario('R4c 브랜치가 달라지면 기록이 있어도 거부', f => {
    f.start();
    readFileSync(f.record);
    f.stage(f.wt, 'space name');
    f.git(f.wt, 'branch', 'feat/43-test');
    f.git(f.wt, 'symbolic-ref', 'HEAD', 'refs/heads/feat/43-test');
    assert.equal(f.edit('space name'), 'deny');
  });
  await scenario('R4c rebase 중에는 이전 병합 기록으로 위임하지 않는다', f => {
    f.start();
    const originalRecord = readFileSync(f.record);
    f.git(f.wt, 'merge', '--abort');
    mkdirSync(path.dirname(f.record), { recursive: true });
    writeFileSync(f.record, originalRecord);
    const rebase = spawnSync('git', ['-C', f.wt, 'rebase', 'origin/main'], { encoding: 'utf8' });
    assert.equal(rebase.status, 1, rebase.stderr);
    f.stage(f.wt, 'space name');
    assert.equal(f.edit('space name'), 'deny');
  });
  await scenario('R4c 수동 병합 종료 뒤에는 일반 gate가 필요하다', f => {
    f.start();
    for (const file of conflicts) f.stage(f.wt, file);
    f.git(f.wt, 'commit', '-qm', 'merge');
    assert.equal(f.edit('space name'), 'deny');
  });
  await scenario('R4b rerere 자동 해소는 운영자가 stage하기 전까지 미해소다', f => {
    f.git(f.wt, 'config', 'rerere.enabled', 'true');
    f.git(f.wt, 'config', 'rerere.autoupdate', 'true');
    const first = spawnSync('git', ['-C', f.wt, 'merge', '--no-edit', '--no-rerere-autoupdate', 'origin/main'], { encoding: 'utf8' });
    assert.equal(first.status, 1, first.stderr);
    for (const file of conflicts) writeFileSync(path.join(f.wt, file), 'resolved\n');
    f.git(f.wt, 'rerere');
    f.git(f.wt, 'merge', '--abort');
    f.start();
    assert.equal(readFileSync(path.join(f.wt, 'space name'), 'utf8'), 'resolved\n');
    assert.ok(f.git(f.wt, 'ls-files', '--unmerged', '-z', '--', 'space name').includes('space name'));
    assert.notEqual(f.edit('space name'), 'deny');
    f.stage(f.wt, 'space name');
    assert.notEqual(f.edit('space name'), 'deny');
  });
});
