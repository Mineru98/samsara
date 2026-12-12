import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { declaredRelations, dependencyCheck, detectCurrentVersion, ensureVersionLabel, natureLabels, parseSemver, versionLabelFor } from './issue-create.mjs';
import { bodyErrors } from './issue-body.mjs';

const draft = ['## 배경', '기존 문제', '## 요구사항', '수정한다', '## 현재 동작 / 기대 동작', '오류 / 성공',
  '## 재현 조건', 'CLI 실행', '## 완료 기준', '- [ ] 테스트 통과', '## 선행 이슈', '없음', '## 후행 이슈', '없음'].join('\n');
const SCRIPT = fileURLToPath(new URL('./issue-create.mjs', import.meta.url));

// 테스트에서 명시한 대상만 자식 프로세스에 전달한다.
delete process.env.GH_REPO;
delete process.env.GH_HOST;

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** 커밋 하나짜리 저장소. files 는 { 경로: 내용 }, tags 는 그 커밋에 달 태그. */
function fixture(t, { files = {}, tags = [] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-create-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  sh(dir, 'git', ['init', '-q']);
  sh(dir, 'git', ['remote', 'add', 'origin', 'https://github.com/local/proj.git']);
  writeFileSync(path.join(dir, 'README.md'), 'x\n');
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), content);
  sh(dir, 'git', ['add', '-A']);
  sh(dir, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']);
  for (const tag of tags) sh(dir, 'git', ['tag', tag]);
  return dir;
}

function modeIn(t, cwd, { user, repo } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'issue-create-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [dir, settings] of [[home, user], [cwd, repo]]) {
    if (!settings) continue;
    mkdirSync(path.join(dir, '.issue'), { recursive: true });
    writeFileSync(path.join(dir, '.issue', 'settings.json'), JSON.stringify(settings));
  }
  const r = spawnSync(process.execPath, [SCRIPT, 'mode'], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout, err: r.stderr };
}

test('mode 는 저장소 설정의 issue.createMode 를 사용자 설정보다 먼저 본다', (t) => {
  const dir = fixture(t);
  assert.match(modeIn(t, dir).out, /MODE=issue-first\nMODE_SOURCE=default/);
  assert.match(modeIn(t, dir, { user: { issue: { createMode: 'direct' } } }).out, /MODE=direct\nMODE_SOURCE=user/);
  assert.match(modeIn(t, dir, { user: { issue: { createMode: 'issue-first' } }, repo: { issue: { createMode: 'direct' } } }).out, /MODE=direct\nMODE_SOURCE=repo/);
});

test('mode 는 허용되지 않는 issue.createMode 를 경고하고 issue-first 로 동작한다', (t) => {
  const r = modeIn(t, fixture(t), { user: { issue: { createMode: 'issue_first' } } });
  assert.match(r.out, /MODE=issue-first\nMODE_SOURCE=invalid\nINVALID_MODE=1/);
  assert.match(r.err, /SETTINGS_INVALID.*issue\.createMode.*issue-first 로 동작한다/);
});

test('parseSemver 는 v 접두와 세 자리 숫자만 받는다', () => {
  assert.deepEqual(parseSemver('v0.3.8'), [0, 3, 8]);
  assert.deepEqual(parseSemver('1.20.3\n'), [1, 20, 3]);
  assert.equal(parseSemver('0.4.0-alpha'), null);
  assert.equal(parseSemver('latest'), null);
});

test('versionLabelFor 는 기본이 패치 올림이다', () => {
  assert.equal(versionLabelFor('0.3.8'), 'version:0.3.9');
  assert.equal(versionLabelFor('0.3.9', 'patch'), 'version:0.3.10');
  assert.equal(versionLabelFor('0.3.8', 'minor'), 'version:0.4.0');
  assert.equal(versionLabelFor('0.3.8', 'major'), 'version:1.0.0');
  assert.equal(versionLabelFor('0.3.8', 'huge'), null);
  assert.equal(versionLabelFor('not-a-version'), null);
});

test('natureLabels 는 status 와 version 라벨을 성격 라벨로 세지 않는다', () => {
  assert.deepEqual(natureLabels(['bug', 'status:open', 'version:0.3.9']), ['bug']);
  assert.deepEqual(natureLabels(['version:0.3.9']), []);
});

test('detectCurrentVersion 은 태그와 버전 파일 중 높은 값을 고른다', (t) => {
  const tagOnly = fixture(t, { tags: ['v0.3.7', 'v0.3.8', 'v0.4.0-alpha'] });
  assert.deepEqual(detectCurrentVersion(tagOnly), { version: '0.3.8', source: 'tag v0.3.8' });

  const fileAhead = fixture(t, { files: { VERSION: '0.3.9\n' }, tags: ['v0.3.8'] });
  assert.deepEqual(detectCurrentVersion(fileAhead), { version: '0.3.9', source: 'VERSION' });

  const pkg = fixture(t, { files: { 'package.json': '{"name":"x","version":"2.1.0"}\n' } });
  assert.deepEqual(detectCurrentVersion(pkg), { version: '2.1.0', source: 'package.json' });
});

test('버전 소스가 없는 저장소는 버전 라벨을 붙이지 않는다', (t) => {
  const repo = fixture(t);
  assert.equal(detectCurrentVersion(repo), null);
  const r = sh(repo, 'node', [SCRIPT, 'version-label']);
  assert.equal(r.code, 0);
  assert.match(r.out, /^VERSIONED=0$/m);
});

test('version-label 은 패치를 기본으로, 마이너를 후보로 출력한다', (t) => {
  const repo = fixture(t, { tags: ['v0.3.8'] });
  const r = sh(repo, 'node', [SCRIPT, 'version-label']);
  assert.match(r.out, /^CURRENT_VERSION=0\.3\.8$/m);
  assert.match(r.out, /^VERSION_LABEL=version:0\.3\.9$/m);
  assert.match(r.out, /^MINOR_LABEL=version:0\.4\.0$/m);
  assert.doesNotMatch(r.out, /1\.0\.0/);
  assert.match(sh(repo, 'node', [SCRIPT, 'version-label', '--bump', 'major']).out, /^VERSION_LABEL=version:1\.0\.0$/m);
  assert.equal(sh(repo, 'node', [SCRIPT, 'version-label', '--bump', 'huge']).code, 2);
});

test('create --dry-run 은 버전 라벨을 붙이고, 버전 라벨만으로는 성격 라벨 게이트를 못 넘는다', (t) => {
  const repo = fixture(t, { files: { 'body.md': draft }, tags: ['v0.3.8'] });
  const base = [SCRIPT, 'create', '--no-parent', '--dry-run', '--title', 't', '--body-file', 'body.md', '--skip-duplicate-review'];

  const patch = sh(repo, 'node', [...base, '--label', 'bug']);
  assert.equal(patch.code, 0, patch.err);
  assert.match(patch.out, /--label bug --label status:open --label version:0\.3\.9/);

  assert.match(sh(repo, 'node', [...base, '--label', 'bug', '--bump', 'minor']).out, /^VERSION_LABEL=version:0\.4\.0$/m);
  assert.match(sh(repo, 'node', [...base, '--label', 'bug', '--label', 'version:2.0.0']).out, /^VERSION_LABEL=version:2\.0\.0$/m);
  assert.match(sh(repo, 'node', [...base, '--label', 'bug', '--no-version']).out, /^VERSION_LABEL=$/m);

  assert.equal(sh(repo, 'node', [...base, '--label', 'version:0.3.9']).code, 2);
});

test('detectCurrentVersion 은 HEAD 에서 닿지 않는 태그와 패키지 테이블 밖의 version 을 쓰지 않는다', (t) => {
  const repo = fixture(t, { tags: ['v0.3.8'] });
  sh(repo, 'git', ['checkout', '-q', '-b', 'next']);
  sh(repo, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'next']);
  sh(repo, 'git', ['tag', 'v0.9.0']);
  sh(repo, 'git', ['checkout', '-q', '-']);
  assert.equal(detectCurrentVersion(repo).version, '0.3.8');

  const toml = fixture(t, {
    files: { 'pyproject.toml': '[tool.x]\nversion = "7.0.0"\n\n[project]\nname = "x"\nversion = "1.2.3"\n' },
  });
  assert.deepEqual(detectCurrentVersion(toml), { version: '1.2.3', source: 'pyproject.toml' });

  const broken = fixture(t, { files: { 'package.json': '{broken' }, tags: ['v0.3.8'] });
  assert.equal(detectCurrentVersion(broken).version, '0.3.8');
});

test('ensureVersionLabel 은 이미 있는 라벨과 목록 밖에 있는 라벨을 붙일 수 있다고 본다', () => {
  const tracker = (list, created) => ({ labelList: () => list, labelCreate: () => created });
  assert.equal(ensureVersionLabel(tracker([{ name: 'version:0.3.9' }], { created: false }), 'version:0.3.9'), true);
  assert.equal(ensureVersionLabel(tracker([], { created: true }), 'version:0.3.9'), true);
  assert.equal(ensureVersionLabel(tracker(null, { created: false, err: 'label with name "version:0.3.9" already exists' }), 'version:0.3.9'), true);
  assert.equal(ensureVersionLabel(tracker([], { created: false, noop: true }), 'version:0.3.9'), true);
  assert.equal(ensureVersionLabel(tracker([], { created: false, err: 'HTTP 403' }), 'version:0.3.9'), false);
});

test('create 는 잘못된 버전 라벨·값 없는 --bump 를 막고 --repo 에는 자동으로 붙이지 않는다', (t) => {
  const repo = fixture(t, { files: { 'body.md': draft }, tags: ['v0.3.8'] });
  const base = [SCRIPT, 'create', '--no-parent', '--dry-run', '--title', 't', '--body-file', 'body.md', '--skip-duplicate-review', '--label', 'bug'];
  assert.equal(sh(repo, 'node', [...base, '--label', 'version:foo']).code, 2);
  assert.equal(sh(repo, 'node', [...base, '--label', 'version:2.0.0', '--label', 'version:3.0.0']).code, 2);
  assert.equal(sh(repo, 'node', [...base, '--bump']).code, 2);
  assert.match(sh(repo, 'node', [...base, '--repo', 'other/proj', '--skip-body-validation', '대상 저장소 양식 확인 완료']).out, /^VERSION_LABEL=$/m);
});

test('생성할 관계는 주석 안 펜스 뒤의 실제 관계를 읽는다', () => {
  const body = '<!--\n```\n-->\n## 선행 이슈\n- #5\n## 후행 이슈\n- #6\n';
  assert.deepEqual(declaredRelations(body), { parent: null, blockedBy: [5], blocking: [6] });
});

test('dependencyCheck 는 후행으로 적은 이슈가 새 이슈의 선행 쪽에 있으면 등록 전에 순환을 알린다', () => {
  const section = (title, nums) => `## ${title}\n\n${nums.length ? nums.map((n) => `- [ ] [#${n}](https://github.com/o/r/issues/${n})`).join('\n') : '없음'}\n`;
  const draft = (preds, succs) => `## 배경\n\nx\n\n${section('선행 이슈', preds)}\n${section('후행 이슈', succs)}`;
  const issues = { 1: { state: 'CLOSED', body: draft([], []) }, 2: { state: 'OPEN', body: draft([1], []) }, 3: { state: 'OPEN', body: draft([2], []) } };
  const tracker = { issueLookup: (n) => (n === 9 ? { error: 'HTTP 502' } : issues[n] ? { issue: { labels: [], ...issues[n] } } : { missing: true }) };

  assert.equal(dependencyCheck(tracker, 'b\n'), null);
  assert.deepEqual(dependencyCheck(tracker, draft([3], [2])).cycles, [[0, 2, 3]]);
  const ok = dependencyCheck(tracker, draft([3], []));
  assert.deepEqual([ok.cycles, ok.missing, ok.order], [[], [], [1, 2, 3, 0]]);
  assert.deepEqual(dependencyCheck(tracker, draft([3, 404], [])).missing, [404]);
  const partial = dependencyCheck(tracker, draft([9], []));
  assert.deepEqual([partial.unknown, partial.blocked], [[9], [{ number: 0, waitingOn: [9] }]]);
  const cyc = dependencyCheck(tracker, draft([3], [2]));
  assert.deepEqual([cyc.newCycles, cyc.writtenMissing], [[[0, 2, 3]], []]);
  assert.deepEqual(dependencyCheck(tracker, draft([3], [404])).writtenMissing, [404]);
});

test('dependencyCheck 는 선행·후행에 적은 PR 번호를 없는 번호와 구분해 등록 전에 알린다(#281)', () => {
  const draft = `## 선행 이슈\n\n- [ ] [#272](https://github.com/o/r/issues/272)\n\n## 후행 이슈\n\n없음\n`;
  const tracker = { issueLookup: (n) => (n === 272 ? { notIssue: true } : { missing: true }) };
  const r = dependencyCheck(tracker, draft);
  assert.deepEqual([r.writtenNotIssue, r.writtenMissing, r.ready], [[272], [], []]);
  assert.deepEqual(r.blocked, [{ number: 0, waitingOn: [272] }]);
});

test('dependencyCheck 는 새 이슈와 무관한 기존 순환·빠진 번호를 막을 대상으로 올리지 않는다', () => {
  const section = (nums) => `## 선행 이슈\n\n${nums.map((n) => `- [ ] #${n}`).join('\n') || '없음'}\n`;
  const issues = { 5: { state: 'OPEN', body: section([6]) }, 6: { state: 'OPEN', body: section([5, 808]) }, 7: { state: 'OPEN', body: section([5]) } };
  const tracker = { issueLookup: (n) => (issues[n] ? { issue: { labels: [], ...issues[n] } } : { missing: true }) };
  const r = dependencyCheck(tracker, section([7]));
  assert.deepEqual([r.cycles, r.missing], [[[5, 6]], [808]]);
  assert.deepEqual([r.newCycles, r.writtenMissing], [[], []]);
});

test('create validates the draft before dry-run and respects templates and explicit reasons', t => {
  const repo = fixture(t);
  function run(body, ...extra) {
    writeFileSync(path.join(repo, 'body.md'), body);
    return sh(repo, 'node', [SCRIPT, 'create', '--no-parent', '--no-dependencies', '--title', 'test', '--body-file', 'body.md', '--label', 'bug',
      '--skip-duplicate-review', '--dry-run', ...extra]);
  }
  const missing = run('x');
  assert.equal(missing.code, 2);
  for (const heading of draft.split('\n').filter(line => line.startsWith('## '))) assert.ok(missing.err.includes(heading));
  for (const [body, message] of [
    [draft.replace('기존 문제', ''), '빈 섹션'],
    [draft.replace('- [ ] 테스트 통과', '테스트 통과'), '체크박스'],
    [draft.replace('## 재현 조건', '## 환경'), '누락된 섹션: ## 재현 조건'],
    [draft + '\n<placeholder>', '자리표시자'],
  ]) {
    const result = run(body);
    assert.equal(result.code, 2);
    assert.ok(result.err.includes(message));
  }
  assert.equal(run(draft + '\n`<name>`\n~~~js\n<placeholder>\n~~~').code, 0);
  assert.equal(run(draft.replace('- [ ]', '1. [ ]')).code, 0);
  assert.equal(run('x', '--skip-body-validation', '   ').code, 2);
  assert.match(run('x', '--skip-body-validation', '가져온 이슈').out, /가져온 이슈/);
  mkdirSync(path.join(repo, '.github/ISSUE_TEMPLATE'), { recursive: true });
  writeFileSync(path.join(repo, '.github/ISSUE_TEMPLATE/bug.yml'), 'name: Bug');
  assert.equal(run('### Description\nBroken.').code, 0);
});

test('create requires an explicit body validation reason for another --repo without remote lookups', async t => {
  const repo = fixture(t, { files: { 'body.md': 'x' } });
  assert.equal(sh(repo, 'git', ['remote', 'set-url', 'origin', 'https://github.com/local/proj.git']).code, 0);
  mkdirSync(path.join(repo, '.github/ISSUE_TEMPLATE'), { recursive: true });
  writeFileSync(path.join(repo, '.github/ISSUE_TEMPLATE/bug.yml'), 'name: Bug');
  const bin = path.join(repo, 'bin');
  mkdirSync(bin);
  const log = path.join(repo, 'gh.jsonl');
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'browse') { console.log('https://github.com/' + (args.includes('--repo') ? args[args.indexOf('--repo') + 1] : 'local/proj') + '/settings'); process.exit(0); }
fs.appendFileSync(process.env.TEST_GH_LOG, JSON.stringify(args) + '\\n');
if (args.join(' ') === 'auth status') process.exit(0);
if (args[0] === 'issue' && args[1] === 'create') console.log('https://github.com/o/r/issues/123');
else process.exit(99);
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const reason = '대상 저장소 양식을 직접 확인함';
  for (const dryRun of [false, true]) {
    for (const [name, target, skip, code] of [
      ['different repository', 'other/proj', false, 2],
      ['same repository', 'local/proj', false, 0],
      ['same repository with different case', 'LOCAL/PROJ', false, 0],
      ['default repository', undefined, false, 0],
      ['different repository with a reason', 'other/proj', true, 0],
    ]) {
      await t.test(`${name}${dryRun ? ' --dry-run' : ''}`, () => {
        writeFileSync(log, '');
        const args = [SCRIPT, 'create', '--no-parent', '--no-dependencies', '--title', 'test', '--body-file', 'body.md', '--label', 'bug',
          '--skip-duplicate-review', '--no-version', '--no-status'];
        if (target) args.push('--repo', target);
        if (skip) args.push('--skip-body-validation', reason);
        if (dryRun) args.push('--dry-run');
        const r = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env: {
          ...process.env, HOME: repo, USERPROFILE: repo,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_GH_LOG: log,
        } });
        assert.equal(r.status, code, r.stderr || r.stdout);
        const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        if (code === 2) {
          assert.match(r.stderr, /other\/proj.*템플릿/);
          assert.match(r.stderr, /확인할 수 없/);
          assert.match(r.stderr, /--skip-body-validation "사유"/);
          assert.doesNotMatch(r.stdout, /아무것도 생성하지 않았다/);
        }
        if (dryRun || code === 2) assert.deepEqual(calls, []);
        else {
          assert.deepEqual(calls.map(args => args.slice(0, 2)), [['auth', 'status'], ['issue', 'create']]);
          if (target) assert.equal(calls[1][calls[1].indexOf('--repo') + 1], `github.com/${target}`);
        }
        if (skip) {
          assert.ok(r.stdout.includes(`본문 규격 검사 생략: ${reason}`));
          if (!dryRun) assert.ok(readFileSync(path.join(repo, '.issue/123/request.md'), 'utf8').includes(`본문 규격 검사 생략: ${reason}`));
        }
      });
    }
  }
  assert.equal(sh(repo, 'git', ['remote', 'set-url', 'origin', 'git@github.com:local/proj.git']).code, 0);
  assert.equal(sh(repo, 'node', [SCRIPT, 'create', '--no-parent', '--no-dependencies', '--dry-run', '--title', 'test', '--body-file', 'body.md',
    '--label', 'bug', '--skip-duplicate-review', '--repo', 'local/proj']).code, 0);
});

test('create validates the configured GitHub target and GH_REPO before registration', t => {
  const repo = fixture(t, { files: { 'body.md': 'x' } });
  sh(repo, 'git', ['remote', 'set-url', 'origin', 'https://github.com/local/proj.git']);
  mkdirSync(path.join(repo, '.github/ISSUE_TEMPLATE'), { recursive: true });
  writeFileSync(path.join(repo, '.github/ISSUE_TEMPLATE/bug.yml'), 'name: Bug');
  const home = mkdtempSync(path.join(tmpdir(), 'issue-create-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  const log = path.join(home, 'gh.log');
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\nif (args[0] === 'browse') { if (!args.includes('--repo') && process.env.GH_HOST && process.env.GH_HOST !== 'github.com') process.exit(1); const cp = require('node:child_process'); const configured = cp.spawnSync('git', ['config', '--get', 'remote.origin.gh-resolved'], { encoding: 'utf8' }).stdout.trim(); const upstream = cp.spawnSync('git', ['remote', 'get-url', 'upstream'], { encoding: 'utf8' }).status === 0; const repo = args.includes('--repo') ? args[args.indexOf('--repo') + 1] : (configured ? (configured === 'base' ? 'local/proj' : configured) : (upstream ? 'other/proj' : 'local/proj')); const host = args.includes('--repo') ? (process.env.GH_HOST || (fs.existsSync(process.env.GH_CONFIG_DIR + '/hosts.yml') ? 'enterprise.example' : 'github.com')) : 'github.com'; console.log('https://' + host + '/' + repo + '/settings'); process.exit(0); }\nfs.appendFileSync(process.env.TEST_GH_LOG, JSON.stringify(args) + '\\n');\nif (args[0] === 'auth') process.exit(0);\nif (args[0] === 'issue') console.log('https://github.com/local/proj/issues/123');\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const run = (settings, env, extra = [], dryRun = true) => {
    writeFileSync(path.join(home, '.issue/settings.json'), JSON.stringify(settings));
    writeFileSync(log, '');
    return spawnSync(process.execPath, [SCRIPT, 'create', '--no-parent', '--no-dependencies', '--title', 'test', '--body-file', 'body.md',
      '--label', 'bug', '--skip-duplicate-review', ...(dryRun ? ['--dry-run'] : []), ...extra], { cwd: repo, encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, GH_REPO: '', GH_HOST: '', GH_TOKEN: '', GITHUB_TOKEN: '', GH_CONFIG_DIR: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_GH_LOG: log, ...env } });
  };
  const configured = { provider: { github: { repo: 'other/proj' } } };
  for (const result of [run(configured, {}), run({}, { GH_REPO: 'other/proj' }),
    run(configured, {}, [], false), run({}, { GH_REPO: 'other/proj' }, [], false)]) {
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--skip-body-validation/);
  }
  assert.equal(run(configured, { GH_REPO: 'other/proj' }, ['--repo', 'local/proj']).status, 0);
  assert.equal(run({ provider: { github: { repo: 'local/proj' } } }, { GH_REPO: 'other/proj' }).status, 0);
  assert.equal(run({}, { GH_REPO: 'other/proj' }, ['--skip-body-validation', '확인 완료']).status, 0);
  assert.equal(run({ provider: { github: { repo: '' } } }, { GH_REPO: 'other/proj' }, [], false).status, 2);
  assert.equal(readFileSync(log, 'utf8'), '');
  sh(repo, 'git', ['config', 'remote.origin.gh-resolved', 'base']);
  assert.equal(run({}, {}).status, 0);
  sh(repo, 'git', ['config', '--unset', 'remote.origin.gh-resolved']);
  sh(repo, 'git', ['remote', 'set-url', 'origin', 'ssh://git@ssh.github.com:443/local/proj.git']);
  assert.equal(run({}, { GH_REPO: 'github.com/local/proj' }).status, 0);
  sh(repo, 'git', ['remote', 'set-url', 'origin', 'git+ssh://git@github.com/local/proj.git']);
  assert.equal(run({}, {}, ['--repo', 'github.com/local/proj']).status, 0);
  sh(repo, 'git', ['remote', 'set-url', 'origin', 'https://github.com/local/proj.git']);
  assert.equal(run({}, {}, ['--repo', 'www.github.com/local/proj']).status, 0);
  assert.equal(run({}, {}, ['--repo', 'www.github.com/other/proj']).status, 2);
  sh(repo, 'git', ['tag', 'v1.2.3']);
  assert.match(run({}, { GH_REPO: 'github.com/local/proj' }).stdout, /VERSION_LABEL=version:1\.2\.4/);
  assert.match(run({ provider: { github: { repo: 'local/proj' } } }, {}).stdout, /VERSION_LABEL=version:1\.2\.4/);
  assert.equal(run({}, { GH_REPO: 'elsewhere.example/local/proj' }).status, 2);
  assert.equal(run({}, { GH_HOST: 'enterprise.example' }, ['--no-version', '--no-status'], false).status, 2);
  assert.equal(readFileSync(log, 'utf8'), '');
  writeFileSync(path.join(home, 'hosts.yml'), 'enterprise.example:\n    user: test\n');
  assert.equal(run({}, { GH_REPO: 'local/proj' }, ['--no-version', '--no-status'], false).status, 2);
  assert.equal(readFileSync(log, 'utf8'), '');
  const enterprise = run({}, { GH_REPO: 'local/proj' }, ['--no-version', '--no-status', '--skip-body-validation', '양식 확인'], false);
  assert.equal(enterprise.status, 0, enterprise.stderr);
  assert.match(readFileSync(log, 'utf8'), /enterprise.example\/local\/proj/);
  rmSync(path.join(home, 'hosts.yml'));

  assert.equal(run({ provider: { github: { repo: 5 } } }, {}).status, 2);
  sh(repo, 'git', ['remote', 'add', 'upstream', 'https://github.com/other/proj.git']);
  sh(repo, 'git', ['config', 'remote.upstream.gh-resolved', 'base']);
  const actual = run({}, {}, ['--no-version', '--no-status'], false);
  assert.equal(actual.status, 2, actual.stderr);
  assert.equal(readFileSync(log, 'utf8'), '');
  const allowed = run({}, {}, ['--no-version', '--no-status', '--skip-body-validation', '양식 확인'], false);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(readFileSync(log, 'utf8'), /github.com\/other\/proj/);

  sh(repo, 'git', ['config', '--unset', 'remote.upstream.gh-resolved']);
  assert.equal(run({}, {}, ['--no-version', '--no-status'], false).status, 2);
  assert.equal(readFileSync(log, 'utf8'), '');
  sh(repo, 'git', ['config', 'remote.origin.gh-resolved', 'other/proj']);
  assert.equal(run({}, {}, ['--no-version', '--no-status'], false).status, 2);
  assert.equal(readFileSync(log, 'utf8'), '');
  const resolved = run({}, {}, ['--no-version', '--no-status', '--skip-body-validation', '양식 확인'], false);
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.match(readFileSync(log, 'utf8'), /github.com\/other\/proj/);
  sh(repo, 'git', ['config', '--unset', 'remote.origin.gh-resolved']);
  sh(repo, 'git', ['remote', 'remove', 'origin']);
  assert.equal(run({}, { GH_REPO: 'local/proj' }).status, 2);
});

test('GitHub target lookup reports missing, timed out, and failed gh separately', t => {
  if (process.platform === 'win32') return t.skip('POSIX executable fixture');
  const repo = fixture(t, { files: { 'body.md': draft } });
  const bin = mkdtempSync(path.join(tmpdir(), 'issue-create-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const git = spawnSync('which', ['git'], { encoding: 'utf8' });
  assert.equal(git.status, 0);
  symlinkSync(git.stdout.trim(), path.join(bin, 'git'));
  const args = [SCRIPT, 'create', '--no-parent', '--dry-run', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--skip-duplicate-review'];
  const run = () => spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: bin, USERPROFILE: bin, PATH: bin } });
  const missing = run();
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /gh가 설치되어 있지 않/);
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nsetTimeout(() => {}, 10000);\n`, { mode: 0o755 });
  const timeout = run();
  assert.equal(timeout.status, 2);
  assert.match(timeout.stderr, /gh 조회 시간이 초과/);
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nprocess.exit(37);\n`);
  const failed = run();
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /gh 조회가 비정상 종료.*37/);
});

test('GitHub dry-run validates locally without authenticated credentials', t => {
  const gh = spawnSync('gh', ['--version'], { encoding: 'utf8' });
  if (gh.status !== 0) return t.skip('gh unavailable');
  const repo = fixture(t, { files: { 'body.md': draft } });
  const home = mkdtempSync(path.join(tmpdir(), 'issue-create-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, GH_CONFIG_DIR: home, GH_HOST: '', GH_REPO: '',
    GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '',
    HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' };
  const args = [SCRIPT, 'create', '--no-parent', '--dry-run', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--skip-duplicate-review'];
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 0);
  if (process.platform !== 'win32') {
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    for (const name of ['gh', 'git']) {
      const resolved = spawnSync('which', [name], { encoding: 'utf8' });
      assert.equal(resolved.status, 0);
      symlinkSync(resolved.stdout.trim(), path.join(bin, name));
    }
    assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env: { ...env, PATH: bin } }).status, 0);
  }
  sh(repo, 'git', ['config', 'remote.origin.gh-resolved', 'base']);
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 0);
  sh(repo, 'git', ['config', 'remote.origin.gh-resolved', 'local/proj']);
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 0);
  sh(repo, 'git', ['config', '--unset', 'remote.origin.gh-resolved']);
  sh(repo, 'git', ['remote', 'add', 'upstream', 'https://github.com/other/proj.git']);
  sh(repo, 'git', ['config', 'remote.origin.gh-resolved', 'base']);
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 0);
  sh(repo, 'git', ['config', '--unset', 'remote.origin.gh-resolved']);
  sh(repo, 'git', ['config', 'remote.upstream.gh-resolved', 'base']);
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 2);
  sh(repo, 'git', ['remote', 'remove', 'upstream']);
  for (const url of ['git@ssh.github.com:local/proj.git', 'ssh://git@ssh.github.com:443/local/proj.git', 'ssh://git@github.com:22/local/proj.git',
    'ssh://git@github.com:2222/local/proj.git', 'https://github.com:443/local/proj.git',
    'https://github.com:8443/local/proj.git', 'git://github.com:9418/local/proj.git',
    'https://www.github.com/local/proj.git', 'https://github.com/local/proj/']) {
    sh(repo, 'git', ['remote', 'set-url', 'origin', url]);
    assert.equal(spawnSync(process.execPath, [...args, '--repo', 'github.com/local/proj'], { cwd: repo, encoding: 'utf8', env }).status, 0, url);
  }
  writeFileSync(path.join(repo, 'body.md'), 'x');
  const invalid = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /누락된 섹션/);
});

test('Jira create reports body validation errors before authentication in both modes', t => {
  const repo = fixture(t, { files: { 'body.md': 'x' } });
  const home = mkdtempSync(path.join(tmpdir(), 'issue-create-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  writeFileSync(path.join(home, '.issue/settings.json'), JSON.stringify({ provider: { type: 'jira', jira: {
    baseUrl: 'https://example.invalid', projectKey: 'TEST', email: 'test@example.invalid', tokenEnv: 'TEST_JIRA_TOKEN_MISSING',
  } } }));
  const args = [SCRIPT, 'create', '--no-parent', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--skip-duplicate-review'];
  const env = { ...process.env, HOME: home, USERPROFILE: home, TEST_JIRA_TOKEN_MISSING: '' };
  const dry = spawnSync(process.execPath, [...args, '--dry-run'], { cwd: repo, encoding: 'utf8', env });
  const actual = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env });
  assert.equal(dry.status, 2);
  assert.equal(actual.status, dry.status, actual.stderr);
  assert.equal(actual.stderr, dry.stderr);
  assert.equal(actual.stdout, dry.stdout);
  writeFileSync(path.join(repo, 'body.md'), draft.replace('## 선행 이슈\n없음', '## 선행 이슈\n#999'));
  const missingAuth = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env });
  assert.equal(missingAuth.status, 4);
  assert.match(missingAuth.stderr, /인증 실패/);
  const original = draft + '\nGenerated by Claude Code\n';
  writeFileSync(path.join(repo, 'body.md'), original);
  assert.equal(spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env }).status, 4);
  assert.equal(readFileSync(path.join(repo, 'body.md'), 'utf8'), original);
});

test('create normalizes comma-separated labels for both validation and registration', t => {
  const repo = fixture(t, { files: { 'body.md': draft.replace('## 재현 조건\nCLI 실행\n', '') } });
  const args = [SCRIPT, 'create', '--no-parent', '--dry-run', '--title', 'test', '--body-file', 'body.md',
    '--skip-duplicate-review', '--label', 'bug,help wanted'];
  const invalid = sh(repo, 'node', args);
  assert.equal(invalid.code, 2, invalid.out);
  assert.match(invalid.err, /누락된 섹션: ## 재현 조건/);
  writeFileSync(path.join(repo, 'body.md'), draft);
  const valid = sh(repo, 'node', [...args, '--label', ' bug ']);
  assert.equal(valid.code, 0, valid.err);
  assert.match(valid.out, /--label bug --label "help wanted" --label status:open\n/);
});

test('body validation rejects checkboxes in indented code blocks', t => {
  const repo = fixture(t);
  for (const indent of ['    ', '\t']) {
    const errors = bodyErrors(draft.replace('- [ ] 테스트 통과', `${indent}- [ ] Example`), repo, ['bug']);
    assert.ok(errors.some(error => error.includes('체크박스')), JSON.stringify(indent));
  }
  assert.deepEqual(bodyErrors(draft.replace('- [ ]', '   - [ ]'), repo, ['bug']), []);
});

test('body validation recognizes same-line nested list checkboxes without accepting empty or quoted examples', t => {
  const repo = fixture(t);
  const errors = item => bodyErrors(draft.replace('- [ ] 테스트 통과', item), repo, ['bug']);
  for (const prefix of ['-\t- ', '- - ', '1.\t- ', '- 1. + ']) {
    assert.deepEqual(errors(`${prefix}[ ] nested`), [], prefix);
    for (const suffix of ['[ ]', '[ ]   ']) {
      assert.ok(errors(prefix + suffix).some(error => error.includes('체크박스')), prefix + suffix);
    }
    for (const item of [`> ${prefix}[ ] nested`, `- > ${prefix}[ ] nested`, `\`\`\`\n${prefix}[ ] nested\n\`\`\``]) {
      assert.ok(errors(item).some(error => error.includes('체크박스')), item);
    }
  }
});

test('body validation ignores checkboxes in continued and nested blockquotes', t => {
  const repo = fixture(t);
  const errors = item => bodyErrors(draft.replace('- [ ] 테스트 통과', item), repo, ['bug']);
  for (const item of [
    '> 예시\n> - - [ ] nested',
    '> 예시\n> - [ ] quoted',
    '> 예시\n> > 설명\n> > - - [x] nested',
    '- 부모\n  > 예시\n  > - - [ ] nested',
    '> 예시\n> - 부모\n>   - [ ] nested',
  ]) {
    assert.ok(errors(item).some(error => error.includes('체크박스')), item);
    assert.deepEqual(errors(`${item}\n\n- [ ] 실제 기준`), [], item);
  }
  assert.deepEqual(errors('> 예시\n> - - [ ] nested\n\n- - [ ] 실제 기준'), []);
});

test('body validation does not pair inline backticks across Markdown blocks', t => {
  const repo = fixture(t);
  for (const suffix of [
    '\n\nUnclosed `code\n\n<replace-this>\n\nClosing ` here',
    '\n\nUnclosed `code\n## <replace-this>\nClosing ` here',
    '\n\nUnclosed `code\n\n~~~\nexample\n~~~\n<replace-this> `',
    '\n\n- Unclosed `code\n- <replace-this>\n- Closing ` here',
  ]) {
    assert.ok(bodyErrors(draft + suffix, repo, ['bug']).some(error => error.includes('<replace-this>')), suffix);
  }
  assert.deepEqual(bodyErrors(draft + '\n\n`wrapped\n<example>`', repo, ['bug']), []);
});

test('body validation follows Markdown containers and inline code boundaries', t => {
  const repo = fixture(t);
  const errors = body => bodyErrors(body, repo, ['bug']);
  assert.deepEqual(errors(draft.replace('- [ ] 테스트 통과', '- 부모\n    - [ ] 테스트 통과')), []);
  for (const item of ['- 부모\n    -\t[ ] 테스트 통과', '-\t부모\n    - [ ] 테스트 통과', '- 부모\n    1.\t[ ] 테스트 통과']) {
    assert.deepEqual(errors(draft.replace('- [ ] 테스트 통과', item)), [], item);
  }
  assert.ok(errors(draft.replace('- [ ] 테스트 통과', '\t- [ ] 테스트 통과')).some(error => error.includes('체크박스')));
  assert.deepEqual(errors(draft + '\n\n-\t부모\n    ~~~\n    <example>\n    ~~~'), []);
  for (const suffix of [
    '\n\nUnclosed `\n===\n<replace-this> `',
    '\n\n\\`<replace-this>\\`',
    '\n\n> ~~~\n> code\n> ~~~\n<replace-this>',
  ]) assert.ok(errors(draft + suffix).some(error => error.includes('<replace-this>')), suffix);
  for (const suffix of ['\n\n> ~~~\n> <example>\n> ~~~', '\n\n- item\n  ~~~\n  <example>\n  ~~~']) {
    assert.deepEqual(errors(draft + suffix), [], suffix);
  }
});

test('body validation only exempts complete HTML tag names from placeholders', t => {
  const repo = fixture(t);
  for (const token of ['<a-placeholder>', '<details-placeholder>']) {
    assert.ok(bodyErrors(draft + '\n' + token, repo, ['bug']).some(error => error.includes(token)), token);
  }
  assert.deepEqual(bodyErrors(draft + '\n<a href="https://example.com">link</a><br/><details open><summary>More</summary></details>', repo, ['bug']), []);
});

test('create registers the validated body even when authentication changes the source file', async t => {
  const repo = fixture(t);
  const bin = path.join(repo, 'bin');
  mkdirSync(bin);
  const body = path.join(repo, 'body.md');
  const capture = path.join(repo, 'created.json');
  writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'browse') console.log('https://github.com/' + (args.includes('--repo') ? args[args.indexOf('--repo') + 1] : 'local/proj') + '/settings');
else if (args[0] === 'auth') fs.writeFileSync(process.env.TEST_BODY, 'x');
else if (args[0] === 'issue' && args[1] === 'create') {
  const bodyFile = args[args.indexOf('--body-file') + 1];
  fs.writeFileSync(process.env.TEST_CAPTURE, JSON.stringify({ bodyFile, text: fs.readFileSync(bodyFile, 'utf8'), args }));
  if (process.env.TEST_CREATE_FAIL === '1') process.exit(1);
  console.log('https://github.com/o/r/issues/123');
} else process.exit(99);
`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  for (const fail of [false, true]) {
    await t.test(fail ? 'failed registration' : 'successful registration', () => {
      writeFileSync(body, draft + '\n');
      const r = spawnSync(process.execPath, [SCRIPT, 'create', '--no-parent', '--title', 'test', '--body-file', body,
        '--label', 'bug,help wanted', '--skip-duplicate-review', '--no-version', '--no-status'], {
        cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: repo, USERPROFILE: repo,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_BODY: body, TEST_CAPTURE: capture,
          TEST_CREATE_FAIL: fail ? '1' : '0' },
      });
      assert.equal(r.status, fail ? 1 : 0, r.stderr);
      assert.equal(readFileSync(body, 'utf8'), 'x', 'authentication must mutate the source to reproduce the race');
      const created = JSON.parse(readFileSync(capture, 'utf8'));
      assert.equal(created.text, draft + '\n');
      assert.deepEqual(created.args.slice(-4), ['--label', 'bug', '--label', 'help wanted']);
      assert.equal(existsSync(created.bodyFile), false, 'registration snapshot must be cleaned up');
    });
  }
});

test('inline registration instructions state hook restrictions and installed script alternatives', () => {
  const guide = readFileSync(new URL('../references/create-and-handoff.md', import.meta.url), 'utf8');
  const inline = guide.split('## 인라인 방식')[1].split('## 인계')[0];
  assert.match(inline, /issue-first.*차단/);
  assert.doesNotMatch(inline, /^gh issue create /m);
  assert.match(inline, /등록을 중단/);
  for (const location of ['${CLAUDE_PLUGIN_ROOT}/skills/issue-create', '~/.claude/skills/issue-create', '~/.codex/skills/issue-create']) {
    assert.ok(inline.includes(location), location);
  }
  assert.match(inline, /스크립트.*복구.*등록/);
});

test('PreToolUse denies direct issue creation only in managed issue-first repositories', t => {
  const repo = fixture(t);
  const hook = fileURLToPath(new URL('../../../hooks/issue-create.mjs', import.meta.url));
  const settings = path.join(repo, '.issue');
  function run(command, input = JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } })) {
    const r = spawnSync(process.execPath, [hook], { cwd: repo, input, encoding: 'utf8', env: { ...process.env, HOME: repo } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }
  assert.equal(run('gh issue create'), '');
  mkdirSync(settings);
  const decision = JSON.parse(run('gh issue create --title test')).hookSpecificOutput;
  assert.equal(JSON.parse(run('gh issue new --title test')).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(decision.permissionDecision, 'deny');
  assert.match(decision.permissionDecisionReason, /issue-create\.mjs create/);
  mkdirSync(path.join(repo, 'sub dir'));
  assert.equal(JSON.parse(run('cd "sub dir" && gh issue create')).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run('cd .. && gh issue create'), '');
  const grok = { cwd: repo, toolName: 'run_terminal_command', toolInput: { command: 'gh issue create' } };
  assert.equal(JSON.parse(run('', JSON.stringify(grok))).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run('gh issue view 42'), '');
  assert.equal(run('echo "text; gh issue create"'), '');
  assert.equal(run('', '{'), '');
  writeFileSync(path.join(settings, 'settings.json'), '{"issue":{"createMode":"direct"}}');
  assert.equal(run('gh issue create'), '');
  writeFileSync(path.join(settings, 'settings.json'), '{');
  assert.equal(run('gh issue create'), '');
});

test('PreToolUse handles shell comments and heredoc headers without inspecting heredoc bodies', async t => {
  const repo = fixture(t);
  mkdirSync(path.join(repo, '.issue'));
  const hook = fileURLToPath(new URL('../../../hooks/issue-create.mjs', import.meta.url));
  for (const [command, deny] of [
    ['# Publish issue\ngh issue create', true],
    ["gh issue create --title title --body-file - <<'BODY'\n본문 줄\nBODY", true],
    ['echo ok # ; gh issue create', false],
    ["cat <<'BODY'\ngh issue create\nBODY", false],
    ["cat <<'BODY'\ngh issue create\nBODY\ngh issue create", true],
    ['cat <<-BODY\n\tgh issue create\n\tBODY\ngh issue create', true],
    ["cat <<'ONE' <<\"TWO\"\ngh issue create\nONE\ngh issue create\nTWO", false],
    ['echo "# ; gh issue create"', false],
    ['echo ok#value; gh issue create', true],
    ['echo ok # comment\ngh issue create', true],
    ['gh\\\n issue create', true],
  ]) {
    await t.test(JSON.stringify(command), () => {
      const r = spawnSync(process.execPath, [hook], {
        cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: repo },
        input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }),
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.includes('"permissionDecision":"deny"'), deny, r.stdout);
    });
  }
});

test('PreToolUse follows comments, quoted heredocs and known cd outcomes', async t => {
  const parent = fixture(t);
  const managed = path.join(parent, 'managed');
  const direct = path.join(parent, 'direct');
  for (const dir of [managed, direct]) {
    mkdirSync(dir);
    spawnSync('git', ['init', '-q', dir]);
  }
  mkdirSync(path.join(managed, '.issue'));
  const hook = fileURLToPath(new URL('../../../hooks/issue-create.mjs', import.meta.url));
  const cases = [
    [managed, "#don't\ngh issue create --title 'Title'", true],
    [managed, "cat <<'END'\ntext\\\nEND\ngh issue create", true],
    [managed, 'cd ./missing; gh issue create', true],
    [managed, 'cd ./missing/../../direct; gh issue create', true],
    [managed, 'true || cd ../direct; gh issue create', true],
    [direct, 'true || cd ../managed; gh issue create', false],
    [managed, 'false && cd ../direct; gh issue create', true],
    [direct, 'true ||\n cd ../managed; gh issue create', false],
    [direct, 'cd ../managed extra; gh issue create', false],
    [direct, 'cd ../managed > ./redirect.txt; gh issue create', true],
    [direct, 'cd ../managed 2>./redirect.txt; gh issue create', true],
    [direct, 'cd ../managed 2>&1; gh issue create', true],
    [direct, 'cd ../managed <<<text; gh issue create', true],
    [managed, 'cd ../direct <<<text; gh issue create', false],
    [direct, 'cd ../managed 2 > ./redirect.txt; gh issue create', false],
    [managed, 'cd ../direct < ./missing/../../direct/.git/HEAD; gh issue create', true],
    [managed, 'cd ../direct > ./redirect.txt; gh issue create', false],
    [managed, 'cd ../direct > ./missing-review-430/file; gh issue create', true],
    [managed, 'cat <<-END > ./redirect.txt\nE\\\n\tND\ngh issue create\nEND', false],
    [direct, 'true > ./missing-review-430/file || cd ../managed; gh issue create', true],
    [managed, 'cat <<END\ntext\\\nEND\ngh issue create\nEND', false],
    [managed, 'cat <<END\n\\\nEND\ngh issue create', true],
    [direct, 'false || cd ../managed; gh issue create', true],
  ];
  for (const [cwd, command, deny] of cases) {
    await t.test(command + ' in ' + path.basename(cwd), () => {
      const result = spawnSync(process.execPath, [hook], {
        cwd, encoding: 'utf8', env: { ...process.env, HOME: parent },
        input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command } }),
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.includes('"permissionDecision":"deny"'), deny);
    });
  }
  const bad = spawnSync(process.execPath, [hook], { input: '{ secret value', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /invalid JSON/);
  assert.doesNotMatch(bad.stderr, /secret value/);
  writeFileSync(path.join(managed, '.issue', 'settings.json'), '{ secret value');
  const badSettings = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ cwd: managed, tool_name: 'Bash', tool_input: { command: 'gh issue create' } }),
    encoding: 'utf8', env: { ...process.env, HOME: parent },
  });
  assert.equal(badSettings.status, 0);
  assert.equal(badSettings.stdout, '');
  assert.match(badSettings.stderr, /invalid settings/);
  assert.doesNotMatch(badSettings.stderr, /secret value/);
});

/* ------------------------------------------------- GitHub Relationships (#472) */

/** 관계를 기억하는 가짜 gh. 상태는 TEST_GH_STATE JSON, 호출은 TEST_GH_LOG 에 한 줄씩 남는다. */
const relationsGh = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const file = process.env.TEST_GH_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const value = (flag) => args[args.indexOf(flag) + 1];
fs.appendFileSync(process.env.TEST_GH_LOG, JSON.stringify(args) + '\n');
const url = (n) => 'https://github.com/' + (state.repo ?? 'local/proj') + '/issues/' + n;
const get = (n) => state.issues[n];
if (args[0] === 'browse') { console.log('https://github.com/local/proj/settings'); process.exit(0); }
if (args[0] === 'auth') process.exit(0);
const sub = args.slice(0, 2).join(' ');
if (sub === 'label list') {
  if (state.lookupError && (!state.concurrentStatusLabel || state.statusLabel)) { console.error(state.lookupError); process.exit(1); }
  console.log(JSON.stringify(state.statusLabel ? [{ name: state.statusLabel }] : [])); process.exit(0);
}
if (sub === 'label create' && args[2] === 'status:open') {
  if (state.denyStatus) { console.error('HTTP 403: status label creation denied'); process.exit(1); }
  if (state.concurrentStatusLabel) { state.statusLabel = state.concurrentStatusLabel; save(); }
  if (state.statusLabel) { console.error('label already exists'); process.exit(1); }
  state.statusLabel = args[2]; save(); process.exit(0);
}
if (sub === 'issue create') {
  const n = state.next++;
  state.issues[n] = { state: 'OPEN', body: fs.readFileSync(value('--body-file'), 'utf8'), parent: null, blockedBy: [], blocking: [] };
  save(); console.log(url(n)); process.exit(0);
}
if (sub === 'issue view') {
  const n = Number(args[2]); const it = get(n);
  if (!it) { console.error('GraphQL: Could not resolve to an issue or pull request'); process.exit(1); }
  const fields = value('--json');
  if (fields.includes('blockedBy')) {
    if (state.oldGh) { console.error('Unknown JSON field: "blockedBy"'); process.exit(1); }
    const node = (k) => ({ number: k, state: get(k)?.state ?? 'OPEN', url: get(k)?.relationUrl ?? url(k) });
    const list = (ks) => ({ nodes: ks.map(node), totalCount: ks.length });
    console.log(JSON.stringify({ url: url(n), parent: it.parent ? node(it.parent) : null, subIssues: list(it.subIssues ?? []), blockedBy: list(it.blockedBy), blocking: list(it.blocking) }));
  } else console.log(JSON.stringify({ number: n, title: 't' + n, state: it.state, body: it.body ?? '', labels: [], url: url(n) }));
  process.exit(0);
}
if (sub === 'issue edit') {
  if (state.failEdit) { state.failEdit -= 1; save(); console.error('HTTP 502'); process.exit(1); }
  const n = Number(args[2]); const it = get(n);
  const add = (from, to, key, back) => { if (!from[key].includes(to)) from[key].push(to); if (!get(to)[back].includes(n)) get(to)[back].push(n); };
  if (args.includes('--parent')) {
    if (it.parent) {
      const old = get(it.parent);
      old.subIssues = (old.subIssues ?? []).filter((child) => child !== n);
    }
    it.parent = Number(value('--parent'));
    const parent = get(it.parent);
    parent.subIssues = [...new Set([...(parent.subIssues ?? []), n])];
  }
  if (state.partialEdit) { state.partialEdit = false; save(); console.error('HTTP 502'); process.exit(1); }
  for (const k of (args.includes('--add-blocked-by') ? value('--add-blocked-by').split(',') : []).map(Number)) add(it, k, 'blockedBy', 'blocking');
  for (const k of (args.includes('--add-blocking') ? value('--add-blocking').split(',') : []).map(Number)) add(it, k, 'blocking', 'blockedBy');
  save(); process.exit(0);
}
console.error('unsupported: ' + args.join(' ')); process.exit(99);
`;

function relationsRepo(t, issues, extra = {}) {
  const repo = fixture(t);
  const bin = path.join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'gh'), relationsGh);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const stateFile = path.join(repo, 'gh-state.json');
  const log = path.join(repo, 'gh.jsonl');
  const blank = { state: 'OPEN', body: '', parent: null, blockedBy: [], blocking: [] };
  writeFileSync(stateFile, JSON.stringify({ next: 123, ...extra, issues: Object.fromEntries(Object.entries(issues).map(([n, it]) => [n, { ...blank, ...it }])) }));
  writeFileSync(log, '');
  const env = { ...process.env, HOME: repo, USERPROFILE: repo, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TEST_GH_STATE: stateFile, TEST_GH_LOG: log };
  const exec = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8', env });
  return {
    repo, exec,
    state: () => JSON.parse(readFileSync(stateFile, 'utf8')),
    patch: (fn) => { const s = JSON.parse(readFileSync(stateFile, 'utf8')); fn(s); writeFileSync(stateFile, JSON.stringify(s)); },
    calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    clear: () => writeFileSync(log, ''),
    create: (body, ...extra) => {
      writeFileSync(path.join(repo, 'body.md'), body);
      return exec(['create', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--skip-duplicate-review', '--no-version', '--no-status', ...extra]);
    },
    link: (...args) => exec(['link', ...args]),
  };
}

const withDeps = (pre, post) => draft
  .replace('## 선행 이슈\n없음', `## 선행 이슈\n${pre.length ? pre.map((n) => `- [ ] #${n}`).join('\n') : '없음'}`)
  .replace('## 후행 이슈\n없음', `## 후행 이슈\n${post.length ? post.map((n) => `- [ ] #${n}`).join('\n') : '없음'}`);
const created = (calls) => calls.filter((args) => args[0] === 'issue' && args[1] === 'create').length;

test('GitHub 라벨 인자의 큰따옴표는 쓰기 전에 거부하고 일반 라벨은 그대로 보낸다', t => {
  const gh = relationsRepo(t, {}, { statusLabel: 'status:open' });
  writeFileSync(path.join(gh.repo, 'body.md'), draft);
  const create = ['create', '--title', 'test', '--body-file', 'body.md', '--no-parent', '--no-version', '--skip-duplicate-review'];
  for (const args of [
    [...create, '--label', 'bug', '--label', '"status:review"'],
    [...create, '--label', 'bug,"status:review"', '--no-status'],
    [...create, '--label', '"status:review"', '--dry-run'],
    ['label', '123', '--label', '"status:review"'],
    ['label', '123', '--remove-label', '"status:review"'],
  ]) {
    const result = gh.exec(args);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /큰따옴표/);
  }
  assert.deepEqual(gh.calls().filter(args => ['create', 'edit'].includes(args[1])), []);
  const accepted = gh.exec([...create, '--label', 'bug,help wanted', '--label', "team's task", '--label', 'bug', '--label', 'status:review']);
  assert.equal(accepted.status, 0, accepted.stderr);
  const request = gh.calls().find(args => args[0] === 'issue' && args[1] === 'create');
  assert.deepEqual(request.flatMap((arg, i) => arg === '--label' ? [request[i + 1]] : []), ['bug', 'help wanted', "team's task", 'status:open']);
});

for (const [scenario, labels, error] of [
  ['조회 권한 없음', { lookupError: 'HTTP 403: label read denied TOKEN=private-example' }, /status:open 라벨 조회 실패: .*HTTP 403: label read denied/],
  ['중복 응답 뒤 조회 실패', { concurrentStatusLabel: 'status:open', lookupError: 'context deadline exceeded TOKEN=private-example' }, /status:open 라벨 조회 실패: .*context deadline exceeded/],
  ['생성 권한 없음', { denyStatus: true }, /HTTP 403: status label creation denied/],
  ['다른 대소문자의 기존 라벨', { statusLabel: 'Status:Open' }, /status:open/],
  ['다른 대소문자의 동시 생성', { concurrentStatusLabel: 'Status:Open' }, /status:open/],
  ['정확한 이름의 동시 생성', { concurrentStatusLabel: 'status:open' }, null],
  ['누락된 라벨 생성', {}, null],
]) test(`create 최초 상태 라벨: ${scenario}`, t => {
  const gh = relationsRepo(t, {}, labels);
  writeFileSync(path.join(gh.repo, 'body.md'), draft);
  const result = gh.exec(['create', '--title', 'test', '--body-file', 'body.md', '--label', 'bug', '--no-parent', '--no-version', '--skip-duplicate-review']);
  const requests = gh.calls().filter(args => args[0] === 'issue' && args[1] === 'create');
  if (error) {
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stdout + result.stderr, /private-example/);
    assert.deepEqual(requests, []);
  } else {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].flatMap((arg, i, args) => arg === '--label' ? [args[i + 1]] : []), ['bug', 'status:open']);
    assert.equal(gh.state().statusLabel, 'status:open');
  }
});

test('create 는 Parent 선언이 없으면 exit 2 로 멈추고 이슈를 만들지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, {});
  for (const dry of [[], ['--dry-run']]) {
    const r = gh.create(draft, ...dry);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /--parent <번호> 또는 --no-parent/);
  }
  assert.equal(gh.create(draft, '--parent', '5', '--no-parent').status, 2);
  assert.equal(created(gh.calls()), 0);
});

test('create 는 선후 섹션이 없는 본문에 --no-dependencies 를 요구하고, 번호가 있는 본문과 함께 쓰면 막는다(#472)', (t) => {
  const gh = relationsRepo(t, { 10: {} });
  const bare = gh.create('템플릿 본문\n', '--no-parent', '--skip-body-validation', '템플릿');
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /--no-dependencies/);
  assert.equal(gh.create(withDeps([10], []), '--no-parent', '--no-dependencies').status, 2);
  assert.equal(created(gh.calls()), 0);
  const ok = gh.create('템플릿 본문\n', '--no-parent', '--no-dependencies', '--skip-body-validation', '템플릿');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^RELATIONS=none$/m);
});

test('create 는 생성 뒤 Parent·Blocked by·Blocking 을 연결하고 되읽어 확인한다(#472)', (t) => {
  const gh = relationsRepo(t, { 5: {}, 10: {}, 11: {} });
  const r = gh.create(withDeps([10], [11]), '--parent', '5');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ISSUE_NUMBER=123$/m);
  assert.match(r.stdout, /^RELATIONS=ok$/m);
  assert.deepEqual(r.stdout.match(/^  관계 연결: .*$/gm), [
    '  관계 연결: Parent #5', '  관계 연결: Blocked by #10', '  관계 연결: Blocking #11',
  ]);
  const calls = gh.calls();
  const create = calls.find((args) => args[1] === 'create');
  assert.ok(!create.some((arg) => /^--(parent|blocked-by|blocking)$/.test(arg)), 'gh issue create 에 관계 플래그를 넘기지 않는다');
  const edit = calls.find((args) => args[1] === 'edit');
  assert.deepEqual(edit.slice(2).filter((arg, i, all) => arg !== '--repo' && all[i - 1] !== '--repo'), ['123', '--parent', '5', '--add-blocked-by', '10', '--add-blocking', '11']);
  assert.ok(calls.indexOf(create) < calls.indexOf(edit));
  const s = gh.state().issues;
  assert.deepEqual([s[123].parent, s[123].blockedBy, s[123].blocking, s[10].blocking, s[11].blockedBy], [5, [10], [11], [123], [123]]);
  const dry = gh.create(withDeps([10], [11]), '--parent', '5', '--dry-run');
  assert.match(dry.stdout, /생성 뒤 연결할 관계: Parent #5, Blocked by #10, Blocking #11/);
});

test('연결이 실패하면 create 는 한 번만 만들고 RELATIONS=incomplete·exit 3, link 재실행으로 채운다(#472)', (t) => {
  const gh = relationsRepo(t, { 5: {}, 10: {} }, { failEdit: 1 });
  const r = gh.create(withDeps([10], []), '--parent', '5');
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stdout, /^ISSUE_NUMBER=123$/m);
  assert.match(r.stdout, /^RELATIONS=incomplete$/m);
  assert.match(r.stderr, /link 123 --parent 5 --repo github\.com\/local\/proj/);
  assert.equal(created(gh.calls()), 1);
  assert.ok(existsSync(path.join(gh.repo, '.issue/123/request.md')));

  const fixed = gh.link('123', '--parent', '5');
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stdout, /^RELATIONS=ok$/m);
  const s = gh.state().issues;
  assert.deepEqual([s[123].parent, s[123].blockedBy], [5, [10]]);

  gh.clear();
  const again = gh.link('#123', '--parent', '5');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^RELATIONS=ok$/m);
  assert.equal(gh.calls().filter((args) => args[1] === 'edit').length, 0, '이미 있는 관계는 다시 걸지 않는다');
  assert.equal(created(gh.calls()), 0);
});

test('관계 연결 실패 시 확인된 관계만 성공으로 출력한다(#490)', async (t) => {
  for (const command of ['create', 'link']) {
    for (const partial of [true, false]) {
      await t.test(`${command} ${partial ? '부분 성공' : '전체 실패'}`, (tt) => {
        const body = withDeps([10], [11]);
        const gh = relationsRepo(tt, { 5: {}, 10: {}, 11: {}, ...(command === 'link' ? { 20: { body } } : {}) },
          partial ? { partialEdit: true } : { failEdit: 1 });
        const number = command === 'create' ? 123 : 20;
        const r = command === 'create' ? gh.create(body, '--parent', '5') : gh.link('20', '--parent', '5');
        assert.equal(r.status, 3, r.stdout + r.stderr);
        assert.match(r.stdout, /^RELATIONS=incomplete$/m);
        assert.doesNotMatch(r.stdout, /^RELATIONS=ok$/m);
        assert.match(r.stderr, /관계 연결이 끝나지 않았다: .*Blocked by #10.*Blocking #11/);
        if (!partial) assert.match(r.stderr, /관계 연결이 끝나지 않았다: Parent #5/);
        assert.match(r.stderr, new RegExp(`link ${number} --parent 5`));
        const issue = gh.state().issues[number];
        assert.deepEqual([issue.parent, issue.blockedBy, issue.blocking], [partial ? 5 : null, [], []]);
        assert.deepEqual(r.stdout.match(/^  관계 연결: .*$/gm) ?? [], partial ? ['  관계 연결: Parent #5'] : []);
      });
    }
  }
});

test('교착·순환·닫힌 Parent·구버전 gh 는 등록 전에 멈춘다(#472)', async (t) => {
  for (const [name, issues, args, pattern, extra = {}] of [
    ['선행이 Parent', { 5: {} }, [withDeps([5], []), '--parent', '5'], /교착/],
    ['선행이 Parent 의 조상', { 5: { parent: 4 }, 4: { subIssues: [5] } }, [withDeps([4], []), '--parent', '5'], /교착: .*#4.*#5/],
    ['Relationships 로만 건 순환', { 10: { blockedBy: [11] }, 11: { blocking: [10] } }, [withDeps([10], [11]), '--no-parent'], /순환한다: 새 이슈, #10, #11/],
    ['닫힌 Parent', { 5: { state: 'CLOSED' } }, [draft, '--parent', '5'], /Parent #5 가 닫혔다/],
    ['없는 Parent', {}, [draft, '--parent', '5'], /Parent #5: 없는 이슈/],
    ['구버전 gh', { 5: {} }, [draft, '--parent', '5'], /gh 가 관계를 지원하지 않는다/, { oldGh: true }],
  ]) {
    await t.test(name, (tt) => {
      const gh = relationsRepo(tt, issues, extra);
      for (const dry of [['--dry-run'], []]) {
        const r = gh.create(...args, ...dry);
        assert.equal(r.status, 2, r.stdout + r.stderr);
        assert.match(r.stderr, pattern);
      }
      assert.equal(created(gh.calls()), 0);
      assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
    });
  }
});

test('link 는 Jira 에서 관계 등록을 건너뛰었다고 출력한다(#472)', (t) => {
  const repo = fixture(t);
  mkdirSync(path.join(repo, '.issue'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/settings.json'), JSON.stringify({ provider: { type: 'jira', jira: {
    baseUrl: 'https://example.invalid', projectKey: 'TEST', email: 'test@example.invalid', tokenEnv: 'TEST_JIRA_TOKEN_MISSING',
  } } }));
  const r = spawnSync(process.execPath, [SCRIPT, 'link', 'TEST-5'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: repo, USERPROFILE: repo, TEST_JIRA_TOKEN_MISSING: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^RELATIONS=skipped$/m);
});

test('link 는 그 이슈 자신의 Blocked by 를 거쳐 생기는 순환을 막는다(#472)', (t) => {
  // #20 은 이미 #30 에 막혀 있고 #30 은 #11 에, #11 의 본문 선행이 #20 이면 #20 → #11(후행) 연결이 순환을 만든다.
  const gh = relationsRepo(t, {
    20: { body: withDeps([], [11]), blockedBy: [30] }, 30: { blocking: [20], blockedBy: [11] }, 11: { blocking: [30] },
  });
  const r = gh.link('20');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /순환한다/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('link 는 기존 Blocked by 를 Parent 조상으로 삼는 교착을 막는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { subIssues: [10], blocking: [20] }, 10: { parent: 5 }, 20: { body: withDeps([], []), blockedBy: [5] },
  });
  const r = gh.link('20', '--parent', '10');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착: .*#5.*#20/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('link 는 기존 Parent 조상을 새 Blocked by 로 연결하는 교착을 막는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { subIssues: [10] }, 10: { parent: 5, subIssues: [20] }, 20: { body: withDeps([5], []), parent: 10 },
  });
  const r = gh.link('20');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착: .*#5.*#20/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('link 는 기존 하위 이슈를 자신에게 막히는 Blocking 으로 연결하지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { body: withDeps([], [20]), subIssues: [10] }, 10: { parent: 5, subIssues: [20] }, 20: { parent: 10 },
  });
  const r = gh.link('5');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착: .*#5.*#20/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('link 는 기존 하위 트리에 교착을 만드는 Parent 변경을 막는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { blocking: [30] }, 20: { subIssues: [30] }, 30: { parent: 20, blockedBy: [5] },
  });
  const r = gh.link('20', '--parent', '5');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착: .*#5.*#30/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('link 는 지원하지 않는 --dry-run 을 받으면 편집 전에 멈춘다(#472)', (t) => {
  const gh = relationsRepo(t, { 10: {}, 20: { body: withDeps([10], []) } });
  const r = gh.link('20', '--dry-run');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--dry-run/);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('create 는 저장소 이름의 대소문자를 무시하되 실제 다른 저장소 관계는 거부한다(#494)', async (t) => {
  for (const [name, issues, args, accepted, error] of [
    ['열린 선행', { 10: {} }, [withDeps([10], []), '--no-parent'], true],
    ['열린 Parent', { 5: {} }, [draft, '--parent', '5'], true],
    ['다른 저장소 선행', { 10: { blockedBy: [11] }, 11: { relationUrl: 'https://github.com/LOCAL/other/issues/11' } }, [withDeps([10], []), '--no-parent'], false, /다른 저장소 선행/],
    ['다른 저장소 Parent', { 5: { parent: 6 }, 6: { relationUrl: 'https://github.com/LOCAL/other/issues/6' } }, [draft, '--parent', '5'], false, /다른 저장소 Parent/],
  ]) {
    await t.test(name, (tt) => {
      for (const dry of [true, false]) {
        const gh = relationsRepo(tt, issues, { repo: 'LOCAL/Proj' });
        const r = gh.create(...args, ...(dry ? ['--dry-run'] : []));
        assert.equal(r.status, accepted ? 0 : 2, r.stdout + r.stderr);
        if (!accepted) assert.match(r.stderr, error);
        assert.equal(created(gh.calls()), accepted && !dry ? 1 : 0);
        if (accepted && !dry) {
          if (name === '열린 선행') assert.deepEqual(gh.state().issues[123].blockedBy, [10]);
          else assert.equal(gh.state().issues[123].parent, 5);
        }
      }
    });
  }
});

test('다른 저장소의 Parent 번호를 현재 저장소 이슈로 조회하지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { relationUrl: 'https://github.com/local/other/issues/5' }, 10: { parent: 5 },
  });
  const r = gh.create(withDeps([], []), '--parent', '10');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /다른 저장소 Parent 사슬을 확인할 수 없다/);
  assert.ok(!gh.calls().some(args => args[0] === 'issue' && args[1] === 'view' && args[2] === '5'));
  assert.equal(created(gh.calls()), 0);
});

test('다른 이슈를 가리키는 관계 링크나 명령 인자를 로컬 번호로 바꾸지 않는다(#472)', (t) => {
  const body = withDeps([5], []).replace('#5', '[#5](https://github.com/local/other/issues/5)');
  const gh = relationsRepo(t, { 5: {}, 20: { body } });
  for (const r of [gh.create(body, '--no-parent'), gh.link('20'), gh.link('https://github.com/local/other/issues/20'),
    gh.create(draft, '--parent', 'https://github.com/local/other/issues/5')]) {
    assert.equal(r.status, 2, r.stdout + r.stderr);
  }
  assert.equal(created(gh.calls()), 0);
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('보이는 관계 섹션만 등록하고 들여쓴 제목도 읽는다(#472)', (t) => {
  const body = withDeps([10], [])
    .replace('## 선행 이슈', '  ## 선행 이슈')
    .replace('## 요구사항', '## 요구사항\n\n```md\n## 선행 이슈\n- #5\n```');
  const gh = relationsRepo(t, { 5: {}, 10: {} });
  const r = gh.create(body, '--no-parent');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(gh.state().issues[123].blockedBy, [10]);
});

test('Parent 조상을 간접 선행으로 기다리는 이슈를 등록하지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { blocking: [9] }, 9: { blockedBy: [5] },
  });
  const r = gh.create(withDeps([9], []), '--parent', '5');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착: .*#5.*#9/);
  assert.equal(created(gh.calls()), 0);
});

test('Parent와 선후 관계가 섞인 교착을 연결 방향과 관계없이 막는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { body: withDeps([], [9]), subIssues: [10] },
    9: { body: withDeps([5], []), blocking: [10] },
    10: { parent: 5, blockedBy: [9] },
  });
  for (const r of [gh.link('5'), gh.link('9')]) {
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /교착/);
  }
  assert.equal(gh.calls().filter((a) => a[1] === 'edit').length, 0);
});

test('Parent의 선행을 상속받아 후행과 교착하는 새 이슈는 등록하지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, { 5: { blockedBy: [9] }, 9: { blocking: [5] } });
  const r = gh.create(withDeps([], [9]), '--parent', '5');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /교착/);
  assert.equal(created(gh.calls()), 0);
});

test('실제 Parent 교체로 교착이 풀리면 link를 허용한다(#472)', (t) => {
  const gh = relationsRepo(t, { 5: { subIssues: [10] }, 7: {}, 10: { parent: 5, body: withDeps([5], []) } });
  const r = gh.link('10', '--parent', '7');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(gh.state().issues[10].parent, 7);
  assert.deepEqual(gh.state().issues[5].subIssues, []);
  assert.deepEqual(gh.state().issues[7].subIssues, [10]);
});

test('외부 저장소를 거치는 관계 순환을 확인할 수 없으면 편집하지 않는다(#472)', (t) => {
  const gh = relationsRepo(t, {
    5: { body: withDeps([], [10]), blockedBy: [7] },
    7: { relationUrl: 'https://github.com/local/other/issues/7' },
    10: { body: withDeps([5], []), parent: 7 },
  });
  for (const r of [gh.link('5'), gh.link('10')]) {
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /다른 저장소/);
  }
  assert.ok(!gh.calls().some(args => args[0] === 'issue' && args[1] === 'edit'));
});
