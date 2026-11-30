// #306 재현. 사용법: node .issue/306/evidence/repro.mjs <저장소 루트>
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-306-'));
const gitEnv = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const PYTHON = ['python3', 'python'].find((cmd) => spawnSync(cmd, ['--version']).status === 0);

function home(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, '.issue'), { recursive: true });
  return dir;
}
function run(cmd, args, opts = {}) {
  const started = Date.now();
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...opts });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, ms: Date.now() - started };
}
function show(title, r, pick = (line) => /^[!✗]|Error|ELOOP|기준 출처|at /.test(line)) {
  const lines = r.out.split('\n').filter(pick).slice(0, 4);
  console.log(`\n## ${title}\nexit=${r.code} elapsed=${r.ms}ms`);
  for (const line of lines) console.log(`  ${line.length > 180 ? `${line.slice(0, 180)}…` : line}`);
}
function deadPid() {
  return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
}
function repo(name) {
  const dir = path.join(tmp, name);
  const g = (...args) => run('git', args, { cwd: dir, env: { ...process.env, ...gitEnv } });
  run('git', ['init', '--bare', '-b', 'main', `${dir}-origin.git`]);
  run('git', ['init', '-b', 'main', dir]);
  fs.writeFileSync(path.join(dir, '.gitignore'), '.issue/**\n');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', `${dir}-origin.git`); g('push', '-q', 'origin', 'main'); g('fetch', '-q', 'origin');
  g('remote', 'set-head', 'origin', 'main');
  return dir;
}
/** 설정 파일을 rename 한 직후 lockDir 의 lock 을 지워, 해제 단계에서 LOCK_NOT_OWNER 가 나게 한다. */
function loseLockAfterWrite(lockDir) {
  const file = path.join(tmp, `lose-lock-${path.basename(lockDir)}.mjs`);
  fs.writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.renameSync;
fs.renameSync = (from, to, ...rest) => {
  const result = real(from, to, ...rest);
  if (String(to).endsWith('settings.json')) for (const n of fs.readdirSync(${JSON.stringify(lockDir)})) if (n.endsWith('.lock')) fs.unlinkSync(${JSON.stringify(lockDir)} + '/' + n);
  return result;
};
syncBuiltinESMExports();
`);
  return `--import ${pathToFileURL(file).href}`;
}

// 1. gh_env.py: 죽은 소유자의 lock 과 죽은 회수자의 claim
{
  const h = home('py-claim');
  const locks = path.join(h, '.issue', 'locks');
  fs.mkdirSync(locks);
  const lock = path.join(locks, 'global-user-settings.lock');
  const rec = (token) => JSON.stringify({ version: 2, scope: 'global-user-settings', id: null, pid: deadPid(), thread: 0, host: os.hostname(), startToken: 'gone', token, brief: true });
  fs.writeFileSync(lock, rec('dead-owner'));
  fs.writeFileSync(`${lock}.reclaim-dead-owner`, rec('dead-claimant'));
  const r = PYTHON ? run(PYTHON, [path.join(ROOT, 'skills/gh-setup/scripts/gh_env.py'), 'detect'], { env: { ...process.env, HOME: h } }) : { code: null, out: 'python 없음', ms: 0 };
  show('1. gh_env.py — 죽은 회수자가 남긴 claim', r, (l) => /LOCK_|✗/.test(l));
  console.log(`  남은 파일: ${fs.readdirSync(locks).join(', ') || '(없음)'}`);
}

// 2. check-cli: 기록은 됐는데 해제 단계에서 lock 이 바뀜(LOCK_NOT_OWNER)
{
  const h = home('check-cli');
  const settings = path.join(h, '.issue', 'settings.json');
  fs.writeFileSync(settings, '{}');
  fs.mkdirSync(path.join(h, '.issue', 'locks'));
  const r = run(process.execPath, [path.join(ROOT, 'hooks/check-cli.mjs')], { env: { ...process.env, HOME: h, NODE_OPTIONS: loseLockAfterWrite(path.join(h, '.issue', 'locks')) } });
  show('2. check-cli — 해제 단계 LOCK_NOT_OWNER', r, (l) => /^! /.test(l));
  console.log(`  settings.json 에 cli 키 저장됨: ${'cli' in JSON.parse(fs.readFileSync(settings, 'utf8'))}`);
}

// 3. detectBase: 기록은 됐는데 해제 단계에서 lock 이 바뀜
{
  const dir = repo('detect');
  const locks = path.join(dir, '.git', 'samsara', 'locks');
  fs.mkdirSync(locks, { recursive: true });
  const common = pathToFileURL(path.join(ROOT, 'skills/issue-start/scripts/issue-common.mjs')).href;
  const r = run(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(common)}); console.log('BASE=' + m.detectBase(process.cwd()));`],
    { cwd: dir, env: { ...process.env, HOME: home('detect-home'), NODE_OPTIONS: loseLockAfterWrite(locks) } });
  show('3. detectBase — 해제 단계 LOCK_NOT_OWNER', r, (l) => /^! |BASE=/.test(l));
  console.log(`  .issue/settings.json 에 baseBranch 저장됨: ${JSON.parse(fs.readFileSync(path.join(dir, '.issue', 'settings.json'), 'utf8')).git?.baseBranch}`);
}

// 4. gh-env.sh 폴백: ln 이 권한 문제로 실패(설정 파일은 없음)
{
  const h = home('sh-fallback');
  fs.rmSync(path.join(h, '.issue'), { recursive: true });
  const bin = path.join(tmp, 'sh-bin');
  fs.mkdirSync(bin);
  for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'rm', 'date', 'sed', 'tr', 'head', 'dirname']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found) fs.symlinkSync(found, path.join(bin, tool));
  }
  fs.writeFileSync(path.join(bin, 'ln'), `#!${fs.readlinkSync(path.join(bin, 'sh'))}\necho "ln: failed to create hard link '$2': Operation not permitted" >&2\nexit 1\n`);
  fs.chmodSync(path.join(bin, 'ln'), 0o755);
  const r = run(path.join(bin, 'sh'), [path.join(ROOT, 'skills/gh-setup/scripts/gh-env.sh'), 'detect'], { env: { HOME: h, PATH: bin } });
  show('4. gh-env.sh — ln 이 권한 문제로 실패', r, (l) => /^! /.test(l));
  console.log(`  설정 파일 존재: ${fs.existsSync(path.join(h, '.issue', 'settings.json'))}`);
}

// 5. issue-end: 손상된 저장소 설정
{
  const dir = repo('end-corrupt');
  fs.mkdirSync(path.join(dir, '.issue'));
  fs.writeFileSync(path.join(dir, '.issue', 'settings.json'), '{ broken');
  const r = run(process.execPath, [path.join(ROOT, 'skills/issue-end/scripts/issue-end.mjs'), 'context', '1'], { cwd: dir, env: { ...process.env, HOME: home('end-home') } });
  show('5. issue-end context — 손상 설정', r, (l) => /SETTINGS_|Error|at /.test(l));
}

// 6. bare 주 저장소: 기준 브랜치 출처 안내
{
  const src = repo('bare-src');
  fs.mkdirSync(path.join(src, 'skills/x'), { recursive: true });
  fs.writeFileSync(path.join(src, 'skills/x/SKILL.md'), 'x\n');
  run('git', ['push', '-q', 'origin', 'main:old'], { cwd: src });
  run('git', ['add', '-A'], { cwd: src }); run('git', ['commit', '-qm', 'x'], { cwd: src, env: { ...process.env, ...gitEnv } }); run('git', ['push', '-q', 'origin', 'main'], { cwd: src });
  const bare = path.join(tmp, 'bare.git');
  run('git', ['clone', '-q', '--bare', `${src}-origin.git`, bare]);
  run('git', ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], { cwd: bare });
  run('git', ['fetch', '-q', 'origin'], { cwd: bare });
  const wt = path.join(tmp, 'bare-wt');
  run('git', ['worktree', 'add', '-q', wt, 'main'], { cwd: bare });
  fs.mkdirSync(path.join(bare, 'samsara'));
  fs.writeFileSync(path.join(bare, 'samsara', 'settings.json'), JSON.stringify({ git: { baseBranch: 'old', detectedAt: '2026-11-01T00:00:00Z' } }));
  fs.mkdirSync(path.join(wt, '.issue', '9'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.issue', '9', 'issue.json'), JSON.stringify({ number: 9, labels: [], body: '## 영향 범위\n- `skills/x/SKILL.md`\n' }));
  const h = home('bare-home');
  fs.writeFileSync(path.join(h, '.issue', 'settings.json'), '{"worktree":{"layout":"sibling"}}');
  const r = run(process.execPath, [path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs'), 'worktree', '9', '--slug', 'x', '--no-status'], { cwd: wt, env: { ...process.env, ...gitEnv, HOME: h } });
  show('6. bare 주 저장소 — issue-start worktree 기준 출처', r, (l) => /기준 출처/.test(l));
  console.log(`  실제 설정 파일: ${path.join(fs.realpathSync(bare), 'samsara', 'settings.json')}`);
}

// 7. issue-merge ci --set: 설정 파일이 무시 대상이 아니라 기록 못 함
{
  const dir = repo('merge-ci');
  fs.writeFileSync(path.join(dir, '.gitignore'), '# issue-* workspace — evidence only stays committed so issue comments render\n');
  const r = run(process.execPath, [path.join(ROOT, 'skills/issue-merge/scripts/issue-merge.mjs'), 'ci', '--set', 'none'], { cwd: dir, env: { ...process.env, HOME: home('ci-home') } });
  show('7. issue-merge ci --set — 기록 실패 안내', r, (l) => /^[!✗]|ERROR/.test(l));
}

// 8. 설정 파일 심볼릭 링크 루프
{
  const dir = repo('eloop');
  fs.mkdirSync(path.join(dir, '.issue'));
  fs.symlinkSync('b.json', path.join(dir, '.issue', 'settings.json'));
  fs.symlinkSync('settings.json', path.join(dir, '.issue', 'b.json'));
  const r = run(process.execPath, [path.join(ROOT, 'skills/issue-start/scripts/issue-start.mjs'), 'base'], { cwd: dir, env: { ...process.env, HOME: home('eloop-home') } });
  show('8. 설정 링크 루프 — issue-start base', r, (l) => /ELOOP|SETTINGS_|^\s+at /.test(l));
}

// 9. #312 설정 lock 폴더 링크 루프 — gh_env.py config set
{
  const h = home('py-lockdir');
  fs.writeFileSync(path.join(h, '.issue', 'settings.json'), '{}');
  fs.symlinkSync(path.join(tmp, 'lock-b'), path.join(tmp, 'lock-a'));
  fs.symlinkSync(path.join(tmp, 'lock-a'), path.join(tmp, 'lock-b'));
  fs.symlinkSync(path.join(tmp, 'lock-a'), path.join(h, '.issue', 'locks'));
  const r = PYTHON ? run(PYTHON, [path.join(ROOT, 'skills/gh-setup/scripts/gh_env.py'), 'config', 'set', 'terminals', 'kitty'], { env: { ...process.env, HOME: h } }) : { code: null, out: 'python 없음', ms: 0 };
  show('9. #312 lock 폴더 링크 루프 — gh_env.py config set', r, (l) => /Traceback|Error|✗/.test(l));
}

fs.rmSync(tmp, { recursive: true, force: true });
