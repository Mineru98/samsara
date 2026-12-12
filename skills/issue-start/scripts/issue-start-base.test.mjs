import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../../../scripts/test-helpers/disable-herdr.mjs';
import { affectedPaths } from './issue-start.mjs';
import { journalDir, listOperations } from './issue-journal.mjs';

// TMPDIR 이 다른 git 저장소 안에 있어도 테스트가 만든 임시 폴더에서 그 저장소를 찾지 않게 한다.
process.env.GIT_CEILING_DIRECTORIES = tmpdir();

const SCRIPT = fileURLToPath(new URL('./issue-start.mjs', import.meta.url));
const STALE = 'dev/0.4.0-alpha';

/**
 * #471: worktree 는 착수 게이트를 트래커에 실시간으로 묻는다. `issue view` 만 열린 이슈·빈 관계(관계 필드를 물으면)로 답하고
 * 나머지 명령은 실제 gh 로 넘기는 가짜 gh 를 basePath 앞에 둔 PATH. 게이트와 무관한 테스트가 네트워크 없이 ready 를 받는다.
 */
function gateGhPath(basePath = process.env.PATH) {
  const bin = mkdtempSync(path.join(tmpdir(), 'gate-gh-'));
  process.on('exit', () => rmSync(bin, { recursive: true, force: true }));
  const real = spawnSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8', env: { ...process.env, PATH: basePath } }).stdout.trim();
  writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "api --hostname" ] && exit 0',
    'if [ "$1 $2" = "issue view" ]; then',
    '  case "$*" in',
    '    *blockedBy*) printf \'{"url":"https://github.com/o/r/issues/%s","parent":null,"subIssues":{"nodes":[],"totalCount":0},"blockedBy":{"nodes":[],"totalCount":0},"blocking":{"nodes":[],"totalCount":0}}\\n\' "$3" ;;',
    '    *) printf \'{"number":%s,"title":"t","state":"OPEN","body":"","labels":[],"url":"https://github.com/o/r/issues/%s"}\\n\' "$3" "$3" ;;',
    '  esac',
    '  exit 0',
    'fi',
    real ? `exec "${real}" "$@"` : 'exit 1',
  ].join('\n'), { mode: 0o755 });
  return `${bin}${path.delimiter}${basePath}`;
}
const GATE_PATH = gateGhPath();

function sh(cwd, cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** 원격에 main(skills/herdr-orch 있음)·dev/0.4.0-alpha(없음)가 있는 저장소. */
function fixture(t) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-start-base-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.issue'), { recursive: true });
  // native Provider 의 흐름을 본다. 미설정은 장비에 wt 가 있으면 Worktrunk 를 고르므로 명시한다(#435).
  writeFileSync(path.join(home, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"},"git":{"provider":"native"}}\n');
  const env = {
    ...process.env, HOME: home, PATH: GATE_PATH,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  const repo = path.join(dir, 'repo');
  const g = (...args) => assert.equal(sh(repo, 'git', args, env).code, 0, args.join(' '));
  sh(dir, 'git', ['init', '--bare', '-b', 'main', path.join(dir, 'origin.git')], env);
  sh(dir, 'git', ['init', '-b', 'main', repo], env);
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  mkdirSync(path.join(repo, 'skills/issue-start'), { recursive: true });
  writeFileSync(path.join(repo, 'skills/issue-start/a.md'), 'a\n');
  g('add', '-A'); g('commit', '-m', 'init');
  // gate 기록은 origin 설정값을 판정 대상으로 본다(#518). 가짜 gh 의 o/r 로 적고 실제 전송은 로컬 bare 로 보낸다.
  g('remote', 'add', 'origin', 'https://github.com/o/r.git');
  g('config', `url.${path.join(dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git');
  g('push', 'origin', 'main'); g('push', 'origin', `main:${STALE}`);
  mkdirSync(path.join(repo, 'skills/herdr-orch'));
  writeFileSync(path.join(repo, 'skills/herdr-orch/SKILL.md'), 'x\n');
  g('add', '-A'); g('commit', '-m', 'herdr'); g('push', 'origin', 'main');
  g('fetch', 'origin'); g('remote', 'set-head', 'origin', 'main');

  mkdirSync(path.join(repo, '.issue/129'), { recursive: true });
  writeFileSync(path.join(repo, '.issue/129/issue.json'), JSON.stringify({
    number: 129,
    labels: [{ name: 'bug' }],
    body: '## 영향 범위 (추정)\n\n- `skills/herdr-orch/SKILL.md` — 탭 감시\n- `skills/herdr-orch/new.mjs` (신규)\n',
  }));
  const setBody = (n, body) => {
    mkdirSync(path.join(repo, `.issue/${n}`), { recursive: true });
    writeFileSync(path.join(repo, `.issue/${n}/issue.json`), JSON.stringify({ number: n, labels: [], body }));
  };
  const settings = path.join(repo, '.issue/settings.json');
  const setBase = (b) => writeFileSync(settings, JSON.stringify({ git: { baseBranch: b, detectedAt: '2026-09-28T00:00:00.000Z' } }));
  const run = (...args) => sh(repo, process.execPath, [SCRIPT, ...args], env);
  const runIn = (cwd, ...args) => sh(cwd, process.execPath, [SCRIPT, ...args], env);
  return { dir, repo, settings, setBase, setBody, run, runIn };
}

test('affectedPaths 는 영향 범위 섹션의 경로만 뽑는다', () => {
  const body = [
    '## 배경', '`skills/other/x.md` 는 섹션 밖', '',
    '## 영향 범위 (추정)',
    '- `skills/a/b.mjs:12` — 줄 번호', '- `./docs/c.md`', '- `skills/d/` 디렉터리',
    '- `base --set` 명령, `https://x.y/z`, `noslash`',
    '### 하위 제목', '- `skills/e.mjs#L10`, `skills/f.mjs:10:5`, `skills/g.mjs::fn`',
    '- `~/.issue/settings.json`, `/etc/hosts`, `--after/--before`',
    '## 참고', '- `skills/after/x.md`',
  ].join('\n');
  assert.deepEqual(affectedPaths(body), [
    'skills/a/b.mjs', 'docs/c.md', 'skills/d', 'noslash', 'skills/e.mjs', 'skills/f.mjs', 'skills/g.mjs',
  ]);
  assert.deepEqual(affectedPaths('## 영향범위\n- `a/b`'), ['a/b']);
  assert.deepEqual(affectedPaths('## 영향 범위\n```sh\n# 주석\n```\n- `src/b.ts`'), ['src/b.ts']);
  assert.deepEqual(affectedPaths('본문에 섹션 없음'), []);
  assert.deepEqual(
    affectedPaths('## 영향 범위\n- `README.md`, `package.json`, `.gitignore`, `Makefile`, `Dockerfile`, `LICENSE:3`, `.`, `fn()`'),
    ['README.md', 'package.json', '.gitignore', 'Makefile', 'Dockerfile', 'LICENSE'],
  );
  assert.deepEqual(
    affectedPaths('## 영향 범위\n- `skills/*/scripts/issue-tracker.mjs`, `src/**/*.ts`, `skills/{a,b}/x.mjs`, `*.config.js`'),
    ['skills/*/scripts/issue-tracker.mjs', 'src/**/*.ts', 'skills/{a,b}/x.mjs', '*.config.js'],
  );
});

test('낡은 기준 브랜치 판정은 확장자 없는 루트 파일도 보고, 어디에도 없는 식별자는 근거로 삼지 않는다', (t) => {
  const f = fixture(t);
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  writeFileSync(path.join(f.repo, 'Makefile'), 'all:\n');
  for (const args of [['add', 'Makefile'], ['commit', '-m', 'make'], ['push', 'origin', 'main']]) {
    assert.equal(sh(f.repo, 'git', args, env).code, 0, args.join(' '));
  }
  f.setBody(130, '## 영향 범위\n\n- `Makefile`\n- `scanDiff`\n');
  f.setBase(STALE);

  const r = f.run('worktree', '130', '--slug', 'make', '--no-status');

  assert.equal(r.code, 5, r.err);
  assert.match(r.out, /^BASE_PATHS_MISSING=Makefile$/m);
});

test('낡은 기준 브랜치에 영향 경로가 없으면 워크트리를 만들기 전에 멈춘다', (t) => {
  const f = fixture(t);
  f.setBase(STALE);
  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(r.code, 5, r.err);
  assert.match(r.out, /BASE_PATHS_MISSING=skills\/herdr-orch\/SKILL\.md/);
  assert.match(r.out, /BASE_CANDIDATE=main/);
  assert.equal(existsSync(path.join(f.dir, 'repo-issue-129')), false);
  assert.notEqual(sh(f.repo, 'git', ['show-ref', '--verify', '--quiet', 'refs/heads/fix/129-herdr-tab']).code, 0);

  const allowed = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status', '--allow-missing-paths');
  assert.equal(allowed.code, 0, allowed.err);
});

test('bare 주 저장소에서 낡은 기준을 알릴 때 기준 출처로 실제 설정 파일 위치를 보여 준다', (t) => {
  const f = fixture(t);
  const bare = path.join(f.dir, 'bare.git');
  const wt = path.join(f.dir, 'bare-wt');
  assert.equal(sh(f.dir, 'git', ['clone', '-q', '--bare', path.join(f.dir, 'origin.git'), bare]).code, 0);
  assert.equal(sh(bare, 'git', ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']).code, 0);
  assert.equal(sh(bare, 'git', ['remote', 'set-url', 'origin', 'https://github.com/o/r.git']).code, 0);
  assert.equal(sh(bare, 'git', ['config', `url.${path.join(f.dir, 'origin.git')}.insteadOf`, 'https://github.com/o/r.git']).code, 0);
  assert.equal(sh(bare, 'git', ['fetch', '-q', 'origin']).code, 0);
  assert.equal(sh(bare, 'git', ['worktree', 'add', '-q', wt, 'main']).code, 0);
  const settings = path.join(realpathSync(bare), 'samsara', 'settings.json');
  mkdirSync(path.dirname(settings));
  writeFileSync(settings, JSON.stringify({ git: { baseBranch: STALE, detectedAt: '2026-09-28T00:00:00.000Z' } }));
  mkdirSync(path.join(wt, '.issue/129'), { recursive: true });
  writeFileSync(path.join(wt, '.issue/129/issue.json'), readFileSync(path.join(f.repo, '.issue/129/issue.json')));

  const r = f.runIn(wt, 'worktree', '129', '--slug', 'herdr-tab', '--no-status');

  assert.equal(r.code, 5, r.err);
  assert.ok(r.err.includes(`  기준 출처: ${settings} git.baseBranch (기록 시각 2026-09-28T00:00:00.000Z)`), r.err);
});

test('origin/HEAD 가 없어도 main 으로 폴백해 낡은 기준을 잡는다', (t) => {
  const f = fixture(t);
  assert.equal(spawnSync('git', ['remote', 'set-head', 'origin', '-d'], { cwd: f.repo }).status, 0);
  f.setBase(STALE);
  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(r.code, 5, r.err);
  assert.match(r.out, /BASE_CANDIDATE=main/);
});

test('어느 브랜치에도 없는 경로(새 파일·상대 경로)만 빠지면 막지 않는다', (t) => {
  const f = fixture(t);
  f.setBase(STALE);
  f.setBody(7, '## 영향 범위\n- `scripts/new-check.mjs` (신규)\n- `references/worktree.md`\n- `skills/issue-start/a.md`\n');
  const stale = f.run('worktree', '7', '--slug', 'x', '--no-status');
  assert.equal(stale.code, 0, stale.err);

  f.setBase('main');
  f.setBody(8, '## 영향 범위\n- `skills/herdr-orch/SKILL.md`\n- `skills/herdr-orch/new.mjs` (신규)\n');
  const ok = f.run('worktree', '8', '--slug', 'y', '--no-status');
  assert.equal(ok.code, 0, ok.err);
});

test('base --set 으로 기준을 고치면 바로 워크트리가 만들어진다', (t) => {
  const f = fixture(t);
  f.setBase(STALE);
  const set = f.run('base', '--set', 'main');
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /^BASE=main$/m);
  assert.match(set.out, /^SOURCE=project$/m);
  assert.equal(JSON.parse(readFileSync(f.settings, 'utf8')).git.baseBranch, 'main');

  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(path.join(f.dir, 'repo-issue-129/skills/herdr-orch/SKILL.md')));

  const bad = f.run('base', '--set', 'no-such-branch');
  assert.notEqual(bad.code, 0);
  assert.notEqual(f.run('base', '--set').code, 0);
  assert.notEqual(f.run('base', '--set', '--upload-pack=touch pwned').code, 0);
  assert.notEqual(f.run('base', '--default').code, 0);
  assert.equal(JSON.parse(readFileSync(f.settings, 'utf8')).git.baseBranch, 'main');
});

test('base 는 --default 와 --set 을 모두 검사한 뒤에만 설정을 쓴다', (t) => {
  const f = fixture(t);
  const userSettings = path.join(f.dir, 'home', '.issue', 'settings.json');
  const before = readFileSync(userSettings, 'utf8');
  const r = f.run('base', '--default', 'main', '--set', 'a b');
  assert.equal(r.code, 2);
  assert.match(r.err, /^✗ --set 에 올바른 브랜치 이름이 필요하다: a b\n\n사용법:/);
  assert.equal(readFileSync(userSettings, 'utf8'), before, '사용자 설정이 그대로다');
});

test('base 는 기록이 없으면 원격에서 판별해 SOURCE=detected 로 남긴다', (t) => {
  const f = fixture(t);
  const r = f.run('base');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^BASE=main$/m);
  assert.match(r.out, /^SOURCE=detected$/m);
  assert.match(f.run('base').out, /^SOURCE=project$/m);
});

test('base 는 .issue 가 무시 대상이 아니어서 기록을 못 해도 SOURCE=detected 다', (t) => {
  const f = fixture(t);
  rmSync(path.join(f.repo, '.gitignore'));
  const r = f.run('base');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^SOURCE=detected$/m);
  assert.doesNotMatch(r.out, /DEFAULT_BASE_UNSET/);
});

test('워크트리에서도 주 체크아웃의 기준 브랜치 기록을 읽고 쓰며 주 체크아웃 브랜치는 그대로다', (t) => {
  const f = fixture(t);
  const branchOf = (cwd) => sh(cwd, 'git', ['branch', '--show-current']).out.trim();
  const wt = path.join(f.dir, 'repo-issue-9');
  const wtSettings = path.join(wt, '.issue/settings.json');
  assert.equal(f.run('base', '--set', STALE).code, 0);
  assert.equal(sh(f.repo, 'git', ['worktree', 'add', '-b', 'fix/9-x', wt, `origin/${STALE}`]).code, 0);
  assert.equal(branchOf(f.repo), 'main');

  const base = f.runIn(wt, 'base');
  assert.equal(base.code, 0, base.err);
  assert.match(base.out, new RegExp(`^BASE=${STALE}$`, 'm'));
  assert.match(base.out, /^SOURCE=project$/m);

  // 주 체크아웃은 main 에 있고 기준은 STALE 이다. 어디서 실행해도 같은 판정으로 건너뛴다.
  const fromWt = JSON.parse(f.runIn(wt, 'sync-base').out);
  const fromMain = JSON.parse(f.run('sync-base').out);
  assert.equal(fromWt.base, STALE);
  assert.equal(fromWt.skipped, 'other-branch');
  assert.deepEqual(fromWt, fromMain);
  assert.equal(existsSync(wtSettings), false);

  const set = f.runIn(wt, 'base', '--set', 'main');
  assert.equal(set.code, 0, set.err);
  assert.equal(JSON.parse(readFileSync(f.settings, 'utf8')).git.baseBranch, 'main');
  assert.match(f.run('base').out, /^BASE=main$/m);
  assert.equal(existsSync(wtSettings), false);

  assert.equal(branchOf(f.repo), 'main');
  assert.equal(branchOf(wt), 'fix/9-x');
});

/** Journal 디렉터리의 파일 이름과 내용 전체. 없으면 null. */
function journalSnapshot(repo) {
  const dir = journalDir(repo);
  if (!existsSync(dir)) return null;
  return readdirSync(dir).sort().map((name) => [name, readFileSync(path.join(dir, name), 'utf8')]);
}

function journalRecords(repo) {
  return listOperations(repo).map((entry) => {
    assert.equal(entry.error, undefined, entry.file);
    return entry.record;
  });
}

test('워크트리 생성은 journal 에 completed 로 남고 dry-run 은 journal 을 바꾸지 않는다', (t) => {
  const saved = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'journal-test-token-value-0123456789';
  t.after(() => { if (saved === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = saved; });
  const f = fixture(t);
  f.setBase('main');

  const dry = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status', '--dry-run');
  assert.equal(dry.code, 0, dry.err);
  assert.equal(journalSnapshot(f.repo), null);

  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(r.code, 0, r.err);
  const [op] = journalRecords(f.repo);
  const head = sh(f.repo, 'git', ['rev-parse', 'fix/129-herdr-tab']).out.trim();
  assert.equal(op.operationType, 'worktree-create');
  assert.equal(op.status, 'completed');
  assert.deepEqual(op.history.map((h) => h.status), ['requested', 'prepared', 'running', 'completed']);
  assert.equal(op.branch, 'fix/129-herdr-tab');
  assert.equal(op.headAfter, head);
  assert.equal(op.expectedBaseSha, sh(f.repo, 'git', ['rev-parse', 'origin/main']).out.trim());
  assert.equal(op.observedState.worktreeRegistered, true);

  const before = journalSnapshot(f.repo);
  f.setBody(130, '');
  for (const args of [['129', '--slug', 'herdr-tab'], ['130', '--slug', 'other']]) {
    const again = f.run('worktree', ...args, '--no-status', '--dry-run');
    assert.equal(again.code, 0, again.err);
  }
  assert.deepEqual(journalSnapshot(f.repo), before);

  const reused = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(reused.code, 0, reused.err);
  assert.deepEqual(journalSnapshot(f.repo), before);

  const raw = before.map(([, text]) => text).join('\n');
  assert.equal(raw.includes(process.env.GH_TOKEN), false);
  assert.equal(raw.includes('"env"'), false);
});

test('git worktree add 가 브랜치를 만든 뒤 실패하면 failed 가 아니라 recovery-required 로 남는다', (t) => {
  const f = fixture(t);
  f.setBase('main');
  const hooks = path.join(f.dir, 'hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(sh(f.repo, 'git', ['config', 'core.hooksPath', hooks]).code, 0);

  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.notEqual(r.code, 0);
  const [op] = journalRecords(f.repo);
  assert.equal(op.status, 'recovery-required');
  assert.equal(op.recoveryRequired, true);
  assert.equal(op.errorCode, 'ADD_FAILED');
  assert.equal(op.observedState.branchExists, true);
});

test('아무것도 바꾸기 전에 멈춘 생성은 failed 로 남는다', (t) => {
  const f = fixture(t);
  f.setBase('main');
  f.setBody(7, '본문만 있다\n');
  mkdirSync(path.join(f.dir, 'repo-issue-7'));
  const taken = f.run('worktree', '7', '--slug', 'taken', '--no-status');
  assert.equal(taken.code, 1);

  f.setBase(STALE);
  const stale = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(stale.code, 5, stale.err);

  const byIssue = Object.fromEntries(journalRecords(f.repo).map((op) => [op.issueId, op]));
  assert.equal(byIssue[7].status, 'failed');
  assert.equal(byIssue[7].errorCode, 'PATH_EXISTS');
  assert.equal(byIssue[129].status, 'failed');
  assert.equal(byIssue[129].errorCode, 'PROCESS_EXITED');
  assert.deepEqual(byIssue[129].history.map((h) => h.status), ['requested', 'prepared', 'failed']);
});

/** post-checkout hook 을 건다. 워크트리를 만든 뒤, 결과를 provider 가 확인하기 전에 돈다. */
function hook(f, script) {
  const hooks = path.join(f.dir, 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  assert.equal(sh(f.repo, 'git', ['config', 'core.hooksPath', hooks]).code, 0);
}

test('워크트리를 만든 뒤 journal 기록이 실패해도 경고만 내고 .issue 복사와 출력은 이어진다', (t) => {
  const f = fixture(t);
  f.setBase('main');
  hook(f, 'common=$(git rev-parse --path-format=absolute --git-common-dir)\nfor r in "$common"/samsara/journal/*.json; do printf "{" > "$r"; done\nexit 0');

  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.equal(r.code, 0, r.err);
  const wt = path.join(f.dir, 'repo-issue-129');
  assert.match(r.out, new RegExp(`^WORKTREE_PATH=${wt}$`, 'm'));
  assert.ok(existsSync(path.join(wt, '.issue/129/issue.json')));
  assert.match(r.err, /journal/);
  assert.equal(listOperations(f.repo)[0].error, 'JOURNAL_CORRUPT');
});

test('실패 뒤 실제 상태를 조회하지 못하면 failed 가 아니라 interrupted 로 남는다', (t) => {
  const f = fixture(t);
  f.setBase('main');
  const head = path.join(f.repo, '.git', 'HEAD');
  const original = readFileSync(head, 'utf8');
  hook(f, 'common=$(git rev-parse --path-format=absolute --git-common-dir)\necho broken > "$common/HEAD"\nexit 1');

  const r = f.run('worktree', '129', '--slug', 'herdr-tab', '--no-status');
  assert.notEqual(r.code, 0);
  writeFileSync(head, original);
  const [op] = journalRecords(f.repo);
  assert.equal(op.status, 'interrupted');
  assert.equal(op.errorCode, 'ADD_FAILED');
  assert.equal(op.observedState, null);
  assert.deepEqual(op.history.map((h) => h.status), ['requested', 'prepared', 'running', 'interrupted']);
});
