import '../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const sandbox = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'worktree-environment-'));
process.env.HOME = path.join(sandbox, 'home');
mkdirSync(path.join(process.env.HOME, '.issue'), { recursive: true });
process.on('exit', () => rmSync(sandbox, { recursive: true, force: true }));

const env = await import('./worktree-environment.mjs');
const { resolveSetting } = await import('./issue-common.mjs');
const CAPTURE = fileURLToPath(new URL('./capture.mjs', import.meta.url));

const ON = { hooksEnabled: true, autoSetup: true };
const OFF = { hooksEnabled: false, autoSetup: false };

function git(cwd, ...args) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** 원본 체크아웃(main)과 이슈 7 워크트리. wt.toml 은 커밋된 프로젝트 설정이다. */
function fixture(t, { hooks = null, files = {} } = {}) {
  const dir = mkdtempSync(path.join(sandbox, 'repo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n.issue/\ncache/\n');
  writeFileSync(path.join(main, 'README.md'), 'x\n');
  if (hooks !== null) {
    mkdirSync(path.join(main, '.config'));
    writeFileSync(path.join(main, '.config', 'wt.toml'), hooks);
  }
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(main, rel)), { recursive: true });
    writeFileSync(path.join(main, rel), body);
  }
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'init');
  const worktree = path.join(dir, 'wt-7');
  git(main, 'worktree', 'add', '-q', '-b', 'feat/7-x', worktree);
  mkdirSync(path.join(worktree, '.issue', '7'), { recursive: true });
  const setup = (settings = ON, extra = {}) => env.setupEnvironment({
    worktree, issue: 7, source: main, settings, ...extra,
  });
  return { dir, main, worktree, setup };
}

const approve = (f, label = 'pre-start', opts) => {
  const hook = env.readProjectHooks(f.worktree).hooks.find((h) => env.hookLabel(h) === label);
  return env.approveHook(f.worktree, hook, opts);
};

/** 지금 규칙으로는 승인할 수 없는 예전 기록을 승인 파일에 직접 더한다. */
const addLegacyCache = (f, relPath) => {
  const approvals = env.readApprovals(f.main);
  approvals.cache.push({ path: relPath, approvedAt: '2026-01-01T00:00:00.000Z' });
  mkdirSync(path.dirname(env.approvalsPath(f.main)), { recursive: true });
  writeFileSync(env.approvalsPath(f.main), JSON.stringify(approvals));
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 정리된 프로세스도 init 이 회수할 때까지 잠깐 좀비로 보인다. 그 시간만큼 기다린 뒤 판정한다. */
async function gone(pid, ms = 3000) {
  assert.ok(pid > 1, `pid 가 기록됐다: ${pid}`);
  const by = Date.now() + ms;
  while (alive(pid) && Date.now() < by) await new Promise((resolve) => { setTimeout(resolve, 50); });
  return !alive(pid);
}

test('wt.toml 은 지원 hook(pre-start) 의 문자열·표 형식만 실행 대상으로 읽고 나머지는 이유와 함께 보고한다', () => {
  const parsed = env.parseProjectHooks([
    '# comment',
    'pre-start = "npm ci" # trailing',
    'post-start = "npm run dev"',
    'pre-remove.x = "y"',
    '[pre-start]',
    "build = 'make build'",
    'tpl = "cd {{ worktree_path }}"',
    'tpl2 = "{% if x %}y{% endif %}"',
    'multi = """',
    '[list]',
    'full = true',
    'pre-start = "ignored: list.pre-start"',
  ].join('\n'));
  assert.deepEqual(parsed.hooks.map((h) => [h.type, h.name, h.command]), [
    ['pre-start', null, 'npm ci'],
    ['pre-start', 'build', 'make build'],
  ]);
  assert.deepEqual(parsed.unsupported.map((u) => [u.type, u.name, u.reason]), [
    ['post-start', null, 'hook-type-unverified'],
    ['pre-remove', null, 'unparseable'],
    ['pre-start', 'tpl', 'template'],
    ['pre-start', 'tpl2', 'template'],
    ['pre-start', 'multi', 'unparseable'],
  ]);
});

test('설정 git.worktrunk.hooksEnabled·autoSetup 은 기본 false 이고 override 로 켤 수 없다', () => {
  for (const key of ['git.worktrunk.hooksEnabled', 'git.worktrunk.autoSetup']) {
    assert.deepEqual(resolveSetting(key, { settings: {} }), { value: false, source: 'default' });
    assert.throws(() => resolveSetting(key, { override: true }), /override/);
  }
});

test('T15 승인 기록이 없는 hook 은 실행하지 않고 HOOK_NOT_APPROVED 로 남긴다. Worktrunk 승인과 --yes 는 승인으로 보지 않는다', async (t) => {
  const marker = path.join(sandbox, `t15-${process.pid}`);
  const f = fixture(t, { hooks: `pre-start = "touch ${marker}"\n` });
  mkdirSync(path.join(process.env.HOME, '.config', 'worktrunk'), { recursive: true });
  writeFileSync(path.join(process.env.HOME, '.config', 'worktrunk', 'approvals.toml'), `[projects."x"]\napproved-commands = ["touch ${marker}"]\n`);
  t.after(() => rmSync(path.join(process.env.HOME, '.config'), { recursive: true, force: true }));

  const record = await f.setup();
  assert.equal(record.status, 'failed');
  assert.equal(record.errorCode, 'HOOK_NOT_APPROVED');
  assert.deepEqual(record.hooks.map((h) => [h.type, h.outcome]), [['pre-start', 'not-approved']]);
  assert.equal(existsSync(marker), false, 'hook 이 실행되지 않았다');
  assert.deepEqual(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'HOOK_NOT_APPROVED');
});

test('T15 승인 뒤 명령이 바뀌면 승인이 무효이고, 같은 명령이면 실행된다', async (t) => {
  const marker = path.join(sandbox, `t15b-${process.pid}`);
  t.after(() => rmSync(marker, { force: true }));
  const f = fixture(t, { hooks: `pre-start = "touch ${marker}"\n` });
  approve(f);
  writeFileSync(path.join(f.worktree, '.config', 'wt.toml'), `pre-start = "touch ${marker}; echo changed"\n`);
  git(f.worktree, 'commit', '-qam', 'change hook');
  assert.equal((await f.setup()).errorCode, 'HOOK_NOT_APPROVED');
  assert.equal(existsSync(marker), false);

  approve(f);
  rmSync(env.environmentPath(f.worktree, 7));
  const record = await f.setup();
  assert.equal(record.status, 'completed', JSON.stringify(record));
  assert.deepEqual(record.hooks.map((h) => [h.type, h.outcome]), [['pre-start', 'ran']]);
  assert.equal(existsSync(marker), true);
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).ok, true);
});

test('승인 기록은 저장소 트리 밖(git common dir)에 있어 워크트리 파일로 만들어지지 않는다', (t) => {
  const f = fixture(t, { hooks: 'pre-start = "true"\n' });
  approve(f);
  const file = env.approvalsPath(f.worktree);
  assert.equal(file.startsWith(path.join(f.main, '.git')), true, file);
  assert.equal(git(f.worktree, 'status', '--porcelain', '--', '.', ':(exclude).issue'), '');
});

test('T14 hook 이 실패하면 HOOK_FAILED 로 남고 before 증거·구현 진입이 막힌다. 로그는 secret 을 가린다', async (t) => {
  const fakeToken = `ghp_${'a'.repeat(36)}`;
  const bearer = 'example-bearer-0123456789';
  const credentials = 'example-user:example-password';
  const f = fixture(t, {
    hooks: `pre-start = "echo token=$MY_API_TOKEN ${fakeToken}; echo Bearer ${bearer}; echo https://${credentials}@example.invalid; exit 3"\n`,
  });
  approve(f);
  const record = await f.setup(ON, { env: { ...process.env, MY_API_TOKEN: 'super-secret-value-123' } });
  assert.equal(record.status, 'failed');
  assert.equal(record.errorCode, 'HOOK_FAILED');
  assert.deepEqual(record.hooks.map((h) => [h.outcome, h.reason, h.exitCode]), [['failed', 'exit-code', 3]]);
  const log = readFileSync(path.join(f.worktree, record.hooks[0].log), 'utf8');
  for (const secret of ['super-secret-value-123', fakeToken, bearer, credentials]) {
    assert.ok(!log.includes(secret), `hook log exposes ${secret}`);
  }
  assert.match(log, /\[REDACTED\]/);
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'HOOK_FAILED');
});

test('T14 시간 제한을 넘긴 hook 은 그룹째 정리되고 HOOK_FAILED(timeout) 다', async (t) => {
  const pidFile = path.join(sandbox, `t14-${process.pid}.pid`);
  const f = fixture(t, { hooks: `pre-start = "echo $$ > ${pidFile}; sleep 30"\n` });
  approve(f, 'pre-start', { timeoutMs: 300 });
  const record = await f.setup();
  assert.equal(record.errorCode, 'HOOK_FAILED');
  assert.equal(record.hooks[0].reason, 'timeout');
  assert.equal(await gone(Number(readFileSync(pidFile, 'utf8'))), true);
});

test('T48 hook 이 백그라운드 프로세스를 남기면 시작을 완료로 보지 않고, 그 프로세스만 정리한 뒤 실패로 막는다', async (t) => {
  const pidFile = path.join(sandbox, `t48-${process.pid}.pid`);
  const f = fixture(t, { hooks: `pre-start = "sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}"\n` });
  approve(f);
  const record = await f.setup();
  assert.equal(record.errorCode, 'HOOK_FAILED');
  assert.equal(record.hooks[0].reason, 'background-process');
  assert.equal(await gone(Number(readFileSync(pidFile, 'utf8'))), true, '남은 백그라운드 프로세스가 정리됐다');
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).ok, false);
});

test('T48 setup 이 끝나기 전에는 before 캡처(capture.mjs)가 BEFORE_BLOCKED 로 막히고, 끝난 뒤에만 통과한다', async (t) => {
  const f = fixture(t, { hooks: 'pre-start = "sleep 1"\n' });
  approve(f);
  const running = f.setup();
  const out = path.join(f.worktree, '.issue', '7', 'evidence', 'before', 'x.webp');
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'SETUP_RUNNING');
  const blocked = spawnSync(process.execPath, [CAPTURE, '--url', 'http://127.0.0.1:9/', '--out', out], { encoding: 'utf8', env: process.env });
  assert.equal(blocked.status, 9, blocked.stderr);
  assert.match(blocked.stdout, /BEFORE_BLOCKED=SETUP_RUNNING/);
  assert.equal(existsSync(path.dirname(out)), false, '아무것도 만들지 않았다');

  assert.equal((await running).status, 'completed');
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).ok, true);
});

test('T48 setup 을 실행한 프로세스가 죽어 running 으로 남은 기록도 before 를 막는다', (t) => {
  const f = fixture(t);
  writeFileSync(env.environmentPath(f.worktree, 7), JSON.stringify({ version: 1, status: 'running', pid: 2 ** 22 + 12345 }));
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'SETUP_INTERRUPTED');
});

test('기록이 없으면 autoSetup 이 꺼진 기본값에서 before 는 그대로 통과하고, 켜져 있으면 SETUP_NOT_RUN 으로 막는다', (t) => {
  const f = fixture(t);
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).ok, true);
  const settings = path.join(process.env.HOME, '.issue', 'settings.json');
  writeFileSync(settings, JSON.stringify({ git: { worktrunk: { autoSetup: true } } }));
  t.after(() => rmSync(settings, { force: true }));
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'SETUP_NOT_RUN');
});

test('hooksEnabled 가 꺼져 있으면 승인된 hook 도 실행하지 않는다', async (t) => {
  const marker = path.join(sandbox, `off-${process.pid}`);
  const f = fixture(t, { hooks: `pre-start = "touch ${marker}"\n` });
  approve(f);
  const record = await f.setup({ hooksEnabled: false, autoSetup: true });
  assert.equal(record.status, 'completed');
  assert.deepEqual(record.hooks, []);
  assert.equal(existsSync(marker), false);
});

test('지원하지 않는 hook 종류(post-start)는 실행하지 않고 보고만 한다', async (t) => {
  const marker = path.join(sandbox, `post-${process.pid}`);
  const f = fixture(t, { hooks: `post-start = "touch ${marker}"\n` });
  const record = await f.setup();
  assert.equal(record.status, 'completed');
  assert.deepEqual(record.hooks.map((h) => [h.type, h.outcome, h.reason]), [['post-start', 'unsupported', 'hook-type-unverified']]);
  assert.equal(existsSync(marker), false);
});

test('hook 이 추적 파일을 바꾸면 소스 트리 무결성 실패(SOURCE_TREE_CHANGED)로 막는다', async (t) => {
  const f = fixture(t, { hooks: 'pre-start = "echo changed >> README.md"\n' });
  approve(f);
  const record = await f.setup();
  assert.equal(record.errorCode, 'SOURCE_TREE_CHANGED');
  assert.match(record.integrity.after.status, /README\.md/);
});

test('T49 cache 는 승인된 무시 경로만 복사하고 .issue·secret·밖을 가리키는 링크·기존 파일은 옮기지 않는다', async (t) => {
  const f = fixture(t);
  const nm = path.join(f.main, 'node_modules');
  mkdirSync(path.join(nm, 'pkg', '.issue', '9', 'evidence'), { recursive: true });
  writeFileSync(path.join(nm, 'pkg', 'index.js'), 'module.exports = 1;\n');
  writeFileSync(path.join(nm, 'pkg', '.issue', '9', 'evidence', 'x.txt'), 'other evidence\n');
  writeFileSync(path.join(nm, 'pkg', '.env'), 'TOKEN=x\n');
  writeFileSync(path.join(nm, 'pkg', '.env.local'), 'TOKEN=x\n');
  writeFileSync(path.join(nm, 'pkg', 'server.pem'), 'key\n');
  writeFileSync(path.join(nm, '.npmrc'), '//registry/:_authToken=x\n');
  mkdirSync(path.join(nm, '.bin'));
  symlinkSync('../pkg/index.js', path.join(nm, '.bin', 'pkg'));
  symlinkSync(path.join(f.main, 'README.md'), path.join(nm, 'outside-link'));
  mkdirSync(path.join(f.main, 'cache'));
  writeFileSync(path.join(f.main, 'cache', 'a'), 'main\n');
  mkdirSync(path.join(f.worktree, 'cache'));
  writeFileSync(path.join(f.worktree, 'cache', 'a'), 'mine\n');

  for (const bad of ['.issue', '.issue/7', '.env', 'config/.env.local', 'keys/id_rsa', '../x', '/abs']) {
    assert.throws(() => env.approveCache(f.worktree, bad), /승인할 수 없다/, bad);
  }
  env.approveCache(f.worktree, 'node_modules');
  env.approveCache(f.worktree, 'cache');
  addLegacyCache(f, 'README.md');

  const record = await f.setup(OFF);
  const byPath = Object.fromEntries(record.cache.map((c) => [c.path, c]));
  assert.equal(byPath.node_modules.outcome, 'copied');
  assert.equal(byPath.cache.outcome, 'skipped-exists');
  assert.deepEqual([byPath['README.md'].outcome, byPath['README.md'].reason], ['denied', 'tracked-or-not-ignored']);
  assert.equal(record.errorCode, 'CACHE_DENIED');

  const copied = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
    copied.push(path.relative(f.worktree, path.join(d, e.name)));
    if (e.isDirectory()) walk(path.join(d, e.name));
  });
  walk(path.join(f.worktree, 'node_modules'));
  assert.deepEqual(copied.sort(), ['node_modules/.bin', 'node_modules/.bin/pkg', 'node_modules/pkg', 'node_modules/pkg/index.js']);
  assert.equal(byPath.node_modules.linksSkipped, 1);
  assert.equal(readFileSync(path.join(f.worktree, 'cache', 'a'), 'utf8'), 'mine\n', '기존 파일을 덮어쓰지 않았다');
  assert.equal(readFileSync(path.join(f.worktree, 'node_modules', '.bin', 'pkg'), 'utf8'), 'module.exports = 1;\n');
});

test('#351 cache 승인은 주 체크아웃에 있고 git 이 무시하는 경로만 기록한다', (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  symlinkSync(f.dir, path.join(f.main, 'node_modules', 'link'));
  for (const [bad, reason] of [['README.md', 'tracked-or-not-ignored'], ['does-not-exist', 'missing'], ['node_modules/none', 'missing'], ['node_modules/link', 'outside']]) {
    assert.throws(() => env.approveCache(f.worktree, bad), new RegExp(`승인할 수 없다\\(${reason}\\)`), bad);
  }
  assert.deepEqual(env.readApprovals(f.worktree).cache, [], '거부한 경로는 기록하지 않는다');
  assert.equal(env.approveCache(f.worktree, 'node_modules/').path, 'node_modules');
  assert.deepEqual(env.readApprovals(f.main).cache.map((c) => c.path), ['node_modules'], '승인은 저장소 전체에 하나다');
});

test('#351 잘못 승인한 cache·hook 을 철회하면 다음 준비가 그 경로·명령을 쓰지 않는다', async (t) => {
  const f = fixture(t, { hooks: 'pre-start = "true"\n' });
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  env.approveCache(f.worktree, 'node_modules');
  approve(f);
  addLegacyCache(f, 'README.md');

  const denied = await f.setup(OFF);
  assert.equal(denied.errorCode, 'CACHE_DENIED');
  env.teardownEnvironment({ worktree: f.worktree, issue: 7 });

  assert.equal(env.revokeCache(f.main, 'README.md'), 1, '주 체크아웃에서 철회한다');
  assert.equal(env.revokeCache(f.main, 'README.md'), 0, '다시 철회해도 오류가 아니다');
  assert.equal(env.revokeHook(f.main, 'pre-start'), 1);
  const left = env.readApprovals(f.main);
  assert.deepEqual([left.hooks, left.cache.map((c) => c.path)], [[], ['node_modules']]);

  const record = await f.setup(OFF);
  assert.deepEqual([record.status, record.cache.map((c) => `${c.path}:${c.outcome}`)], ['completed', ['node_modules:copied']]);
  env.teardownEnvironment({ worktree: f.worktree, issue: 7 });
  const hooked = await f.setup(ON);
  assert.equal(hooked.errorCode, 'HOOK_NOT_APPROVED', '철회한 hook 은 실행하지 않는다');
});

test('T49 워크트리 안 링크가 밖을 가리키면 cache 를 그 너머에 쓰지 않는다', async (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.main, 'node_modules', 'sub'), { recursive: true });
  writeFileSync(path.join(f.main, 'node_modules', 'sub', 'a'), '1');
  const outside = path.join(f.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, path.join(f.worktree, 'node_modules'));
  writeFileSync(path.join(f.main, '.git', 'info', 'exclude'), 'node_modules\n');
  env.approveCache(f.worktree, 'node_modules/sub');
  const record = await f.setup(OFF);
  assert.deepEqual([record.cache[0].outcome, record.cache[0].reason, record.errorCode], ['denied', 'target-outside', 'CACHE_DENIED']);
  assert.deepEqual(readdirSync(outside), []);
});

test('cache 복사가 중간에 실패하면 반쯤 복사한 것을 지우고 CACHE_FAILED 로 닫는다', { skip: process.getuid?.() === 0 ? 'root 는 권한 0 파일도 읽는다' : false }, async (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  writeFileSync(path.join(f.main, 'node_modules', 'b'), '2', { mode: 0o000 });
  env.approveCache(f.worktree, 'node_modules');
  const record = await f.setup(OFF);
  assert.deepEqual([record.status, record.errorCode, record.cache[0].outcome], ['failed', 'CACHE_FAILED', 'failed']);
  assert.equal(existsSync(path.join(f.worktree, 'node_modules')), false);
});

test('준비 중 예외가 나도 기록을 running 으로 두지 않고 SETUP_ERROR 로 닫는다', async (t) => {
  const f = fixture(t);
  mkdirSync(path.dirname(env.approvalsPath(f.worktree)), { recursive: true });
  writeFileSync(env.approvalsPath(f.worktree), '{broken');
  const record = await f.setup();
  assert.deepEqual([record.status, record.errorCode], ['failed', 'SETUP_ERROR']);
  assert.equal(env.readEnvironment(f.worktree, 7).status, 'failed');
});

test('승인 기록의 timeout 을 손으로 범위 밖으로 바꾸면 승인으로 보지 않는다', async (t) => {
  const marker = path.join(sandbox, `tamper-${process.pid}`);
  const f = fixture(t, { hooks: `pre-start = "touch ${marker}"\n` });
  approve(f);
  const file = env.approvalsPath(f.worktree);
  const approvals = JSON.parse(readFileSync(file, 'utf8'));
  approvals.hooks[0].timeoutMs = 2 ** 31;
  writeFileSync(file, JSON.stringify(approvals));
  assert.equal((await f.setup()).errorCode, 'HOOK_NOT_APPROVED');
  assert.equal(existsSync(marker), false);
});

test('teardown 은 손으로 바뀐 기록의 경로가 승인 규칙·워크트리 밖이면 지우지 않는다', (t) => {
  const f = fixture(t);
  const victim = path.join(f.dir, 'victim');
  mkdirSync(victim);
  writeFileSync(env.environmentPath(f.worktree, 7), JSON.stringify({
    version: 1, status: 'completed', cache: [{ path: '../victim', outcome: 'copied' }, { path: '.issue', outcome: 'copied' }], resources: { port: null },
  }));
  const down = env.teardownEnvironment({ worktree: f.worktree, issue: 7 });
  assert.deepEqual(down.removed, []);
  assert.equal(existsSync(victim), true);
  assert.equal(existsSync(path.join(f.worktree, '.issue', '7')), true);
});

test('torn-down 뒤 사용자가 같은 경로를 다시 만들면 다음 teardown 이 지우지 않는다', async (t) => {
  const f = fixture(t);
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  env.approveCache(f.worktree, 'node_modules');
  assert.equal((await f.setup(OFF)).status, 'completed');
  env.teardownEnvironment({ worktree: f.worktree, issue: 7 });
  mkdirSync(path.join(f.worktree, 'node_modules'));
  writeFileSync(path.join(f.worktree, 'node_modules', 'mine'), 'user');
  const again = await f.setup(OFF);
  assert.equal(again.cache[0].outcome, 'skipped-exists');
  assert.deepEqual(env.teardownEnvironment({ worktree: f.worktree, issue: 7 }).removed, []);
  assert.equal(readFileSync(path.join(f.worktree, 'node_modules', 'mine'), 'utf8'), 'user');
});

test('teardown 은 이 setup 이 복사한 cache 와 포트 기록만 되돌린다', async (t) => {
  const f = fixture(t, { hooks: 'pre-start = "true"\n' });
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  mkdirSync(path.join(f.main, 'cache'));
  mkdirSync(path.join(f.worktree, 'cache'));
  writeFileSync(path.join(f.worktree, 'cache', 'keep'), '1');
  env.approveCache(f.worktree, 'node_modules');
  env.approveCache(f.worktree, 'cache');
  approve(f);
  const record = await f.setup();
  assert.equal(record.status, 'completed', JSON.stringify(record));
  assert.equal(Number.isInteger(record.resources.port), true);

  const down = env.teardownEnvironment({ worktree: f.worktree, issue: 7 });
  assert.equal(down.status, 'torn-down');
  assert.deepEqual(down.removed, ['node_modules']);
  assert.equal(existsSync(path.join(f.worktree, 'node_modules')), false);
  assert.equal(existsSync(path.join(f.worktree, 'cache', 'keep')), true);
  assert.equal(existsSync(path.join(f.main, 'node_modules', 'a')), true);
  assert.equal(down.resources.port, null);
});

test('포트는 다른 워크트리가 기록한 포트와 실제로 쓰이는 포트를 피해서 고른다', async (t) => {
  const f = fixture(t);
  const first = await env.allocatePort({ worktree: f.worktree, issue: 7 });
  const other = path.join(f.dir, 'wt-8');
  git(f.main, 'worktree', 'add', '-q', '-b', 'feat/8-x', other);
  mkdirSync(path.join(other, '.issue', '8'), { recursive: true });
  writeFileSync(path.join(other, '.issue', '8', 'environment.json'), JSON.stringify({ status: 'completed', resources: { port: first } }));
  const second = await env.allocatePort({ worktree: f.worktree, issue: 7 });
  assert.notEqual(second, first);

  const server = net.createServer();
  await new Promise((resolve) => { server.listen(second, '127.0.0.1', resolve); });
  t.after(() => server.close());
  const third = await env.allocatePort({ worktree: f.worktree, issue: 7 });
  assert.notEqual(third, first);
  assert.notEqual(third, second);
});

test('hook timeout 은 setTimeout 이 줄이지 않는 하루 이내로만 승인한다', (t) => {
  const f = fixture(t, { hooks: 'pre-start = "true"\n' });
  assert.throws(() => approve(f, 'pre-start', { timeoutMs: 2 ** 31 }), /timeout/);
  assert.throws(() => approve(f, 'pre-start', { timeoutMs: 0 }), /timeout/);
  assert.equal(approve(f, 'pre-start', { timeoutMs: env.MAX_HOOK_TIMEOUT_MS }).timeoutMs, env.MAX_HOOK_TIMEOUT_MS);
});

test('T48 setup 프로세스가 신호로 끝나면 hook 그룹을 정리하고, 남은 running 기록은 before 를 막는다', async (t) => {
  const pidFile = path.join(sandbox, `sig-${process.pid}.pid`);
  const f = fixture(t, { hooks: `pre-start = "echo $$ > ${pidFile}; sleep 30"\n` });
  approve(f);
  const moduleUrl = new URL('./worktree-environment.mjs', import.meta.url).href;
  const script = `const m = await import(${JSON.stringify(moduleUrl)});
await m.setupEnvironment({ worktree: ${JSON.stringify(f.worktree)}, issue: 7, source: ${JSON.stringify(f.main)}, settings: { hooksEnabled: true, autoSetup: true } });`;
  const { spawn } = await import('node:child_process');
  const runner = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: 'ignore' });
  const deadline = Date.now() + 10_000;
  const readPid = () => (existsSync(pidFile) ? Number.parseInt(readFileSync(pidFile, 'utf8'), 10) : Number.NaN);
  while (!(readPid() > 1) && Date.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 50); });
  const hookPid = readPid();
  assert.ok(hookPid > 1, 'hook 이 pid 를 남겼다');
  const ended = new Promise((resolve) => { runner.on('exit', (code, signal) => resolve(signal)); });
  runner.kill('SIGTERM');
  assert.equal(await ended, 'SIGTERM');
  // setup 프로세스는 자기가 띄운 sh 를 거둔 뒤에 끝난다. 그래서 끝난 그 순간 sh 는 좀비로도 남아 있지 않다(입양한 프로세스의 회수 시간에 기대지 않는다).
  assert.equal(alive(hookPid), false, 'hook 프로세스가 남지 않았다');
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'SETUP_INTERRUPTED');
});

test('T48 hook 을 띄운 직후 같은 동기 구간에 온 신호도 hook 그룹을 정리한 뒤 setup 프로세스를 끝낸다', async (t) => {
  const pidFile = path.join(sandbox, `sig-early-${process.pid}.pid`);
  const f = fixture(t, { hooks: 'pre-start = "sleep 30"\n' });
  approve(f);
  const moduleUrl = new URL('./worktree-environment.mjs', import.meta.url).href;
  // spawn 이 돌아온 그 자리에서 SIGTERM 을 자기에게 보낸다. 부하로 setup 프로세스가 spawn 직후에 밀리는 경우를 결정적으로 만든다.
  const script = `import cp from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const original = cp.spawn;
cp.spawn = (...args) => {
  const child = original(...args);
  if (args[0] === 'sh') { writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); process.kill(process.pid, 'SIGTERM'); }
  return child;
};
syncBuiltinESMExports();
const m = await import(${JSON.stringify(moduleUrl)});
await m.setupEnvironment({ worktree: ${JSON.stringify(f.worktree)}, issue: 7, source: ${JSON.stringify(f.main)}, settings: { hooksEnabled: true, autoSetup: true } });`;
  const { spawnSync: run } = await import('node:child_process');
  const result = run(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: 'ignore', timeout: 20_000 });
  assert.equal(result.signal, 'SIGTERM');
  const hookPid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10);
  assert.ok(hookPid > 1, 'hook pid 를 남겼다');
  assert.equal(alive(hookPid), false, 'hook 프로세스가 남지 않았다');
  assert.equal(env.beforeEvidenceGate({ worktree: f.worktree, issue: 7 }).code, 'SETUP_INTERRUPTED');
});

test('살아 있는 다른 프로세스가 준비 중이면 겹쳐 실행하지 않는다', async (t) => {
  const f = fixture(t);
  writeFileSync(env.environmentPath(f.worktree, 7), JSON.stringify({ version: 1, status: 'running', pid: process.ppid }));
  await assert.rejects(f.setup(), /이미 실행 중/);
});

test('실패 뒤 다시 준비해도 앞서 복사한 cache 는 이 이슈 소유로 남아 teardown 이 지운다', async (t) => {
  const f = fixture(t, { hooks: 'pre-start = "exit 1"\n' });
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.main, 'node_modules', 'a'), '1');
  env.approveCache(f.worktree, 'node_modules');
  approve(f);
  assert.equal((await f.setup()).errorCode, 'HOOK_FAILED');
  const again = await f.setup();
  assert.equal(again.cache[0].outcome, 'copied');
  assert.deepEqual(env.teardownEnvironment({ worktree: f.worktree, issue: 7 }).removed, ['node_modules']);
});

test('completed 기록이 있으면 setup 을 다시 하지 않는다', async (t) => {
  const counter = path.join(sandbox, `idem-${process.pid}`);
  const f = fixture(t, { hooks: `pre-start = "echo x >> ${counter}"\n` });
  approve(f);
  await f.setup();
  await f.setup();
  assert.equal(readFileSync(counter, 'utf8'), 'x\n');
});

test('before 증거 경로에서 이슈 번호와 워크트리를 찾는다', () => {
  assert.deepEqual(env.beforeEvidenceIssue('/w/repo/.issue/12/evidence/before/a.webp'), { issue: 12, worktree: '/w/repo' });
  assert.equal(env.beforeEvidenceIssue('/w/repo/.issue/12/evidence/after/a.webp'), null);
});
