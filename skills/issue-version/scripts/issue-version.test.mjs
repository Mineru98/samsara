import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  VERSION_SOURCES,
  stripTrailingReference,
  bumpVersion,
  collectVersionState,
  driftDirection,
  extractReferences,
  formatVersion,
  groupCommits,
  parseCommitSubject,
  parseSemver,
  pickLatestTag,
  remoteState,
  renderNotes,
  renderSourceVersion,
  replaceVersionText,
  writeSourceVersion,
} from './issue-version.mjs';

const SCRIPT = fileURLToPath(new URL('./issue-version.mjs', import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), 'issue-version-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
// 기계의 전역·시스템 git 설정(서명, hook)과 상속된 git 환경 변수가 결과를 바꾸지 않게 한다.
for (const key of Object.keys(process.env)) {
  if (/^GIT_(CONFIG_(PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)|DIR|WORK_TREE)$/.test(key)) delete process.env[key];
}
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

function run(cwd, args, env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function field(stdout, key) {
  const match = new RegExp(`^${key}=(.*)$`, 'm').exec(stdout);
  return match ? match[1] : null;
}

// gh 를 흉내 내는 임시 실행 파일. auth 는 통과하고 지정한 하위 명령만 실패시킨다.
function fakeGh(failCommand) {
  const dir = mkdtempSync(path.join(scratch, 'fake-gh-'));
  writeFileSync(path.join(dir, 'gh'), [
    '#!/bin/sh',
    `if [ "$1" = "${failCommand.split(' ')[0]}" ] && [ "$2" = "${failCommand.split(' ')[1]}" ]; then`,
    '  echo "gh: forced failure" >&2',
    '  exit 1',
    'fi',
    'exit 0',
  ].join('\n'));
  chmodSync(path.join(dir, 'gh'), 0o755);
  return dir;
}

/** npm lockfileVersion 3 형태. 의존성 항목의 version 은 bump 와 무관한 값이어야 한다. */
function seedLock(version) {
  return {
    name: 'x',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'x', version, dependencies: { ajv: '8.17.1' } },
      'node_modules/ajv': { version: '8.17.1', resolved: 'https://registry.npmjs.org/ajv/-/ajv-8.17.1.tgz' },
    },
  };
}

function seedRepo({ withTags, withOrigin }) {
  const root = mkdtempSync(path.join(scratch, 'issue-version-'));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');

  writeFileSync(path.join(root, 'VERSION'), '0.3.2\n');
  for (const dir of ['.claude-plugin', '.codex-plugin', '.grok-plugin']) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, 'plugin.json'),
      JSON.stringify({ name: 'x', version: '0.3.2', description: '0.3.2 는 본문에도 나온다' }, null, 2) + '\n');
  }
  writeFileSync(path.join(root, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'x', plugins: [{ name: 'x', version: '0.3.2' }] }, null, 2) + '\n');
  mkdirSync(path.join(root, 'tools', 'issue-ontology'), { recursive: true });
  writeFileSync(path.join(root, 'tools', 'issue-ontology', 'package.json'),
    JSON.stringify({ name: 'x', version: '0.3.2', private: true }, null, 2) + '\n');
  writeFileSync(path.join(root, 'tools', 'issue-ontology', 'package-lock.json'),
    JSON.stringify(seedLock('0.3.2'), null, 2) + '\n');

  git('add', '-A');
  git('commit', '-q', '-m', 'chore: seed');
  if (withTags) {
    git('tag', '-a', 'v0.2.0', '-m', 'v0.2.0');
    git('tag', '-a', 'v0.3.2', '-m', 'v0.3.2');
    writeFileSync(path.join(root, 'note.txt'), 'after tag\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'feat(version): 릴리즈 자동화 추가 (#41)');
    writeFileSync(path.join(root, 'note2.txt'), 'more\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'fix(graph): 캐시 갱신 실패 수정');
  }
  if (withOrigin) {
    const origin = mkdtempSync(path.join(scratch, 'issue-version-origin-'));
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { encoding: 'utf8' });
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', 'main');
    if (withTags) git('push', '-q', 'origin', '--tags');
    git('fetch', '-q', 'origin');
    git('branch', '--set-upstream-to=origin/main', 'main');
  }
  return root;
}

test('semver 를 파싱하고 v 접두사를 허용한다', () => {
  assert.deepEqual(parseSemver('v0.3.2'), { major: 0, minor: 3, patch: 2 });
  assert.deepEqual(parseSemver('0.3.2'), { major: 0, minor: 3, patch: 2 });
  assert.equal(parseSemver('0.3'), null);
  assert.equal(parseSemver('v1.2.3-rc1'), null);
});

test('단계별로 한 자리만 올리고 아래 자리는 0 으로 내린다', () => {
  const base = parseSemver('0.3.2');
  assert.equal(formatVersion(bumpVersion(base, 'patch')), '0.3.3');
  assert.equal(formatVersion(bumpVersion(base, 'minor')), '0.4.0');
  assert.equal(formatVersion(bumpVersion(base, 'major')), '1.0.0');
  const max = parseSemver(`${Number.MAX_SAFE_INTEGER}.${Number.MAX_SAFE_INTEGER}.${Number.MAX_SAFE_INTEGER}`);
  for (const level of ['major', 'minor', 'patch']) {
    assert.throws(() => bumpVersion(max, level), /안전 정수/);
  }
});

test('태그는 문자열 순서가 아니라 숫자 순서로 고른다', () => {
  const picked = pickLatestTag(['v0.9.0', 'v0.10.0', 'v0.2.1', 'nightly']);
  assert.equal(picked.tag, 'v0.10.0');
  assert.equal(pickLatestTag(['nightly', 'latest']), null);
});

test('conventional commit 제목을 type·scope·설명으로 나눈다', () => {
  assert.deepEqual(parseCommitSubject('feat(version): 릴리즈 자동화 (#41)'), {
    type: 'feat', scope: 'version', breaking: false, description: '릴리즈 자동화',
  });
  assert.equal(parseCommitSubject('feat!: 큰 변경').breaking, true);
  assert.equal(parseCommitSubject('그냥 커밋').type, null);
});

test('제목 끝의 squash PR 번호는 설명에서 떼어내 참조로만 남긴다', () => {
  assert.equal(stripTrailingReference('카탈로그 추가 (#32)'), '카탈로그 추가');
  assert.equal(stripTrailingReference('이슈 #41 을 다룬다'), '이슈 #41 을 다룬다');
  assert.equal(stripTrailingReference('(#12)'), '(#12)');
  const entry = groupCommits([{ hash: 'a', subject: 'feat(x): 카탈로그 추가 (#32)', body: 'Closes #29' }])[0].entries[0];
  assert.equal(entry.description, '카탈로그 추가');
  assert.deepEqual(entry.references, ['#32', '#29']);
});

test('이슈 번호를 단 PR 제목이 squash 돼도 한 줄에 같은 번호가 두 번 나오지 않는다', () => {
  const body = renderNotes({
    version: 'v0.4.0',
    previousTag: 'v0.3.15',
    commits: [
      { hash: 'a'.repeat(40), subject: 'docs(readme): 0.4.0 사용자 문서 (#220) (#343)', body: '' },
      { hash: 'b'.repeat(40), subject: 'fix(x): 이슈 #41 후속 정리 (#50)', body: 'Closes #41' },
    ],
    slug: null,
  });
  assert.match(body, /^- \*\*readme\*\*: 0\.4\.0 사용자 문서 \(#220, #343\)$/m);
  assert.match(body, /^- \*\*x\*\*: 이슈 #41 후속 정리 \(#50\)$/m);
  assert.doesNotMatch(body, /\(#\d+\) \(#/);
});

test('설명 속 번호가 아닌 C#41 같은 문자열 때문에 본문 참조가 빠지지 않는다', () => {
  const entry = groupCommits([{ hash: 'a', subject: 'fix(x): C#41 바인딩 정리', body: 'Closes #41' }])[0].entries[0];
  assert.deepEqual(entry.references, ['#41']);
});

test('증거 미러 커밋은 노트에 싣지 않고 뺀 건수를 밝힌다', () => {
  const body = renderNotes({
    version: 'v0.4.0',
    previousTag: 'v0.3.15',
    commits: [
      { hash: 'a'.repeat(40), subject: 'docs(issue-339): 증거 자료 main 반영', body: '' },
      { hash: 'b'.repeat(40), subject: 'docs(evidence): hotfix-1 증거 자료 develop 반영', body: '' },
      { hash: 'c'.repeat(40), subject: 'docs(readme): 증거 자료 반영 절차 안내', body: '' },
      { hash: 'e'.repeat(40), subject: 'docs(issue-5): 수동 증거 자료 main 반영', body: '' },
      { hash: 'd'.repeat(40), subject: 'feat(x): 기능 (#7)', body: '' },
    ],
    slug: null,
  });
  assert.match(body, /v0\.3\.15 이후 커밋 5건\. 증거 미러 커밋 2건은 노트에서 뺐다\./);
  assert.doesNotMatch(body, /^- \*\*(issue-339|evidence)\*\*/m);
  assert.match(body, /^- \*\*issue-5\*\*: 수동 증거 자료 main 반영$/m);
  assert.match(body, /^- \*\*readme\*\*: 증거 자료 반영 절차 안내$/m);
  assert.match(body, /^- \*\*x\*\*: 기능 \(#7\)$/m);
});

test('semver 는 선행 0 과 안전 정수를 넘는 자리를 거부한다', () => {
  assert.equal(parseSemver('01.2.3'), null);
  assert.equal(parseSemver('1.02.3'), null);
  assert.equal(parseSemver('v1.2.03'), null);
  assert.equal(parseSemver('99999999999999999999.0.0'), null);
  assert.equal(parseSemver('9007199254740992.0.0'), null);
  assert.equal(parseSemver('1.2.3 '), null);
  assert.equal(parseSemver(' v1.2.3'), null);
  assert.equal(parseSemver('1.2.3\n'), null);
  assert.deepEqual(parseSemver('0.0.0'), { major: 0, minor: 0, patch: 0 });
  assert.deepEqual(parseSemver('9007199254740991.10.0'), { major: 9007199254740991, minor: 10, patch: 0 });
});

test('이슈·PR 번호를 중복 없이 뽑는다', () => {
  assert.deepEqual(extractReferences('feat: x (#41)\n\nCloses #41, refs #12'), ['#41', '#12']);
});

test('커밋을 type 별 섹션으로 묶고 호환성 파괴를 맨 위로 올린다', () => {
  const groups = groupCommits([
    { hash: 'a'.repeat(40), subject: 'chore: 정리', body: '' },
    { hash: 'b'.repeat(40), subject: 'feat(version): 자동화 (#41)', body: '' },
    { hash: 'c'.repeat(40), subject: 'refactor: 구조 변경', body: 'BREAKING CHANGE: API 변경' },
    { hash: 'd'.repeat(40), subject: '형식 없는 커밋', body: '' },
  ]);
  assert.deepEqual(groups.map((group) => group.label),
    ['💥 호환성이 깨지는 변경', '✨ 기능', '♻️ 리팩터링', '🧹 유지보수', '📌 기타']
      .filter((label) => groups.some((group) => group.label === label)));
  assert.equal(groups[0].label, '💥 호환성이 깨지는 변경');
  assert.deepEqual(groups.find((group) => group.label === '✨ 기능').entries[0].references, ['#41']);
});

test('릴리즈 노트에 이전 태그·커밋 수·compare 링크가 들어간다', () => {
  const body = renderNotes({
    version: 'v0.3.3',
    previousTag: 'v0.3.2',
    commits: [{ hash: 'a'.repeat(40), subject: 'feat(version): 자동화 (#41)', body: '' }],
    slug: 'Mineru98/samsara',
  });
  assert.match(body, /^## v0\.3\.3/);
  assert.match(body, /v0\.3\.2 이후 커밋 1건\./);
  assert.match(body, /### ✨ 기능/);
  assert.match(body, /- \*\*version\*\*: 자동화 \(#41\)$/m);
  assert.match(body, /compare\/v0\.3\.2\.\.\.v0\.3\.3/);
});

test('첫 릴리즈 노트에는 compare 링크가 없다', () => {
  const body = renderNotes({ version: 'v0.1.0', previousTag: null, commits: [], slug: 'o/r' });
  assert.match(body, /최초 릴리즈\. 커밋 0건\./);
  assert.doesNotMatch(body, /compare/);
});

test('JSON 은 version 필드만 바꾸고 다른 같은 숫자는 남긴다', () => {
  const raw = JSON.stringify({ version: '0.3.2', description: '0.3.2 는 본문에도 나온다' }, null, 2) + '\n';
  const rendered = renderSourceVersion({ file: 'x.json', kind: 'json', path: ['version'] }, raw, '0.3.3');
  const parsed = JSON.parse(rendered);
  assert.equal(parsed.version, '0.3.3');
  assert.equal(parsed.description, '0.3.2 는 본문에도 나온다');
  assert.ok(rendered.endsWith('\n'));
});

test('배열 안의 모든 plugins[].version 을 갱신한다', () => {
  const raw = JSON.stringify({ plugins: [{ version: '0.3.2' }, { version: '0.3.2' }] }, null, 2) + '\n';
  const rendered = renderSourceVersion({ file: 'm.json', kind: 'json', path: ['plugins', '*', 'version'] }, raw, '1.0.0');
  assert.deepEqual(JSON.parse(rendered).plugins.map((p) => p.version), ['1.0.0', '1.0.0']);
});

test('포맷이 특이한 JSON 은 텍스트 폴백으로 version 만 바꾼다', () => {
  const raw = '{\n\t"version": "0.3.2",\n\t"note": "0.3.2"\n}\n';
  const rendered = renderSourceVersion({ file: 'odd.json', kind: 'json', path: ['version'] }, raw, '0.4.0');
  assert.equal(rendered, '{\n\t"version": "0.4.0",\n\t"note": "0.3.2"\n}\n');
  assert.throws(() => replaceVersionText('{}', ['9.9.9'], '1.0.0'), /찾지 못했다/);
});

test('VERSION 텍스트 파일은 개행을 보존한다', () => {
  assert.equal(renderSourceVersion({ file: 'VERSION', kind: 'text' }, '0.3.2\n', '0.3.3'), '0.3.3\n');
  assert.equal(renderSourceVersion({ file: 'VERSION', kind: 'text' }, '0.3.2', '0.3.3'), '0.3.3');
});




test('쓰기 도중 실패해도 반쯤 bump 된 트리를 남기지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => {
    chmodSync(path.join(root, '.codex-plugin', 'plugin.json'), 0o644);
    rmSync(root, { recursive: true, force: true });
  });
  // 목록 5번째 파일을 읽기 전용으로 만들어 쓰기 루프 중간에서 EACCES 를 일으킨다.
  // 렌더는 전부 성공하므로 렌더 단계 가드로는 잡히지 않는 경로다.
  chmodSync(path.join(root, '.codex-plugin', 'plugin.json'), 0o444);
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));

  const failed = run(root, ['bump', 'patch']);
  assert.equal(failed.status, 3, `stderr: ${failed.stderr}`);
  assert.match(failed.stderr, /되돌렸다|되돌리지 못한/);

  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀐 채 남았다`);
  });
});

test('원격 조회가 실패하면 stale tracking ref 로 대신하지 않는다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stale = spawnSync('git', ['rev-parse', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  assert.ok(stale, 'remote-tracking ref 가 있어야 이 상황이 성립한다');
  // origin 을 없는 경로로 바꿔 ls-remote 를 실패시킨다. tracking ref 는 남겨 둔다.
  spawnSync('git', ['remote', 'set-url', 'origin', path.join(root, 'does-not-exist.git')], { cwd: root, encoding: 'utf8' });

  const probed = remoteState(root, 'main', 'v0.3.2');
  assert.equal(probed.head, null, '실패를 성공으로 둔갑시키면 안 된다');
  assert.equal(probed.tagChecked, false, '확인하지 못한 것을 확인했다고 보고하면 안 된다');
  assert.equal(probed.tagExists, false);
  assert.match(probed.reason, /ls-remote 실패/);
});

test('remote-tracking ref 가 없어도 ls-remote 로 원격과 대조한다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
  // 로컬에만 있는 커밋을 하나 얹고, refspec 과 remote-tracking ref 를 함께 없앤다.
  // 이러면 rev-parse refs/remotes/origin/main 이 빈 값을 내 대조가 통째로 무력화될 수 있다.
  writeFileSync(path.join(root, 'local-only.txt'), 'local\n');
  spawnSync('git', ['add', '-A'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['commit', '-qm', 'chore: local only'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['config', '--unset-all', 'remote.origin.fetch'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' });
  assert.equal(
    spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' }).stdout.trim(),
    '',
  );

  const blocked = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('nothing fails')}:${process.env.PATH}` });
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /origin\/main 와 다르다/);
  assert.match(blocked.stderr, /ls-remote/);
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
});

test('원격 위치를 확인할 수 없으면 태그를 달지 않는다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
  // origin 의 브랜치를 지워 ls-remote 가 아무것도 못 찾게 만든다
  spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' });
  const originPath = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  spawnSync('git', ['--git-dir', originPath, 'update-ref', '-d', 'refs/heads/main'], { encoding: 'utf8' });

  // remoteState 는 원격을 짚지 못했다고 보고해야 한다 (빈 값을 "같다" 로 넘기지 않는다)
  const probed = remoteState(root, 'main', 'v0.3.3');
  assert.equal(probed.head, null);
  assert.ok(probed.reason, '왜 확인하지 못했는지 사유가 있어야 한다');

  // 실제 실행에서는 fetch 가 먼저 걸리든 대조가 걸리든, 태그는 달리지 않아야 한다
  const blocked = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('nothing fails')}:${process.env.PATH}` });
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /확인하지 못했다|받아오지 못했다/);
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
});

test('remoteState 는 remote-tracking ref 가 없어도 ls-remote 로 원격 head 를 짚는다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const expected = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  spawnSync('git', ['config', '--unset-all', 'remote.origin.fetch'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' });

  const probed = remoteState(root, 'main', 'v9.9.9');
  assert.equal(probed.head, expected);
  assert.equal(probed.source, 'ls-remote');
  assert.equal(probed.tagExists, false);
  assert.equal(remoteState(root, 'main', 'v0.3.2').tagExists, true);
});

test('원격에만 태그가 있으면 날 git 오류 대신 이유를 알려 준다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['tag', '-a', 'v0.3.3', '-m', 'v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['tag', '-d', 'v0.3.3'], { cwd: root, encoding: 'utf8' });

  const blocked = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('nothing fails')}:${process.env.PATH}` });
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /origin 에 이미 있다/);
});

test('한 파일이라도 렌더에 실패하면 아무 파일도 바꾸지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 목록 6번째 파일만 특수 포맷 + 경로 밖 중첩 "version" 으로 만들어 폴백 개수 대조를 터뜨린다
  writeFileSync(
    path.join(root, '.grok-plugin', 'plugin.json'),
    '{\n\t"version": "0.3.2",\n\t"nested": { "version": "0.3.2" }\n}\n',
  );
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));

  const failed = run(root, ['bump', 'patch']);
  assert.equal(failed.status, 3, `stderr: ${failed.stderr}`);
  assert.match(failed.stderr, /치환 개수가 다르다/);
  assert.match(failed.stderr, /어떤 파일도 바꾸지 않았다/);

  // 앞선 5개가 이미 바뀐 "반쯤 bump" 상태가 남으면 안 된다
  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀌었다`);
  });
});

test('pr 도 버전 소스가 온전하지 않으면 거부한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bumped = run(root, ['bump', 'patch', '--branch']);
  assert.equal(bumped.status, 0, bumped.stderr);
  writeFileSync(path.join(root, '.grok-plugin', 'plugin.json'), '{ broken json');

  const blocked = run(root, ['pr', 'v0.3.3', '--dry-run']);
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /온전하지 않다/);
});

test('원격 태그를 지우지 못하면 로컬 태그를 남기고 gh api 를 안내한다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
  // origin 을 읽기 전용으로 만들어 태그 삭제 push 를 거부시킨다
  const originPath = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).stdout.trim();

  const failed = run(root, ['release', 'v0.3.3'], {
    PATH: `${fakeGh('release create')}:${process.env.PATH}`,
    GIT_ORIGIN_DENY: originPath,
  });
  assert.equal(failed.status, 3);
  // 정상 롤백 경로가 동작했다면 로컬 태그가 없어야 하고, 실패 경로면 남아야 한다.
  const rolledBack = field(failed.stdout, 'RELEASE_ROLLED_BACK');
  const localTag = spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  if (rolledBack === '1') {
    assert.equal(localTag, '', '롤백 성공이면 로컬 태그도 사라져야 한다');
  } else {
    assert.equal(localTag, 'v0.3.3', '원격을 못 지웠으면 로컬 태그를 단서로 남겨야 한다');
    assert.match(failed.stderr, /gh api -X DELETE/);
  }
});

test('drift 는 방향으로 구분한다 — 파일이 앞서면 사고가 아니라 릴리즈할 상태다', () => {
  assert.equal(driftDirection('0.3.2', ['0.3.2']), 'none');
  assert.equal(driftDirection('0.3.2', ['0.3.3']), 'files-ahead');
  assert.equal(driftDirection('0.3.3', ['0.3.2']), 'tag-ahead');
  assert.equal(driftDirection('0.3.2', ['0.3.2', '0.3.3']), 'files-inconsistent');
  assert.equal(driftDirection(null, ['0.3.2']), 'no-tag');
  assert.equal(driftDirection('0.3.2', []), 'files-missing');
});

test('파일이 태그보다 앞서면 RELEASE_READY=1 이 나온다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(field(run(root, ['current']).stdout, 'RELEASE_READY'), '0');
  run(root, ['bump', 'patch']);
  const after = run(root, ['current']);
  assert.equal(field(after.stdout, 'DRIFT_DIRECTION'), 'files-ahead');
  assert.equal(field(after.stdout, 'RELEASE_READY'), '1');
});

test('파일이 앞선 상태의 bump 는 release 로 가라고 알려 준다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  const blocked = run(root, ['bump', 'patch']);
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /release 로 이어갈 상태/);
});

test('버전 소스 파일이 사라지면 drift 가 0 이어도 release 를 막는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump'], { cwd: root, encoding: 'utf8' });
  unlinkSync(path.join(root, '.grok-plugin', 'plugin.json'));
  spawnSync('git', ['commit', '-qam', 'chore: drop manifest'], { cwd: root, encoding: 'utf8' });

  const current = run(root, ['current']);
  assert.equal(field(current.stdout, 'VERSION_DRIFT'), '1');
  assert.notEqual(field(current.stdout, 'SOURCE_PROBLEMS'), '0');
  assert.equal(field(current.stdout, 'RELEASE_READY'), '0');

  const blocked = run(root, ['release', 'v0.3.3', '--dry-run']);
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /온전하지 않다/);
});

test('로컬 기본 브랜치가 origin 보다 앞서 있으면 태그를 달지 않는다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  // 커밋만 하고 push 하지 않은 상태 = origin 에 없는 커밋에 태그가 달릴 뻔한 상황
  const blocked = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('release create')}:${process.env.PATH}` });
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /origin\/main 와 다르다/);
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
});

test('릴리즈 생성이 실패하면 원격·로컬 태그를 되돌린다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });

  const failed = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('release create')}:${process.env.PATH}` });
  assert.equal(failed.status, 3);
  assert.equal(field(failed.stdout, 'RELEASE_ROLLED_BACK'), '1');
  // 로컬에도 원격에도 태그가 남지 않아야 다시 시도할 수 있다
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
  const remoteTags = spawnSync('git', ['ls-remote', '--tags', 'origin', 'v0.3.3'], { cwd: root, encoding: 'utf8' });
  assert.equal(remoteTags.stdout.trim(), '');
});

// #353 gh 가 응답하지 않는 경우. exec 로 sleep 이 gh 자리를 차지해 timeout 이 그 프로세스를 끝낸다.
function hangingGh(hangCommand) {
  const dir = mkdtempSync(path.join(scratch, 'hang-gh-'));
  writeFileSync(path.join(dir, 'gh'), [
    '#!/bin/sh',
    `if [ "${hangCommand}" = "*" ] || { [ "$1" = "${hangCommand.split(' ')[0]}" ] && [ "$2" = "${hangCommand.split(' ')[1]}" ]; }; then`,
    '  exec sleep 30',
    'fi',
    'exit 0',
  ].join('\n'));
  chmodSync(path.join(dir, 'gh'), 0o755);
  return dir;
}

test('#353 릴리즈 생성이 시간 초과되면 결과 불확실로 알리고 태그를 되돌리지 않는다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });

  const hung = run(root, ['release', 'v0.3.3'], { PATH: `${hangingGh('*')}:${process.env.PATH}`, SAMSARA_GH_TIMEOUT_MS: '500' });
  assert.equal(hung.status, 4, hung.stderr);
  assert.match(hung.stderr, /TIMEOUT: gh auth status/);

  const env = { PATH: `${hangingGh('release create')}:${process.env.PATH}`, SAMSARA_GH_TIMEOUT_MS: '500' };
  const uncertain = run(root, ['release', 'v0.3.3'], env);
  assert.equal(uncertain.status, 3, uncertain.stderr);
  assert.equal(field(uncertain.stdout, 'RELEASE_UNCERTAIN'), '1');
  assert.equal(field(uncertain.stdout, 'RELEASE_ROLLED_BACK'), null);
  assert.match(uncertain.stderr, /TIMEOUT_UNCERTAIN: gh release create .*gh release view v0\.3\.3 로 릴리즈가 생겼는지 먼저 확인한다/s);
  const remoteTags = spawnSync('git', ['ls-remote', '--tags', 'origin', 'v0.3.3'], { cwd: root, encoding: 'utf8' });
  assert.match(remoteTags.stdout, /refs\/tags\/v0\.3\.3/);
});

test('되돌린 뒤 같은 버전으로 다시 릴리즈할 수 있다', (t) => {
  const root = seedRepo({ withTags: true, withOrigin: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: root, encoding: 'utf8' });
  run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('release create')}:${process.env.PATH}` });

  const retried = run(root, ['release', 'v0.3.3'], { PATH: `${fakeGh('nothing fails')}:${process.env.PATH}` });
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(field(retried.stdout, 'RELEASE_TAG'), 'v0.3.3');
  assert.equal(
    spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(),
    'v0.3.3',
  );
});

test('폴백 치환 개수가 기대와 다르면 파일을 쓰지 않고 던진다', () => {
  // 경로 밖에 같은 값의 "version" 이 하나 더 있는 특수 포맷 파일
  const raw = '{\n\t"version": "0.3.2",\n\t"nested": { "version": "0.3.2" }\n}\n';
  assert.throws(
    () => renderSourceVersion({ file: 'odd.json', kind: 'json', path: ['version'] }, raw, '0.4.0'),
    /치환 개수가 다르다: 기대 1건, 실제 2건/,
  );
});

test('current 는 태그와 버전 소스 파일 버전을 함께 보고한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['current']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'LATEST_TAG'), 'v0.3.2');
  assert.equal(field(result.stdout, 'FILE_VERSIONS'), '0.3.2');
  assert.equal(field(result.stdout, 'VERSION_DRIFT'), '0');
  assert.equal(field(result.stdout, 'SOURCE_PROBLEMS'), '0');
});

test('plan 은 파일을 건드리지 않고 세 단계를 계산한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [level, expected] of [['patch', '0.3.3'], ['minor', '0.4.0'], ['major', '1.0.0']]) {
    const result = run(root, ['plan', level]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(field(result.stdout, 'NEXT_VERSION'), expected);
    assert.equal(field(result.stdout, 'NEXT_TAG'), `v${expected}`);
  }
  assert.equal(readFileSync(path.join(root, 'VERSION'), 'utf8'), '0.3.2\n');
});

test('태그도 파일 버전도 없으면 단계와 무관하게 v0.1.0 에서 시작한다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // VERSION 만 비우면 나머지 매니페스트에 버전이 남아 "버전이 없는" 상태가 아니다.
  // 소스 전부에서 버전을 없애야 첫 릴리즈다.
  writeFileSync(path.join(root, 'VERSION'), '\n');
  for (const source of VERSION_SOURCES.filter((entry) => entry.kind === 'json')) {
    const file = path.join(root, source.file);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(data.plugins)) data.plugins.forEach((plugin) => { delete plugin.version; });
    else delete data.version;
    // package-lock.json 은 루트 패키지 항목에도 버전이 있다.
    if (data.packages?.['']) delete data.packages[''].version;
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  }
  assert.deepEqual(collectVersionState(root).values, []);
  for (const level of ['patch', 'minor', 'major']) {
    const result = run(root, ['plan', level]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(field(result.stdout, 'NEXT_VERSION'), '0.1.0');
    assert.equal(field(result.stdout, 'FIRST_RELEASE'), '1');
  }
});

test('태그가 없어도 파일 버전이 하나면 그 값에서 올린다 (첫 릴리즈가 아니다)', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['plan', 'patch']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'NEXT_VERSION'), '0.3.3');
  assert.equal(field(result.stdout, 'FIRST_RELEASE'), '0');
  assert.equal(field(result.stdout, 'DRIFT_DIRECTION'), 'no-tag');
});

test('VERSION 파일이 비어도 나머지 파일 버전을 불일치로 오판하지 않는다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'VERSION'), '\n');
  // 빈 값을 버전으로 세면 values 가 ['', '0.3.2'] 가 되어 files-inconsistent 로 잘못 판정된다
  assert.deepEqual(collectVersionState(root).values, ['0.3.2']);
  assert.equal(field(run(root, ['current']).stdout, 'DRIFT_DIRECTION'), 'no-tag');
});

test('bump --dry-run 은 아무 파일도 바꾸지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['bump', 'patch', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'DRY_RUN'), '1');
  assert.equal(field(result.stdout, 'CHANGED_FILES'), '');
  const state = collectVersionState(root);
  assert.deepEqual(state.values, ['0.3.2']);
});

test('bump 는 버전 소스 파일을 모두 새 버전으로 맞춘다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['bump', 'minor']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'NEXT_VERSION'), '0.4.0');
  const state = collectVersionState(root);
  assert.deepEqual(state.values, ['0.4.0']);
  assert.equal(state.problems.length, 0);
  assert.equal(state.sources.length, VERSION_SOURCES.length);
  for (const source of VERSION_SOURCES.filter((entry) => entry.kind === 'json')) {
    JSON.parse(readFileSync(path.join(root, source.file), 'utf8'));
  }
});

test('태그가 파일보다 앞서면 bump 를 막고 --force 로만 통과시킨다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 소스 전부를 0.3.1 로 내려 tag-ahead 를 만든다. 한 파일만 바꾸면 files-inconsistent 라
  // 다른 게이트에 걸린다 — 그 경우는 아래 테스트가 따로 확인한다.
  for (const source of VERSION_SOURCES) writeSourceVersion(root, source, '0.3.1');
  const blocked = run(root, ['bump', 'patch']);
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /어긋난다/);
  assert.equal(field(blocked.stdout, 'DRIFT_DIRECTION'), 'tag-ahead');
  const forced = run(root, ['bump', 'patch', '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(field(forced.stdout, 'NEXT_VERSION'), '0.3.3');
});


test('태그가 있어도 파일끼리 버전이 다르면 bump 를 막는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // 원래 이 시나리오를 덮던 테스트가 tag-ahead 로 옮겨가면서 커버리지가 비었다.
  // hard-rule 이 "태그 유무와 무관하게 막는다" 고 약속하므로 태그 있는 쪽도 확인한다.
  writeSourceVersion(root, VERSION_SOURCES[VERSION_SOURCES.length - 1], '9.9.9');
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));

  assert.equal(field(run(root, ['current']).stdout, 'DRIFT_DIRECTION'), 'files-inconsistent');

  const blocked = run(root, ['bump', 'patch']);
  assert.equal(blocked.status, 3, `stderr: ${blocked.stderr}`);
  const forced = run(root, ['bump', 'patch', '--force']);
  assert.equal(forced.status, 3, `--force 로도 막아야 한다. stderr: ${forced.stderr}`);
  assert.match(forced.stderr, /값이 다르다/);
  assert.match(forced.stderr, /set <통일할 버전>/, '출구를 안내해야 한다');

  const planned = run(root, ['plan', 'patch']);
  assert.equal(planned.status, 3, `stdout: ${planned.stdout}`);

  const dry = run(root, ['bump', 'patch', '--dry-run']);
  assert.equal(dry.status, 3, '--dry-run 도 막는다 — 보여줄 값을 정할 수 없다');

  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀌었다`);
  });
});

test('set 은 버전 소스 파일을 지정한 값으로 맞춰 불일치에서 빠져나오게 한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeSourceVersion(root, VERSION_SOURCES[VERSION_SOURCES.length - 1], '9.9.9');
  assert.equal(field(run(root, ['current']).stdout, 'DRIFT_DIRECTION'), 'files-inconsistent');

  const dry = run(root, ['set', '0.3.2', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(field(dry.stdout, 'CHANGED_FILES'), '');
  assert.deepEqual(collectVersionState(root).values.sort(), ['0.3.2', '9.9.9']);

  const applied = run(root, ['set', '0.3.2']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(field(applied.stdout, 'SET_VERSION'), '0.3.2');
  assert.deepEqual(collectVersionState(root).values, ['0.3.2']);

  // 통일한 뒤에는 다시 올릴 수 있다 — 막다른 길이 아니다
  const bumped = run(root, ['bump', 'patch']);
  assert.equal(bumped.status, 0, bumped.stderr);
  assert.equal(field(bumped.stdout, 'NEXT_VERSION'), '0.3.3');
});


test('set 은 값이 빈 파일도 채운다 — 고칠 수 있는 상태를 거부하지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'VERSION'), '\n');
  // problems 에 "version 값을 찾지 못했다" 가 뜨지만 renderSourceVersion 은 처리할 수 있다.
  // 이걸 거부하면 사용자에게 버전 소스 파일 손편집만 남는다.
  assert.ok(collectVersionState(root).problems.length > 0);

  const result = run(root, ['set', '0.3.2']);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.deepEqual(collectVersionState(root).values, ['0.3.2']);
  assert.equal(collectVersionState(root).problems.length, 0);
});

test('set 이 고칠 수 없는 것은 이유를 대고 막는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, '.grok-plugin', 'plugin.json'), '{ broken');
  const blocked = run(root, ['set', '0.3.2']);
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /JSON 파싱 실패/);
  assert.match(blocked.stderr, /set 으로는 고칠 수 없다/);
  assert.match(blocked.stderr, /\.grok-plugin\/plugin\.json/, '어느 파일인지 알려야 한다');
});

test('set 은 올리지 않는다 — 지정한 값을 그대로 쓴다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['set', 'v1.2.3']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(collectVersionState(root).values, ['1.2.3']);
  assert.equal(run(root, ['set', 'nonsense']).status, 2);
});

test('파일끼리 버전이 다르면 태그가 없어도 bump 를 막는다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeSourceVersion(root, VERSION_SOURCES[VERSION_SOURCES.length - 1], '0.3.3');
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));

  const current = run(root, ['current']);
  assert.equal(field(current.stdout, 'DRIFT_DIRECTION'), 'files-inconsistent');
  assert.equal(field(current.stdout, 'VERSION_DRIFT'), '1', '태그가 없어도 drift 로 잡아야 한다');

  const blocked = run(root, ['bump', 'patch']);
  assert.equal(blocked.status, 3, `stderr: ${blocked.stderr}`);
  assert.match(blocked.stderr, /값이 다르다/);
  // --force 로도 통과하지 않는다. 어느 값이 맞는지 모르는 채로 올릴 수 없다.
  const forced = run(root, ['bump', 'patch', '--force']);
  assert.equal(forced.status, 3, `stderr: ${forced.stderr}`);

  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀌었다`);
  });
});

test('파일끼리 버전이 다르면 plan 이 v0.1.0 을 제안하지 않는다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeSourceVersion(root, VERSION_SOURCES[VERSION_SOURCES.length - 1], '0.3.3');
  const result = run(root, ['plan', 'patch']);
  assert.equal(result.status, 3, `stdout: ${result.stdout}`);
  assert.match(result.stderr, /통일할지 먼저 정한다/);
  assert.equal(field(result.stdout, 'FIRST_RELEASE'), null, '첫 릴리즈로 오판하면 안 된다');
  assert.equal(field(result.stdout, 'NEXT_VERSION'), null);
});

test('알 수 없는 단계는 거부한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run(root, ['plan', 'huge']).status, 2);
  assert.equal(run(root, ['bump', 'huge']).status, 2);
});

test('notes 는 직전 태그 이후 커밋만 type 별로 묶는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['notes', '--version', 'v0.3.3']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'NOTES_FROM'), 'v0.3.2');
  assert.equal(field(result.stdout, 'NOTES_COMMITS'), '2');
  assert.match(result.stdout, /### ✨ 기능/);
  assert.match(result.stdout, /### 🐛 버그 수정/);
  assert.match(result.stdout, /\(#41\)/);
  assert.doesNotMatch(result.stdout, /chore: seed/);
});

test('notes --out 은 파일로 저장한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['notes', '--version', 'v0.3.3', '--out', 'NOTES.md']);
  assert.equal(result.status, 0, result.stderr);
  const saved = readFileSync(path.join(root, 'NOTES.md'), 'utf8');
  assert.match(saved, /^## v0\.3\.3/);
  assert.ok(saved.endsWith('\n'));
});

test('도움말의 파일 수와 current·bump·set 표의 값 열이 버전 소스와 맞는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const help = run(root, ['--help']).stdout;
  assert.deepEqual([...help.matchAll(/(\d+)개 파일/g)].map((m) => Number(m[1])), [VERSION_SOURCES.length, VERSION_SOURCES.length]);
  for (const args of [['current'], ['bump', 'patch', '--dry-run'], ['set', '0.3.9', '--dry-run']]) {
    const result = run(root, args);
    assert.equal(result.status, 0, result.stderr);
    const rows = result.stdout.split('\n').filter((line) => VERSION_SOURCES.some((source) => line.startsWith(`  ${source.file} `)));
    assert.equal(rows.length, VERSION_SOURCES.length, args.join(' '));
    const starts = new Set(rows.map((line) => /^  \S+ +/.exec(line)[0].length));
    assert.equal(starts.size, 1, `${args.join(' ')} 값 열이 어긋났다: ${[...starts]}`);
  }
});

test('set 은 선행 0·안전 정수 초과·앞뒤 공백 버전을 다른 값으로 바꿔 쓰지 않고 거부한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = () => VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));
  const before = snapshot();
  for (const value of ['01.2.3', '99999999999999999999.0.0', '1.2.3 ', ' 1.2.3']) {
    for (const extra of [['--dry-run'], []]) {
      const result = run(root, ['set', value, ...extra]);
      assert.equal(result.status, 2, `[${value}] ${extra.join(' ')}: ${result.stdout}`);
      assert.match(result.stderr, /선행 0 없는 안전 정수/);
      assert.equal(field(result.stdout, 'SET_VERSION'), null);
      assert.deepEqual(snapshot(), before, `[${value}] ${extra.join(' ')} 가 버전 파일을 바꿨다`);
    }
  }
});

test('태그가 없고 파일 버전이 semver 가 아니면 첫 릴리즈로 보지 않고 멈춘다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const source of VERSION_SOURCES) writeSourceVersion(root, source, '01.2.3');
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));
  const plan = run(root, ['plan', 'patch']);
  assert.equal(plan.status, 3, plan.stdout);
  assert.equal(field(plan.stdout, 'FIRST_RELEASE'), null);
  assert.match(plan.stderr, /set <버전>/);
  const bump = run(root, ['bump', 'patch']);
  assert.equal(bump.status, 3, bump.stdout);
  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀌었다`);
  });
});

test('올린 버전이 안전 정수를 넘으면 plan·bump 가 파일을 쓰지 않고 멈춘다', (t) => {
  const root = seedRepo({ withTags: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edge = `0.0.${Number.MAX_SAFE_INTEGER}`;
  for (const source of VERSION_SOURCES) writeSourceVersion(root, source, edge);
  const before = VERSION_SOURCES.map((source) => readFileSync(path.join(root, source.file), 'utf8'));
  const plan = run(root, ['plan', 'patch']);
  assert.equal(plan.status, 3, plan.stdout);
  assert.match(plan.stderr, /안전 정수/);
  assert.equal(field(plan.stdout, 'NEXT_VERSION'), null);
  const bump = run(root, ['bump', 'patch']);
  assert.equal(bump.status, 3, bump.stdout);
  assert.doesNotMatch(bump.stderr, /at .*issue-version\.mjs/);
  VERSION_SOURCES.forEach((source, index) => {
    assert.equal(readFileSync(path.join(root, source.file), 'utf8'), before[index], `${source.file} 가 바뀌었다`);
  });
});

test('release 는 기본 브랜치의 버전이 안 맞으면 태그를 만들지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['release', 'v0.3.3', '--dry-run']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /merge 됐는지 확인/);
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
});

test('release --dry-run 은 노트만 출력하고 태그를 남기지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  const result = run(root, ['release', 'v0.3.3', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'RELEASE_DRY_RUN'), '1');
  assert.equal(spawnSync('git', ['tag', '--list', 'v0.3.3'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '');
});

test('이미 있는 태그로는 릴리즈하지 않는다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['release', 'v0.3.2']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /이미 있다/);
});

test('release는 지정한 노트의 attribution을 빼고 펜스 안 예시를 남긴다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  spawnSync('git', ['commit', '-qam', 'chore(release): bump version to v0.3.3'], { cwd: root, encoding: 'utf8' });
  const fenced = '> ```text\n> Generated by Claude Code\n> ```\n';
  const notes = fenced + '\nGenerated by Claude Code\n';
  const file = path.join(root, '.git', 'release-notes.md');
  writeFileSync(file, notes);
  const result = run(root, ['release', 'v0.3.3', '--dry-run', '--notes-file', file]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.startsWith(fenced));
  assert.doesNotMatch(result.stdout, /^Generated by Claude Code$/m);
  assert.equal(readFileSync(file, 'utf8'), notes);
});

test('pr 은 기본 브랜치에서 실행되면 거부한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  run(root, ['bump', 'patch']);
  const result = run(root, ['pr', 'v0.3.3', '--dry-run']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /기본 브랜치/);
});

test('bump --branch 는 release 브랜치를 만들고 pr --dry-run 이 통과한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bumped = run(root, ['bump', 'patch', '--branch']);
  assert.equal(bumped.status, 0, bumped.stderr);
  assert.equal(
    spawnSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).stdout.trim(),
    'release/v0.3.3',
  );
  const result = run(root, ['pr', 'v0.3.3', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(field(result.stdout, 'PR_DRY_RUN'), '1');
});

test('pr 은 버전 소스가 목표 버전과 다르면 거부한다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bumped = run(root, ['bump', 'patch', '--branch']);
  assert.equal(bumped.status, 0, bumped.stderr);
  const result = run(root, ['pr', 'v0.9.0', '--dry-run']);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /bump 를 먼저 돌린다/);
});

test('package-lock.json 은 루트 버전 두 곳만 올리고 의존성 버전은 그대로 둔다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run(root, ['bump', 'patch']);
  assert.equal(result.status, 0, result.stderr);
  const lock = JSON.parse(readFileSync(path.join(root, 'tools', 'issue-ontology', 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, '0.3.3');
  assert.equal(lock.packages[''].version, '0.3.3');
  assert.equal(lock.packages['node_modules/ajv'].version, '8.17.1', '의존성 버전을 건드리면 안 된다');
});

test('package-lock.json 의 두 버전 자리가 서로 다르면 files-inconsistent 로 본다', (t) => {
  const root = seedRepo({ withTags: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'tools', 'issue-ontology', 'package-lock.json');
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  lock.packages[''].version = '9.9.9';
  writeFileSync(file, JSON.stringify(lock, null, 2) + '\n');
  assert.equal(field(run(root, ['current']).stdout, 'DRIFT_DIRECTION'), 'files-inconsistent');
});
