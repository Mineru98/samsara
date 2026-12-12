import '../tests/isolate-git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { patchTargets } from './start-gate-patch.mjs';

// hook 은 사용자 설정(~/.issue/settings.json)의 provider 를 읽는다(#518). 개발자 설정과 무관하게 기본값(GitHub)으로 판정한다.
const testHome = mkdtempSync(path.join(tmpdir(), 'start-gate-home-'));
process.env.HOME = testHome;
process.on('exit', () => rmSync(testHome, { recursive: true, force: true }));

const hook = fileURLToPath(new URL('./start-gate.mjs', import.meta.url));
const config = JSON.parse(readFileSync(new URL('./hooks.json', import.meta.url), 'utf8'));

test('Codex 공백 규칙으로 일반 Unicode 경로를 비교한다', () => {
  const bom = String.fromCodePoint(0xFEFF);
  const nel = String.fromCodePoint(0x85);
  const patch = body => `*** Begin Patch\n${body}\n*** End Patch`;
  for (const action of ['Add', 'Delete', 'Update']) {
    const content = action === 'Add' ? '\n+내용' : action === 'Update' ? '\n@@\n-전\n+후' : '';
    assert.deepEqual(patchTargets(patch(`*** ${action} File: 문서${bom}${content}`)), [`문서${bom}`]);
    assert.deepEqual(patchTargets(patch(`*** ${action} File: 문서${nel}${content}`)), ['문서']);
  }
  assert.deepEqual(patchTargets(patch(`*** Update File: 원본${bom}\n*** Move to: 대상${bom}\n@@\n-전\n+후`)), [`원본${bom}`, `대상${bom}`]);
  assert.deepEqual(patchTargets(patch(`*** Update File: 원본${nel}\n*** Move to: 대상${nel}\n@@\n-전\n+후`)), ['원본', '대상']);
});

test('Codex apply_patch 공개 입력을 각 대상의 편집 정책으로 판정한다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'start-gate-codex-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/42-test', repo]).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git']).status, 0);
  mkdirSync(path.join(repo, '.issue'));
  mkdirSync(path.join(repo, 'src'));
  symlinkSync('../src', path.join(repo, '.issue', 'link'));
  const gates = path.join(repo, '.git', 'samsara', 'gates');
  mkdirSync(gates, { recursive: true });
  const record = path.join(gates, '42.json');
  const decide = (command, cwd = repo) => {
    const result = spawnSync(process.execPath, [hook], {
      encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd, tool_name: 'apply_patch', tool_input: { command } }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.permissionDecision : 'delegate';
  };
  const patch = (...hunks) => `*** Begin Patch\n${hunks.join('\n')}\n*** End Patch`;
  const update = file => `*** Update File: ${file}\n@@\n-observed\n+confirmed`;
  const add = file => `*** Add File: ${file}\n+content`;
  const del = file => `*** Delete File: ${file}`;
  const move = (from, to) => `*** Update File: ${from}\n*** Move to: ${to}\n@@\n-old\n+new`;
  await t.test('실제 관측 이벤트의 tool name이 matcher에 포함된다', () => {
    const entry = config.hooks.PreToolUse.find(item => item.hooks.some(h => h.command.includes('start-gate.mjs')));
    assert.match('apply_patch', new RegExp(entry.matcher));
  });
  const cases = [
    ['관측된 update', patch(update('probe.txt')), 'deny'],
    ['추가', patch(add('src/new')), 'deny'],
    ['삭제', patch(del('src/old')), 'deny'],
    ['issue 증거', patch(add('.issue/evidence')), 'delegate'],
    ['일반 Unicode 경로', patch(add('.issue/문서')), 'delegate'],
    ['Unicode 형식 문자가 끝에 있는 경로', patch(add('.issue/문서\uFEFF')), 'delegate'],
    ['Unicode 제어 공백이 끝에 있는 경로', patch(add('.issue/문서\u0085')), 'delegate'],
    ['Unicode 형식 문자가 끝에 있는 이동 경로', patch(move('.issue/원본', '.issue/문서\uFEFF')), 'delegate'],
    ['Unicode 형식 문자가 있는 본문', patch('*** Add File: .issue/문서\n+내용\uFEFF'), 'delegate'],
    ['Unicode 제어 공백이 있는 본문', patch('*** Add File: .issue/문서\n+내용\u0085'), 'delegate'],
    ['issue 빈 파일 추가', patch('*** Add File: .issue/empty'), 'delegate'],
    ['빈 파일 뒤 issue 파일', patch('*** Add File: .issue/empty', add('.issue/evidence')), 'delegate'],
    ['빈 파일 뒤 보호 대상', patch('*** Add File: .issue/empty', add('.git/samsara/gates/42.json')), 'deny'],
    ['issue 패치 끝 여러 줄바꿈', `${patch(add('.issue/evidence'))}\n\n`, 'delegate'],
    ['보호 대상 빈 파일 추가', patch('*** Add File: .git/samsara/gates/42.json'), 'deny'],
    ['종료 표식 없는 패치 끝 여러 줄바꿈', '*** Begin Patch\n*** Add File: .issue/a\n\n', 'deny'],
    ['issue 경유 symlink', patch(add('.issue/link/new')), 'deny'],
    ['헤더 끝 공백과 symlink', patch(add('.issue/link   ')), 'deny'],
    ['CRLF 패치', patch(update('probe.txt')).replaceAll('\n', '\r\n'), 'deny'],
    ['환경 식별자가 있는 issue 증거', patch('*** Environment ID: test', add('.issue/evidence')), 'delegate'],
    ['내용 없는 변경', patch('*** Update File: .issue/a'), 'deny'],
    ['이동 출발', patch(move('src/old', '.issue/new')), 'deny'],
    ['이동 도착', patch(move('.issue/old', 'src/new')), 'deny'],
    ['여러 파일 혼합', patch(add('.issue/evidence'), update('src/new')), 'deny'],
    ['issue 파일 여러 개', patch(add('.issue/a'), del('.issue/b')), 'delegate'],
    ['보호 기록', patch(add('.git/samsara/gates/42.json')), 'deny'],
    ['불완전 패치', '*** Begin Patch\n*** Update File: .issue/a\n@@\n-old\n+new', 'deny'],
    ['알 수 없는 헤더', patch(add('.issue/a'), '*** Unknown File: src/new'), 'deny'],
    ['경로 없는 헤더', patch('*** Add File: \n+content'), 'deny'],
  ];
  for (const [name, command, expected] of cases) await t.test(name, () => assert.equal(decide(command), expected));
  await t.test('ready 후 일반 대상은 위임하고 보호 대상은 거부한다', () => {
    writeFileSync(record, JSON.stringify({ schemaVersion: 2, command: 'gate', issue: 42, gate: 'ready', reasons: [], bypassed: [], warnings: [], blockers: [], checkedAt: '2026-01-01T00:00:00.000Z', target: { code: 'github.com/o/r', tracker: 'github:github.com/o/r' } }));
    assert.equal(decide(patch(update('probe.txt'))), 'delegate');
    assert.equal(decide(patch(move('.issue/old', '.git/samsara/gates/42.json'))), 'deny');
    assert.equal(decide('*** Begin Patch\n*** Update File: .issue/a'), 'deny');
    assert.equal(decide(patch(add('src/문서\uFEFF'))), 'delegate');
    assert.equal(decide(patch(add('src/문서\u0085'))), 'delegate');
    assert.equal(decide(patch(add('.git/samsara/gates/42.json\u0085'))), 'deny');
    assert.equal(decide(patch(add('.git/samsara/gates/42.json\uFEFF'))), 'deny');
    assert.equal(decide(patch(add('src/문서'))), 'delegate');
    assert.equal(decide(patch('*** Add File: src/문서\n+내용\uFEFF')), 'delegate');
  });
  await t.test('ready 후 일반 대상 빈 파일 추가', () => assert.equal(decide(patch('*** Add File: src/empty')), 'delegate'));
  await t.test('ready 후 일반 대상 패치 끝 여러 줄바꿈', () => assert.equal(decide(`${patch(update('probe.txt'))}\n\n`), 'delegate'));
  await t.test('ready 후 보호 대상 빈 파일과 미완성 패치는 거부한다', () => {
    assert.equal(decide(patch('*** Add File: .git/samsara/gates/42.json')), 'deny');
    assert.equal(decide('*** Begin Patch\n*** Add File: src/empty\n\n'), 'deny');
  });
  const unmanaged = path.join(root, 'unmanaged');
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'main', unmanaged]).status, 0);
  for (const cwd of [root, unmanaged]) {
    await t.test(`비관리 위치의 대상 불확정 패치는 거부한다 ${cwd}`, () => {
      assert.equal(decide(patch(add(path.join(repo, 'src/new')), '*** Unknown File: target'), cwd), 'deny');
      assert.equal(decide('*** Begin Patch\n*** Add File: ', cwd), 'deny');
      assert.equal(decide(patch(add('outside')), cwd), 'delegate');
    });
  }
  await t.test('저장소 밖 대상은 위임한다', () => assert.equal(decide(patch(add(path.join(root, 'outside')))), 'delegate'));
  await t.test('저장소 밖의 Unicode 경로는 위임한다', () => {
    assert.equal(decide(patch(add('문서\uFEFF')), root), 'delegate');
    assert.equal(decide(patch(add('문서\u0085')), root), 'delegate');
    assert.equal(decide(patch('*** Add File: 문서\n+내용\uFEFF'), root), 'delegate');
  });
});
