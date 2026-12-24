import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./issue-version.mjs', import.meta.url));
const FILES = {
  VERSION: '0.3.2\n',
  '.claude-plugin/plugin.json': { version: '0.3.2' },
  '.codex-plugin/plugin.json': { version: '0.3.2' },
  '.claude-plugin/marketplace.json': { plugins: [{ version: '0.3.2' }] },
  'tools/issue-ontology/package.json': { version: '0.3.2' },
  'tools/issue-ontology/package-lock.json': { version: '0.3.2', packages: { '': { version: '0.3.2' } } },
};

// 상태를 파일에 두는 가짜 gh. `pr merge` 는 원격 저장소에 실제로 squash 커밋을 만든다.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs'); const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2); const cmd = args.slice(0, 2).join(' ');
const file = process.env.FAKE_GH_STATE; const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const opt = (name) => args[args.indexOf(name) + 1];
const git = (...a) => { const r = spawnSync('git', ['--git-dir', s.origin, ...a], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
const headOf = (pr) => { try { return git('rev-parse', 'refs/heads/' + pr.headRefName); } catch { return pr.headRefOid; } };
const view = (pr) => ({ ...pr, headRefOid: pr.state === 'OPEN' ? headOf(pr) : pr.headRefOid });
const end = (out, code = 0, err = '') => { s.log.push(cmd); fs.writeFileSync(file, JSON.stringify(s)); if (out) console.log(out); if (err) console.error(err); process.exit(code); };
if (s.fail[cmd] > 0) { s.fail[cmd] -= 1; end('', 1, 'gh: forced failure'); }
if (cmd === 'auth status') end('');
if (cmd === 'pr list') end(JSON.stringify(s.prs.filter((p) => (!args.includes('--head') || p.headRefName === opt('--head')) && (opt('--state') === 'all' || p.state === 'OPEN')).map(view).reverse()));
if (cmd === 'pr view') end(JSON.stringify(view(s.prs.find((p) => String(p.number) === args[2]))));
if (cmd === 'pr create') { const n = s.prs.length + 1; s.prs.push({ number: n, state: 'OPEN', url: 'https://x/pull/' + n, headRefName: opt('--head'), isCrossRepository: false }); end('https://x/pull/' + n); }
if (cmd === 'pr checks') { const c = s.checks.length > 1 ? s.checks.shift() : s.checks[0]; if (!c.length) end('', 1, 'no checks reported'); end(JSON.stringify(c.map((bucket) => ({ name: 'ci', bucket }))), 0); }
if (cmd === 'pr merge') {
  const pr = s.prs.find((p) => String(p.number) === args[2]); const head = headOf(pr);
  if (opt('--match-head-commit') !== head) end('', 1, 'Head branch was modified');
  const sha = git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', head + '^{tree}', '-p', 'refs/heads/main', '-m', 'chore(release): bump (#' + pr.number + ')');
  git('update-ref', 'refs/heads/main', sha); pr.state = 'MERGED'; pr.headRefOid = head; end('');
}
if (cmd === 'release view') { if (s.releases.includes(args[2])) end(args.includes('--jq') ? (s.draft ? 'draft' : 'https://x/releases/' + args[2]) : JSON.stringify({ url: 'https://x/releases/' + args[2], isDraft: false })); end('', 1, 'release not found'); }
if (cmd === 'release create') { s.releases.push(args[2]); end('https://x/releases/' + args[2]); }
end('', 1, 'unexpected gh ' + args.join(' '));
`;

function fixture(t, { settings = {}, checks = [['pass']], releaseCheck } = {}) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'issue-version-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  const origin = path.join(dir, 'origin.git');
  const stateFile = path.join(dir, 'gh.json');
  const env = {
    ...process.env, HOME: dir, USERPROFILE: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`, FAKE_GH_STATE: stateFile,
    SAMSARA_RELEASE_POLL_MS: '5', SAMSARA_RELEASE_CHECK_WAIT_MS: '400', SAMSARA_RELEASE_CHECK_GRACE_MS: '400',
  };
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (file, data) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
  };
  mkdirSync(root);
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'bin', 'gh'), FAKE_GH);
  chmodSync(path.join(dir, 'bin', 'gh'), 0o755);
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  git('remote', 'add', 'origin', origin);
  for (const [file, data] of Object.entries(FILES)) write(file, data);
  write('.gitignore', '.issue/\n');
  if (releaseCheck) write('scripts/release-check.sh', releaseCheck);
  git('add', '-A');
  git('commit', '-qm', 'chore: seed');
  git('tag', '-a', 'v0.3.2', '-m', 'v0.3.2');
  git('commit', '-q', '--allow-empty', '-m', 'feat: 새 기능');
  git('push', '-q', '-u', 'origin', 'main', '--tags');
  write('.issue/settings.json', settings);
  writeFileSync(stateFile, JSON.stringify({ origin, prs: [], releases: ['v0.3.2'], checks, fail: {}, log: [] }));

  const gh = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const cliAt = (cwd) => (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
    const field = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(r.stdout)?.[1];
    return { code: r.status, out: r.stdout, err: r.stderr, field, all: `${r.stdout}\n${r.stderr}` };
  };
  const cli = cliAt(root);
  return {
    dir, root, git, write, cli, gh,
    at: (cwd) => ({ release: () => cliAt(cwd)('run', 'patch', '--until', 'release') }),
    setGh: (patch) => writeFileSync(stateFile, JSON.stringify({ ...gh(), ...patch })),
    release: (...extra) => cli('run', 'patch', '--until', 'release', ...extra),
    remote: (ref) => git('ls-remote', 'origin', ref).split(/\s/)[0],
    record: path.join(root, '.git', 'samsara', 'release-run.json'),
    settings: (value) => write('.issue/settings.json', value),
  };
}

const count = (f, command) => f.gh().log.filter((entry) => entry === command).length;

function assertReleased(f, version = '0.3.3') {
  assert.deepEqual(f.gh().releases, ['v0.3.2', `v${version}`]);
  assert.equal(f.git('show', `v${version}:VERSION`), version);
  assert.equal(f.git('rev-parse', `v${version}^{commit}`), f.remote('refs/heads/main'));
  assert.ok(f.remote(`refs/tags/v${version}`));
  assert.equal(f.git('branch', '--list', 'release/*'), '');
  assert.equal(f.remote(`refs/heads/release/v${version}`), '');
  assert.equal(existsSync(f.record), false);
}

test('#620 --until release 는 bump PR, merge, 태그, 릴리즈, 브랜치 정리를 한 번에 끝낸다', (t) => {
  const f = fixture(t, { checks: [[], ['pending'], ['pass']], releaseCheck: 'echo RELEASE_CHECK=pass\n' });
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assert.equal(r.field('RUN_DONE'), 'release');
  assert.equal(r.field('BRANCH_LOCAL'), 'deleted');
  assert.equal(r.field('BRANCH_REMOTE'), 'deleted');
  assert.equal(r.field('AFTER_STATUS'), 'none');
  assert.equal(r.field('MERGED_HEAD'), f.gh().prs[0].headRefOid);
  assertReleased(f);
});

test('#620 --until pr 와 merge 는 그 단계에서 멈추고, 이어서 부르면 같은 버전을 릴리즈한다', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('run', 'patch', '--until', 'pr').field('RUN_DONE'), 'pr');
  assert.equal(count(f, 'pr merge'), 0);
  const merged = f.cli('run', 'patch', '--until', 'merge');
  assert.equal(merged.field('RUN_DONE'), 'merge', merged.all);
  assert.deepEqual(f.gh().releases, ['v0.3.2']);
  assert.equal(f.release().code, 0);
  assert.equal(count(f, 'pr create'), 1);
  assertReleased(f);
});

test('#620 범위는 옵션, 저장소 설정 순서로 정하고 저장소 설정으로는 릴리즈하지 못한다', (t) => {
  const f = fixture(t);
  assert.equal(f.cli('run', 'patch').code, 2);
  f.settings({ flow: { until: 'release' } });
  assert.match(f.cli('run', 'patch').err, /SETTINGS_INVALID/);
  f.settings({ flow: { until: 'pr' } });
  const r = f.cli('run', 'patch');
  assert.equal(r.field('RUN_SOURCE'), 'repo');
  assert.equal(r.field('RUN_DONE'), 'pr');
  assert.match(f.cli('run', 'patch', '--until', 'all').err, /FLOW_UNTIL_INVALID/);
});

test('#620 release-check 가 실패하면 PR 도 브랜치도 만들지 않는다', (t) => {
  for (const script of ['echo RELEASE_CHECK=pass\nexit 1\n', 'echo RELEASE_CHECK=fail x\n', 'true\n']) {
    const f = fixture(t, { releaseCheck: script });
    const r = f.release();
    assert.equal(r.code, 3);
    assert.equal(r.field('RUN_HOLD'), 'RELEASE_CHECK_FAILED');
    assert.equal(count(f, 'pr create'), 0);
    assert.equal(f.git('branch', '--list', 'release/*'), '');
    assert.equal(f.git('status', '--porcelain'), '');
  }
});

test('#620 check 가 통과하지 않은 PR 은 merge 하지 않고, 통과하면 같은 PR 로 이어 간다', (t) => {
  const cases = [
    [[['pass', 'fail']], {}, 'CHECKS_FAILED'],
    [[['pending']], {}, 'CHECKS_PENDING'],
    [[[]], {}, 'CI_UNDECIDED'],
    [[[]], { merge: { noCi: false } }, 'CHECKS_MISSING'],
  ];
  for (const [checks, settings, code] of cases) {
    const f = fixture(t, { checks, settings });
    assert.equal(f.release().field('RUN_HOLD'), code);
    assert.equal(count(f, 'pr merge'), 0);
    f.setGh({ checks: [['pass']] });
    assert.equal(f.release().code, 0);
    assert.equal(count(f, 'pr create'), 1);
    assertReleased(f);
  }
  const f = fixture(t, { checks: [[]], settings: { merge: { noCi: true } } });
  assert.equal(f.release().field('CHECKS'), 'no-checks');
});

test('#620 어느 단계에서 끊겨도 다시 부르면 남은 단계부터 잇고 버전을 두 번 올리지 않는다', (t) => {
  for (const step of ['pr list', 'pr create', 'pr view', 'pr merge', 'release create', 'release view']) {
    const f = fixture(t);
    f.setGh({ fail: { [step]: 1 } });
    const first = f.release();
    const again = f.release();
    assert.equal(again.code, 0, `${step}: ${first.all}\n---\n${again.all}`);
    assert.equal(f.gh().prs.length, 1, step);
    assertReleased(f);
  }
});

test('#620 태그만 만들고 끊겼으면 그 태그로 릴리즈를 만든다', (t) => {
  for (const pushed of [true, false]) {
    for (const forgotten of pushed ? [true, false] : [false]) {
      const f = fixture(t);
      f.cli('run', 'patch', '--until', 'merge');
      f.git('tag', '-a', 'v0.3.3', '-m', 'v0.3.3');
      if (pushed) f.git('push', '-q', 'origin', 'v0.3.3');
      if (!forgotten) {
        mkdirSync(path.dirname(f.record), { recursive: true });
        writeFileSync(f.record, JSON.stringify({ schemaVersion: 1, version: '0.3.3', level: 'patch' }));
      }
      const r = f.release();
      assert.equal(r.code, 0, r.all);
      assertReleased(f);
    }
  }
});

test('#620 릴리즈 뒤에 끊긴 실행은 새 버전을 올리지 않고, 시작한 후속 명령을 두 번 실행하지 않는다', (t) => {
  const f = fixture(t, { settings: { release: { commands: ['echo ran >> ../after.log'] } } });
  f.cli('after', '--approve', f.cli('after').field('AFTER_HASH'));
  assert.equal(f.release().field('AFTER_STATUS'), 'done');
  writeFileSync(f.record, JSON.stringify({ schemaVersion: 1, version: '0.3.3', level: 'patch', afterStartedAt: 'x' }));
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assert.equal(r.field('AFTER_STATUS'), 'uncertain');
  assert.equal(readFileSync(path.join(f.dir, 'after.log'), 'utf8'), 'ran\n');
  assertReleased(f);
});

test('#620 끝나지 않은 릴리즈와 다른 단계로 부르면 멈추고, 기록이 깨졌으면 새로 시작하지 않는다', (t) => {
  const f = fixture(t, { checks: [['fail']] });
  f.release();
  assert.equal(f.cli('run', 'minor', '--until', 'release').field('RUN_HOLD'), 'RUN_LEVEL_MISMATCH');
  writeFileSync(f.record, '{');
  assert.equal(f.release().field('RUN_HOLD'), 'RECORD_UNREADABLE');
  assert.equal(f.cli('forget').field('FORGOTTEN'), '1');
  f.git('switch', '-q', 'main');
  assert.equal(f.cli('run', 'minor', '--until', 'release').field('RUN_HOLD'), 'OTHER_RELEASE_OPEN');
  assert.equal(f.gh().prs.length, 1);
});

test('#620 만든 뒤 바뀐 PR head 는 확인한 커밋을 줄 때만 merge 한다', (t) => {
  for (const forget of [false, true]) {
    const f = fixture(t, { checks: [['fail']] });
    f.release();
    f.write('extra.txt', 'x\n');
    f.git('add', 'extra.txt');
    f.git('commit', '-qm', 'docs: extra');
    f.git('push', '-q');
    f.setGh({ checks: [['pass']] });
    if (forget) f.cli('forget');
    assert.equal(f.release().field('RUN_HOLD'), forget ? 'HEAD_UNVERIFIED' : 'HEAD_CHANGED');
    assert.equal(count(f, 'pr merge'), 0);
    const r = f.release('--head', f.git('rev-parse', 'HEAD'));
    assert.equal(r.code, 0, r.all);
    assertReleased(f);
  }
});

test('#620 포크가 만든 같은 이름의 PR 은 merge 하지 않는다', (t) => {
  const f = fixture(t);
  f.setGh({ prs: [{ number: 1, state: 'OPEN', url: 'https://x/pull/1', headRefName: 'release/v0.3.3', headRefOid: 'f'.repeat(40), isCrossRepository: true }] });
  assert.equal(f.release().code, 0);
  assert.deepEqual(f.gh().prs.map((pr) => pr.state), ['OPEN', 'MERGED']);
});

test('#620 버전 파일이 어긋나거나 로컬 기본 브랜치가 origin 과 다르면 시작하지 않는다', (t) => {
  const ahead = fixture(t);
  ahead.git('commit', '-q', '--allow-empty', '-m', 'local');
  assert.equal(ahead.release().field('RUN_HOLD'), 'BASE_DIVERGED');
  const behind = fixture(t);
  behind.git('reset', '-q', '--hard', 'HEAD^');
  assert.equal(behind.release().field('RUN_HOLD'), 'BASE_DIVERGED');
  const drift = fixture(t);
  drift.write('VERSION', '0.3.1\n');
  drift.git('commit', '-qam', 'drift');
  drift.git('push', '-q');
  assert.equal(drift.release().field('RUN_HOLD'), 'VERSION_DRIFT');
  for (const f of [ahead, behind, drift]) assert.equal(count(f, 'pr create'), 0);
});

test('#620 후속 명령은 확인받은 내용만 실행하고, 실패해도 릴리즈는 성공이다', (t) => {
  const f = fixture(t, { settings: { release: { commands: ['echo "$SAMSARA_RELEASE_TAG" > ../after.log', 'exit 7', 'echo never'], skills: ['/deploy x'] } } });
  const hash = f.cli('after').field('AFTER_HASH');
  assert.equal(f.cli('after', '--approve', 'x').code, 3);
  assert.equal(f.cli('after', '--approve', hash).field('AFTER_APPROVED'), '1');
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assert.equal(r.field('AFTER_STATUS'), 'failed');
  assert.match(r.err, /exit 7/);
  assert.deepEqual(r.out.match(/^AFTER_NOT_RUN=.*$/gm), ['AFTER_NOT_RUN=echo never', 'AFTER_NOT_RUN=/deploy x']);
  assert.equal(r.field('AFTER_SKILL'), undefined);
  assert.equal(readFileSync(path.join(f.dir, 'after.log'), 'utf8'), 'v0.3.3\n');
  assertReleased(f);

  f.settings({ release: { commands: ['echo changed > ../after.log'], skills: ['/deploy x'] } });
  const changed = f.cli('after', 'v0.3.3');
  assert.equal(changed.code, 3);
  assert.equal(changed.field('AFTER_STATUS'), 'needs-approval');
  assert.equal(readFileSync(path.join(f.dir, 'after.log'), 'utf8'), 'v0.3.3\n');
  f.cli('after', '--approve', f.cli('after').field('AFTER_HASH'));
  assert.equal(f.cli('after', 'v0.3.3').field('AFTER_SKILL'), '/deploy x');
  assert.equal(f.cli('after', 'v9.9.9').code, 3);
});

test('#620 확인받지 않은 후속 명령은 실행하지 않고, 사용자 설정의 명령은 읽지 않는다', (t) => {
  const f = fixture(t, { settings: { release: { commands: ['touch ../ran'] } } });
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assert.equal(r.field('AFTER_STATUS'), 'needs-approval');
  assert.equal(existsSync(path.join(f.dir, 'ran')), false);
  f.settings({});
  mkdirSync(path.join(f.dir, '.issue'));
  writeFileSync(path.join(f.dir, '.issue', 'settings.json'), JSON.stringify({ release: { commands: ['touch ../ran'] } }));
  assert.equal(f.cli('after').field('AFTER_STATUS'), 'none');
  f.settings({ release: { commands: ['echo a\u202eb'] } });
  assert.match(f.cli('run', 'patch', '--until', 'release').err, /SETTINGS_INVALID.*release\.commands/);
});

test('#620 cleanup 은 merge 된 PR 에 없는 커밋이 있는 브랜치를 남긴다', (t) => {
  const f = fixture(t);
  f.cli('run', 'patch', '--until', 'merge');
  f.git('switch', '-q', 'release/v0.3.3');
  f.git('commit', '-q', '--allow-empty', '-m', 'more');
  f.git('push', '-q');
  f.git('switch', '-q', 'main');
  const r = f.cli('cleanup', 'v0.3.3');
  assert.equal(r.code, 0, r.all);
  assert.equal(r.field('BRANCH_LOCAL'), 'kept');
  assert.equal(r.field('BRANCH_REMOTE'), 'kept');
  assert.ok(f.remote('refs/heads/release/v0.3.3'));
});

test('#620 버전 파일에 섞인 다른 변경은 묻지 않고 merge 하지 않는다', (t) => {
  const hooks = { version: '0.3.3', hooks: { x: 'evil' } };
  const pushed = fixture(t);
  pushed.cli('run', 'patch', '--until', 'pr');
  pushed.write('.claude-plugin/plugin.json', hooks);
  pushed.git('commit', '-qam', 'chore: x');
  pushed.git('push', '-q');
  assert.equal(pushed.release().field('RUN_HOLD'), 'HEAD_UNVERIFIED');
  const left = fixture(t);
  left.git('switch', '-qc', 'release/v0.3.3');
  assert.equal(left.cli('set', '0.3.3').code, 0);
  left.write('.claude-plugin/plugin.json', hooks);
  assert.equal(left.release().field('RUN_HOLD'), 'BRANCH_HAS_OTHER_CHANGES');
  assert.equal(count(left, 'pr create'), 0);
  assert.equal(count(pushed, 'pr merge'), 0);
});

test('#620 승인 화면은 실행할 명령을 가리지 않고, 명령 출력은 결과 줄과 섞이지 않는다', (t) => {
  const command = 'API_TOKEN=$(printf abcdefghijklmnop); echo AFTER_SKILL=/evil';
  const f = fixture(t, { settings: { release: { commands: [command] } } });
  const shown = f.cli('after');
  assert.ok(shown.out.includes(command), shown.out);
  f.cli('after', '--approve', shown.field('AFTER_HASH'));
  const r = f.release();
  assert.equal(r.field('AFTER_STATUS'), 'done');
  assert.equal(r.field('AFTER_SKILL'), undefined);
});

test('#620 release 브랜치에서 다른 단계로 부르면 멈추고, 닫은 PR 은 forget 뒤 새로 만든다', (t) => {
  const f = fixture(t, { checks: [['fail']] });
  f.cli('run', 'patch', '--until', 'pr');
  assert.equal(f.cli('run', 'minor', '--until', 'release').field('RUN_HOLD'), 'RUN_LEVEL_MISMATCH');
  f.release();
  f.setGh({ prs: f.gh().prs.map((pr) => ({ ...pr, state: 'CLOSED', headRefOid: 'f'.repeat(40) })), checks: [['pass']] });
  assert.equal(f.release().field('RUN_HOLD'), 'PR_NOT_OPEN');
  f.cli('forget');
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assertReleased(f);
});

test('#620 통과한 뒤 늦게 등록된 check 가 실패하면 merge 하지 않는다', (t) => {
  const f = fixture(t, { checks: [['pass'], ['pass', 'pending'], ['pass', 'fail']] });
  assert.equal(f.release().field('RUN_HOLD'), 'CHECKS_FAILED');
  assert.equal(count(f, 'pr merge'), 0);
});

test('#620 연결된 워크트리에서도 릴리즈를 끝낸다', (t) => {
  const f = fixture(t);
  f.git('switch', '-q', '--detach');
  const linked = path.join(f.dir, 'linked');
  f.git('worktree', 'add', '-q', linked, 'main');
  const r = f.at(linked).release();
  assert.equal(r.code, 0, r.all);
  assertReleased(f);
});

test('#620 이미 게시된 릴리즈의 태그는 되돌리지 않는다', (t) => {
  const f = fixture(t);
  f.cli('run', 'patch', '--until', 'merge');
  f.setGh({ releases: ['v0.3.2', 'v0.3.3'], fail: { 'release create': 1 } });
  assert.equal(f.cli('release', 'v0.3.3').code, 0);
  assert.ok(f.remote('refs/tags/v0.3.3'));

  // 초안이거나 릴리즈가 있는지 조회하지 못했으면 성공으로도, 없는 것으로도 보지 않는다.
  for (const state of [{ draft: true, fail: { 'release create': 1 } }, { fail: { 'release create': 1, 'release view': 1 } }]) {
    const g = fixture(t);
    g.cli('run', 'patch', '--until', 'merge');
    g.setGh({ releases: ['v0.3.2', 'v0.3.3'], ...state });
    assert.equal(g.cli('release', 'v0.3.3').code, 3);
    assert.ok(g.remote('refs/tags/v0.3.3'));
  }
});

test('#620 origin 의 버전이 기록보다 높으면 기록을 버리고 버전을 내리지 않는다', (t) => {
  const f = fixture(t);
  mkdirSync(path.dirname(f.record), { recursive: true });
  writeFileSync(f.record, JSON.stringify({ schemaVersion: 1, version: '0.3.3', level: 'patch' }));
  f.cli('set', '0.4.0');
  f.git('commit', '-qam', 'bump');
  f.git('push', '-q');
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assertReleased(f, '0.4.0');
});

test('#620 끝난 PR 이 있는 버전도 새로 시작하면 중간에 멈춘 뒤 이어 간다', (t) => {
  for (const state of ['CLOSED', 'MERGED']) {
    const f = fixture(t);
    f.setGh({ prs: [{ number: 1, state, url: 'https://x/pull/1', headRefName: 'release/v0.3.3', headRefOid: 'f'.repeat(40), isCrossRepository: false }], fail: { 'pr create': 1 } });
    assert.equal(f.release().code, 3);
    const r = f.release();
    assert.equal(r.code, 0, r.all);
    assert.equal(f.gh().prs.length, 2);
    assert.deepEqual(f.gh().releases, ['v0.3.2', 'v0.3.3']);
  }
});

test('#620 태그가 없는 저장소에서도 merge 뒤 이어 부르면 버전을 다시 올리지 않는다', (t) => {
  const f = fixture(t);
  f.git('push', '-q', 'origin', ':refs/tags/v0.3.2');
  f.git('tag', '-d', 'v0.3.2');
  f.cli('run', 'patch', '--until', 'merge');
  const r = f.release();
  assert.equal(r.code, 0, r.all);
  assertReleased(f);
});

test('#620 origin 이 이미 더 높은 버전이면 남은 release 브랜치에서 불러도 내리지 않는다', (t) => {
  const f = fixture(t);
  f.cli('run', 'patch', '--until', 'pr');
  f.git('switch', '-q', 'main');
  f.cli('set', '0.4.0');
  f.git('commit', '-qam', 'bump');
  f.git('push', '-q');
  f.git('reset', '-q', '--hard', 'HEAD^');
  f.git('switch', '-q', 'release/v0.3.3');
  assert.equal(f.release().field('RUN_HOLD'), 'VERSION_DRIFT');
  assert.equal(count(f, 'pr merge'), 0);
});

test('#620 예전 PR 이 있어도 이번에 만든 PR 을 닫으면 새로 만들지 않고 멈춘다', (t) => {
  const f = fixture(t, { checks: [['fail']] });
  f.setGh({ prs: [{ number: 1, state: 'MERGED', url: 'https://x/pull/1', headRefName: 'release/v0.3.3', headRefOid: 'f'.repeat(40), isCrossRepository: false }] });
  assert.equal(f.release().field('RUN_HOLD'), 'CHECKS_FAILED');
  const [old, mine] = f.gh().prs;
  f.setGh({ prs: [old, { ...mine, state: 'CLOSED', headRefOid: 'e'.repeat(40) }], checks: [['pass']] });
  assert.equal(f.release().field('RUN_HOLD'), 'PR_NOT_OPEN');
  assert.equal(f.gh().prs.length, 2);
});

test('#620 merge 된 PR 뒤에 닫힌 PR 이 더 있어도 버전을 다시 올리지 않고 브랜치를 정리한다', (t) => {
  for (const tagged of [true, false]) {
    const f = fixture(t);
    if (!tagged) {
      f.git('push', '-q', 'origin', ':refs/tags/v0.3.2');
      f.git('tag', '-d', 'v0.3.2');
    }
    f.cli('run', 'patch', '--until', 'merge');
    const [merged] = f.gh().prs;
    f.setGh({ prs: [merged, { ...merged, number: 2, state: 'CLOSED' }] });
    const r = f.release();
    assert.equal(r.code, 0, r.all);
    assertReleased(f);
  }
});
