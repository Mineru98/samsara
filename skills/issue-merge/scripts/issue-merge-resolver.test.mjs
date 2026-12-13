import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #183. resolver 실행 계열은 설정을 우선하고 둘 다 설치됐으면 codex 를 선택하며,
 * 사다리 모델을 실행 시점 최신 버전으로 해석하는지 가짜 codex/claude 로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
// codex runner 는 /tmp 아래 저장소를 거부하므로 정상 fixture 는 홈 아래에 둔다.
const scratch = mkdtempSync(path.join(homedir(), '.samsara-resolver-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

const CATALOG = {
  models: [
    { slug: 'gpt-6.2-sol', visibility: 'list' },
    { slug: 'gpt-6.1-sol', visibility: 'list' },
    { slug: 'gpt-6-astra', visibility: 'list' },
    { slug: 'gpt-6.2-astra', visibility: 'list' },
    { slug: 'gpt-6.1-terra', visibility: 'list' },
  ],
};

/** 받은 인자와 stdin 을 calls.jsonl 에 남기는 가짜 CLI. */
function fakeCli(bin, name, catalog) {
  const file = path.join(bin, name);
  writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug' && args[1] === 'models') { console.log(${JSON.stringify(JSON.stringify(catalog ?? CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { console.log('SAMSARA_AUTH_BLOCKED'); process.exit(0); }
let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}
fs.appendFileSync(${JSON.stringify(path.join(bin, 'calls.jsonl'))}, JSON.stringify({ name: ${JSON.stringify(name)}, args, input }) + '\\n');
const o = args.indexOf('-o'); if (o >= 0) fs.writeFileSync(args[o + 1], '{"verdict":"resolved"}');
if (${JSON.stringify(name)} === 'agy') console.log(JSON.stringify({event:'result', result:{status:'SUCCESS', response:'{\"verdict\":\"resolved\",\"resolved\":[],\"semanticRisks\":[]}'}}));
else console.log('{"verdict":"resolved"}');
`);
  chmodSync(file, 0o755);
}

function env({ codex = true, claude = true, agy = false, catalog } = {}) {
  const tmp = mkdtempSync(path.join(scratch, 'issue-merge-resolver-'));
  const bin = path.join(tmp, 'bin');
  const home = path.join(tmp, 'home');
  mkdirSync(bin);
  mkdirSync(home);
  if (codex) fakeCli(bin, 'codex', catalog);
  if (claude) fakeCli(bin, 'claude');
  if (agy) fakeCli(bin, 'agy');
  return { tmp, bin, home };
}

function resolver(e, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', ...args], {
    cwd: e.tmp, encoding: 'utf8', env: { PATH: e.bin, HOME: e.home },
  });
  return { code: r.status, json: JSON.parse(r.stdout), stderr: r.stderr };
}

/** 커밋 하나짜리 저장소(root/repo)의 링크 워크트리(root/wt). */
function gitRepo(e, root = e.tmp) {
  const repo = path.join(root, 'repo');
  const wt = path.join(root, 'wt');
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: repo });
  spawnSync('git', ['worktree', 'add', '-q', '-b', 'wt', wt], { cwd: repo });
  return wt;
}

/** git 도 보이는 PATH 로 돌린다. 실행 계열은 --runner 로 고정하는 테스트에만 쓴다. */
function resolverWithGit(e, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', ...args], {
    cwd: e.tmp,
    encoding: 'utf8',
    env: {
      PATH: `${e.bin}${path.delimiter}${process.env.PATH}`,
      HOME: e.home,
      GIT_CEILING_DIRECTORIES: scratch,
    },
  });
  return { code: r.status, json: JSON.parse(r.stdout), stderr: r.stderr };
}

function settings(e) {
  return JSON.parse(readFileSync(path.join(e.home, '.issue', 'settings.json'), 'utf8'));
}

test('단독 설치 사본을 마지막 후보로 읽고 기존 홈 후보를 우선한다', () => {
  const e = env();
  const skill = path.join(e.tmp, 'installed', 'issue-merge');
  cpSync(path.resolve(path.dirname(SCRIPT), '..'), skill, { recursive: true });
  const module = path.join(skill, 'scripts', 'issue-merge-resolver.mjs');
  const code = `import { resolverInstructions } from ${JSON.stringify(pathToFileURL(module).href)}; console.log(resolverInstructions());`;
  const read = () => spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: e.tmp, env: { HOME: e.home }, encoding: 'utf8',
  });
  const standalone = read();
  assert.equal(standalone.status, 0, standalone.stderr);
  const toml = readFileSync(path.join(skill, 'agents/roles/yamato-merge-resolver.toml'), 'utf8');
  assert.equal(standalone.stdout.trim(), toml.match(/developer_instructions\s*=\s*"""\n?([\s\S]*?)"""/)[1].trim());
  const codex = path.join(e.home, '.codex', 'agents');
  const claude = path.join(e.home, '.claude', 'agents');
  mkdirSync(codex, { recursive: true });
  writeFileSync(path.join(codex, 'yamato-merge-resolver.toml'), 'developer_instructions = """home codex"""');
  assert.equal(read().stdout.trim(), 'home codex');
  mkdirSync(claude, { recursive: true });
  writeFileSync(path.join(claude, 'yamato-merge-resolver.md'), 'home claude');
  assert.equal(read().stdout.trim(), 'home claude');
  mkdirSync(path.join(e.tmp, 'agents'));
  writeFileSync(path.join(e.tmp, 'agents', 'yamato-merge-resolver.md'), 'plugin root');
  assert.equal(read().stdout.trim(), 'plugin root');
});

test('둘 다 설치돼 있고 설정이 없으면 codex 를 고른다', () => {
  const r = resolver(env(), 'runner');
  assert.equal(r.code, 0);
  assert.equal(r.json.runner, 'codex');
  assert.equal(r.json.source, 'default');
});

test('--set 으로 고른 계열이 설정에 저장되고 다음부터 묻지 않는다', () => {
  const e = env();
  assert.equal(resolver(e, 'runner', '--set', 'claude').json.runner, 'claude');
  assert.equal(settings(e).merge.resolverRunner, 'claude');
  const again = resolver(e, 'runner');
  assert.equal(again.json.runner, 'claude');
  assert.equal(again.json.source, 'settings');
});

test('하나만 설치돼 있으면 묻지 않고 그것으로 진행한다', () => {
  const onlyClaude = resolver(env({ codex: false }), 'runner');
  assert.equal(onlyClaude.json.runner, 'claude');
  assert.equal(onlyClaude.json.source, 'only-installed');
  const onlyCodex = resolver(env({ claude: false }), 'runner');
  assert.equal(onlyCodex.json.runner, 'codex');
  assert.equal(onlyCodex.json.source, 'only-installed');
});

test('설정된 계열이 설치돼 있지 않으면 설치된 쪽으로 진행하고 경고한다', () => {
  const e = env({ codex: false });
  mkdirSync(path.join(e.home, '.issue'));
  writeFileSync(path.join(e.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'codex' } }));
  const r = resolver(e, 'runner');
  assert.equal(r.json.runner, 'claude');
  assert.equal(r.json.source, 'fallback');
  assert.match(r.json.warning, /codex/);
});

test('저장소 설정의 실행 계열이 사용자 설정보다 먼저다', () => {
  const e = env();
  gitRepo(e);
  const repo = path.join(e.tmp, 'repo');
  mkdirSync(path.join(e.home, '.issue'));
  writeFileSync(path.join(e.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'claude' } }));
  mkdirSync(path.join(repo, '.issue'));
  writeFileSync(path.join(repo, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'codex' } }));
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'runner'], { cwd: repo, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home } });
  assert.deepEqual([JSON.parse(r.stdout).runner, JSON.parse(r.stdout).source], ['codex', 'settings'], r.stderr);
});

test('허용되지 않는 실행 계열은 경고하고 설정이 없는 것처럼 codex 를 고른다', () => {
  const e = env();
  mkdirSync(path.join(e.home, '.issue'));
  writeFileSync(path.join(e.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'gpt' } }));
  const r = resolver(e, 'runner');
  assert.equal(r.code, 0);
  assert.deepEqual([r.json.runner, r.json.source, r.json.configured], ['codex', 'default', null]);
  assert.match(r.stderr, /SETTINGS_INVALID.*merge\.resolverRunner.*설정이 없는 것으로 보고/);
});

test('둘 다 없으면 실패한다', () => {
  const r = resolver(env({ codex: false, claude: false }), 'runner');
  assert.equal(r.code, 2);
  assert.equal(r.json.runner, null);
  assert.ok(r.json.error);
});

test('codex 사다리는 계열별 최신 버전으로 해석된다', () => {
  const r = resolver(env(), 'ladder', '--runner', 'codex');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.steps.map((s) => [s.model, s.effort]), [
    ['gpt-6.2-sol', 'high'], ['gpt-6.2-astra', 'low'], ['gpt-6.2-astra', 'medium'], ['gpt-6.2-astra', 'high'],
  ]);
});

test('더 높은 버전이 카탈로그에 나오면 자동으로 올라가고 숨김 모델은 건너뛴다', () => {
  const catalog = {
    models: [
      ...CATALOG.models,
      { slug: 'gpt-6.3-sol', visibility: 'list' },
      { slug: 'gpt-6.10-astra', visibility: 'list' },
      { slug: 'gpt-7-sol', visibility: 'hide' },
    ],
  };
  const r = resolver(env({ catalog }), 'ladder', '--runner', 'codex');
  assert.deepEqual(r.json.steps.map((s) => s.model), ['gpt-6.3-sol', 'gpt-6.10-astra', 'gpt-6.10-astra', 'gpt-6.10-astra']);
});

test('claude 사다리는 별칭 그대로 opus high → fable high', () => {
  const r = resolver(env(), 'ladder', '--runner', 'claude');
  assert.deepEqual(r.json.steps.map((s) => [s.model, s.effort]), [
    ['opus', 'high'], ['fable', 'high'],
  ]);
});

test('카탈로그에 계열이 없으면 추측 모델로 돌지 않고 실패한다', () => {
  const r = resolver(env({ catalog: { models: [{ slug: 'gpt-6.2-sol' }] } }), 'ladder', '--runner', 'codex');
  assert.equal(r.code, 2);
  assert.match(r.json.error, /astra/);
});

test('run 은 단계의 모델·effort 로 codex exec 를 부르고 지침과 프롬프트를 stdin 으로 넘긴다', () => {
  const e = env();
  const wt = gitRepo(e);
  writeFileSync(path.join(e.tmp, 'prompt.md'), '충돌 목록');
  const out = path.join(e.tmp, 'out.json');
  const r = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '3', '--worktree', wt, '--prompt-file', path.join(e.tmp, 'prompt.md'), '--out', out);
  assert.equal(r.code, 0, r.stderr);
  const [call] = readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(call.name, 'codex');
  assert.deepEqual(call.args.slice(0, 7), ['exec', '-C', wt, '-m', 'gpt-6.2-astra', '-c', 'model_reasoning_effort="medium"']);
  assert.match(call.input, /yamato-merge-resolver/);
  assert.match(call.input, /충돌 목록/);
  assert.equal(readFileSync(out, 'utf8'), '{"verdict":"resolved"}');
});

test('run 은 claude 에 모델 별칭·effort 를 넘기고 출력을 --out 에 남긴다', () => {
  const e = env();
  const wt = gitRepo(e);
  writeFileSync(path.join(e.tmp, 'prompt.md'), '충돌 목록');
  const out = path.join(e.tmp, 'out.json');
  const r = resolverWithGit(e, 'run', '--runner', 'claude', '--step', '2', '--worktree', wt, '--prompt-file', path.join(e.tmp, 'prompt.md'), '--out', out);
  assert.equal(r.code, 0, r.stderr);
  const [call] = readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(call.name, 'claude');
  assert.deepEqual(call.args.slice(0, 5), ['-p', '--model', 'fable', '--effort', 'high']);
  assert.equal(call.input, '충돌 목록');
  assert.match(readFileSync(out, 'utf8'), /resolved/);
});

test('사다리 밖 단계는 거부한다', () => {
  const e = env();
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'claude', '--step', '3', '--worktree', e.tmp,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')], { cwd: e.tmp, encoding: 'utf8', env: { PATH: e.bin, HOME: e.home } });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^✗ claude 사다리는 1~2 단계다: 3\n\n사용법: node issue-merge\.mjs resolver/);
});

test('--dry-run 은 CLI 를 부르지 않고 실행할 명령만 보여준다', () => {
  const e = env();
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = resolver(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', e.tmp, '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'), '--dry-run');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.dryRun, true);
  assert.equal(r.json.model, 'gpt-6.2-sol');
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

test('링크된 워크트리의 codex profile 은 인증 파일을 막고 git 경로를 열지 않는다', () => {
  const e = env();
  const repo = path.join(e.tmp, 'repo');
  const wt = path.join(e.tmp, 'repo-wt');
  const g = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  g(e.tmp, 'init', '-q', '-b', 'main', repo);
  g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  g(repo, 'worktree', 'add', '-q', '-b', 'feat/1-x', wt);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  mkdirSync(path.join(e.home, '.codex'));
  writeFileSync(path.join(e.home, '.codex', 'auth.json'), '{}');
  const { command } = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'), '--dry-run').json;
  const table = command.find((a) => a.startsWith('permissions.samsara_resolver.filesystem='));
  assert.equal(table, `permissions.samsara_resolver.filesystem={${JSON.stringify(realpathSync(path.join(e.home, '.codex', 'auth.json')))}="deny"}`);
  assert.ok(command.includes('--ignore-user-config'));
  assert.ok(!command.includes('-s') && !command.includes('--add-dir'), JSON.stringify(command));
});

test('요약은 지침만 가리고 200자 넘는 경로는 그대로 보여준다', () => {
  const e = env();
  const wt = path.join(e.tmp, 'w'.repeat(210));
  mkdirSync(wt);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const run = (runner) => resolver(e, 'run', '--runner', runner, '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'), '--dry-run').json.command;
  const codex = run('codex');
  assert.equal(codex[codex.indexOf('-C') + 1], wt);
  assert.ok(!codex.includes('<지침>'), JSON.stringify(codex));
  const claude = run('claude');
  assert.deepEqual(claude.slice(-2), ['--append-system-prompt', '<지침 및 작업>']);
  assert.equal(claude.filter((a) => a === '<지침 및 작업>').length, 1);
});

test('워크트리의 HEAD 를 못 읽으면 CLI 를 부르지 않고 멈춘다', () => {
  const e = env();
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', e.tmp, '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 2);
  assert.match(r.json.error, /HEAD/);
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

for (const [name, probe, errorCode, error] of [
  ['샌드박스를 띄우지 못하면', "console.error('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'); process.exit(1);", 'SANDBOX_UNAVAILABLE', /bwrap.*Operation not permitted/],
  ['샌드박스에서 인증 파일이 열리면', 'process.exit(42);', 'CODEX_AUTH_PROTECTION_UNVERIFIED', /인증 파일/],
  ['점검이 결과 없이 끝나면', 'process.exit(0);', 'SANDBOX_UNAVAILABLE', /사전 점검 실패/],
]) {
  test(`Codex ${name} 모델을 실행하지 않는다`, () => {
    const e = env();
    const marker = path.join(e.tmp, 'model-called');
    writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { ${probe} }
require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes');
`);
    writeFileSync(path.join(e.tmp, 'p.md'), 'x');
    const r = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'));
    assert.equal(r.code, 2);
    assert.equal(r.json.errorCode, errorCode);
    assert.match(r.json.error, error);
    assert.equal(existsSync(marker), false);
  });
}

test('Codex 샌드박스 점검은 사용자 config 가 없는 CODEX_HOME 에서 돈다', () => {
  const e = env();
  mkdirSync(path.join(e.home, '.codex'));
  writeFileSync(path.join(e.home, '.codex', 'config.toml'), '');
  const seen = path.join(e.tmp, 'sandbox-home');
  writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.env.CODEX_HOME, fs.readdirSync(process.env.CODEX_HOME)])); console.log('SAMSARA_AUTH_BLOCKED'); process.exit(0); }
`);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const [home, entries] = JSON.parse(readFileSync(seen, 'utf8'));
  assert.notEqual(home, path.join(e.home, '.codex'));
  assert.deepEqual(entries, []);
  assert.equal(existsSync(home), false);
});

test('CLI 가 실패하면 exit 3 과 stderr 꼬리를 돌려준다', () => {
  const e = env();
  writeFileSync(path.join(e.bin, 'claude'), `#!${process.execPath}\nconsole.error('boom'); process.exit(7);\n`);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'claude', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.ok, false);
  assert.match(r.json.stderr, /boom/);
});

/** main 과 feat 가 같은 줄을 고쳐 merge 가 충돌로 멈춘 링크 워크트리. */
function conflicted(e, base = 'base\n') {
  const main = path.join(e.tmp, 'main');
  const repo = path.join(e.tmp, 'repo');
  const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  writeFileSync(path.join(main, 'a.txt'), base);
  g(main, 'add', '-A'); g(main, 'commit', '-qm', 'base');
  g(main, 'worktree', 'add', '-q', '-b', 'feat/1-x', repo);
  writeFileSync(path.join(repo, 'a.txt'), 'feat\n');
  g(repo, 'commit', '-qam', 'feat');
  writeFileSync(path.join(main, 'a.txt'), 'main\n');
  g(main, 'commit', '-qam', 'main');
  g(repo, 'merge', 'main');
  return { repo, head: g(repo, 'rev-parse', 'HEAD').stdout.trim() };
}

/** -C 워크트리에서 주어진 셸 명령을 돌리는 가짜 codex. */
function codexDoing(e, script) {
  writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const { execSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { console.log('SAMSARA_AUTH_BLOCKED'); process.exit(0); }
execSync(${JSON.stringify(script)}, { cwd: args[args.indexOf('-C') + 1], stdio: 'ignore' });
`);
}

function runIn(e, repo) {
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', repo,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')],
  { cwd: e.tmp, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home } });
  return { code: r.status, json: JSON.parse(r.stdout) };
}

test('merge 중에 resolver 가 커밋하면 exit 3 과 되돌릴 sha 를 돌려준다', () => {
  const e = env();
  const { repo, head } = conflicted(e);
  codexDoing(e, 'echo resolved > a.txt && git add a.txt && git -c user.name=t -c user.email=t@t commit -qm sneaky');
  const r = runIn(e, repo);
  assert.equal(r.code, 3);
  assert.equal(r.json.headChanged, true);
  assert.equal(r.json.headBefore, head);
  assert.match(r.json.error, new RegExp(`reset --hard ${head}`));
});

test('resolver 가 merge 상태를 지우면 HEAD 가 그대로여도 실패한다', () => {
  const e = env();
  const { repo } = conflicted(e);
  codexDoing(e, 'git merge --abort');
  const r = runIn(e, repo);
  assert.equal(r.code, 3);
  assert.equal(r.json.headChanged, undefined);
  assert.equal(r.json.mergeLost, true);
});

test('마커만 걷어낸 정상 해소는 가드에 걸리지 않는다', () => {
  const e = env();
  const { repo } = conflicted(e);
  codexDoing(e, 'printf "feat\\nmain\\n" > a.txt');
  const r = runIn(e, repo);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);
});


test('agy 호스트에서 codex, claude, agy 순으로 선택한다', () => {
  for (const [options, expected] of [[{ agy: true }, 'codex'], [{ codex: false, agy: true }, 'claude'], [{ codex: false, claude: false, agy: true }, 'agy']]) {
    const e = env(options);
    const result = spawnSync(process.execPath, [SCRIPT, 'resolver', 'runner'], {
      cwd: e.tmp, encoding: 'utf8', env: { PATH: e.bin, HOME: e.home, ANTIGRAVITY_AGENT: '1' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).runner, expected);
  }
});

test('agy 사다리는 지정된 모델 한 단계다', () => {
  const r = resolver(env({ agy: true }), 'ladder', '--runner', 'agy');
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.steps.map((s) => s.model), ['gemini-4-neon-high']);
});

test('agy 충돌 해소는 제한 권한으로 모델을 지정한다', () => {
  const e = env({ agy: true });
  const wt = gitRepo(e);
  const prompt = path.join(e.tmp, 'prompt.md');
  writeFileSync(prompt, '충돌 해결');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--out', path.join(e.tmp, 'out'));
  assert.equal(r.code, 0, r.stderr);
  const call = JSON.parse(readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim());
  assert.equal(call.name, 'agy');
  assert.match(call.input, /yamato-merge-resolver/);
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'gemini-4-neon-high');
  assert.equal(call.args[call.args.indexOf('--mode') + 1], 'accept-edits');
  assert.equal(call.args.includes('--dangerously-skip-permissions'), false);
  assert.ok(JSON.parse(call.args[call.args.indexOf('--settings') + 1]).permissions.deny.includes('command(git push)'));
});


test('agy 모델을 사용할 수 없으면 다른 모델로 바꾸지 않고 오류를 보고한다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.error('invalid model selection'); process.exit(1);\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.ok, false);
  assert.match(r.json.stderr, /invalid model selection/);
});


test('agy가 충돌 해소 중 커밋하면 실패로 판정한다', () => {
  const e = env({ agy: true });
  const { repo } = conflicted(e);
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nrequire('node:child_process').execSync('echo resolved > a.txt && git add a.txt && git -c user.name=t -c user.email=t@t commit -qm sneaky', {stdio:'ignore'});\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.headChanged, true);
});


test('설정된 agy를 포함해 실행 가능한 CLI가 없으면 실패한다', () => {
  const e = env({ codex: false, claude: false });
  mkdirSync(path.join(e.home, '.issue'));
  writeFileSync(path.join(e.home, '.issue', 'settings.json'), JSON.stringify({ merge: { resolverRunner: 'agy' } }));
  const r = resolver(e, 'runner');
  assert.equal(r.code, 2);
  assert.equal(r.json.runner, null);
});


test('agy가 권한 거부로 응답 없이 성공 종료해도 실패로 판정한다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.error('headless mode auto-denied'); process.exit(0);\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.ok, false);
  assert.match(r.json.stderr, /auto-denied/);
});


test('agy 도구가 거부된 뒤 응답을 반환해도 실패로 판정한다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'step_update',step_update:{step_type:'tool',state:'ERROR',tool_info:{error:{message:'permission denied'}}}}));\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'done'}}));\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.ok, false);
  assert.match(r.json.error, /permission denied/);
});

test('검사는 agy 권한에 넣지 않고 호출자가 실행해 결과를 합친다', () => {
  const e = env({ agy: true });
  const wt = gitRepo(e);
  const prompt = path.join(e.tmp, 'p.md');
  const checks = path.join(e.tmp, 'checks.json');
  const out = path.join(e.tmp, 'result.json');
  writeFileSync(prompt, 'x');
  writeFileSync(path.join(wt, 'check.js'), "require('node:fs').writeFileSync('checked', 'ok')");
  writeFileSync(checks, JSON.stringify([{command: `${process.execPath} check.js`, baseExit: 0, branchExit: 0}]));
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--checks-file', checks, '--out', out);
  assert.equal(r.code, 0, JSON.stringify(r));
  const call = JSON.parse(readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim());
  const { allow, deny } = JSON.parse(call.args[call.args.indexOf('--settings') + 1]).permissions;
  assert.equal(allow.some((rule) => rule.includes('check.js') || rule.includes('node')), false);
  assert.ok(deny.includes('command(git push)'));
  assert.equal(readFileSync(path.join(wt, 'checked'), 'utf8'), 'ok');
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).checks[0].ok, true);
});

test('검사 목록에서 복합 명령은 CLI를 호출하기 전에 거부한다', () => {
  const e = env({ agy: true });
  const prompt = path.join(e.tmp, 'p.md');
  const checks = path.join(e.tmp, 'checks.json');
  writeFileSync(prompt, 'x');
  writeFileSync(checks, JSON.stringify([{command:'node --test x.mjs && git push',baseExit:0,branchExit:0}]));
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'agy', '--step', '1', '--worktree', e.tmp, '--prompt-file', prompt, '--checks-file', checks, '--out', path.join(e.tmp, 'o')], { cwd: e.tmp, encoding: 'utf8', env: { PATH: e.bin, HOME: e.home } });
  assert.equal(r.status, 2);
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

test('agy 최종 결과의 denied_actions는 응답이 있어도 실패다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'done',denied_actions:[{action:'command'}]}}));\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(r.json.ok, false);
});


test('agy 공백 응답은 실패다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(path.join(e.tmp, 'agy-ran'))}, 'yes');\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'  \\n '}}));\n`);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(readFileSync(path.join(e.tmp, 'agy-ran'), 'utf8'), 'yes');
  assert.equal(r.code, 3);
  assert.equal(r.json.code, 0);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, 'agy 결과가 없거나 완료되지 않았다.');
});

test('기본 충돌의 공통 조상을 제공하면서 편집된 파일을 보존한다', () => {
  const e = env({ agy: true });
  const { repo } = conflicted(e);
  const before = readFileSync(path.join(repo, 'a.txt'), 'utf8') + 'manual change\n';
  writeFileSync(path.join(repo, 'a.txt'), before);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 0, JSON.stringify(r));
  const call = JSON.parse(readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim());
  assert.match(call.input, /공통 조상/);
  assert.match(call.input, /base\\n/);
  assert.equal(readFileSync(path.join(repo, 'a.txt'), 'utf8'), before);
});

test('기준선 대비 새 검사 실패는 confirmed와 escalate로 남긴다', () => {
  const e = env({ agy: true });
  const wt = gitRepo(e);
  const prompt = path.join(e.tmp, 'p.md');
  const checks = path.join(e.tmp, 'checks.json');
  const out = path.join(e.tmp, 'out');
  writeFileSync(prompt, 'x');
  writeFileSync(path.join(wt, 'failure.js'), 'process.exit(1)');
  writeFileSync(checks, JSON.stringify([{command: `${process.execPath} failure.js`, baseExit: 0, branchExit: 0}]));
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--checks-file', checks, '--out', out);
  assert.equal(r.code, 0, JSON.stringify(r));
  const result = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(result.verdict, 'escalate');
  assert.equal(result.semanticRisks[0].classification, 'confirmed');
});

test('호출자가 검사를 주지 않았으면 agy가 주장한 검사 결과를 채택하지 않는다', () => {
  const e = env({ agy: true });
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:JSON.stringify({verdict:'resolved',resolved:[],semanticRisks:[],checks:[{command:'unrun',ok:true}]})}}));\n`);
  const prompt = path.join(e.tmp, 'p.md');
  const out = path.join(e.tmp, 'out');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', gitRepo(e), '--prompt-file', prompt, '--out', out);
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).checks, []);
});

test('대용량 공통 조상은 AGY 표준입력에 빠짐없이 전달된다', () => {
  const e = env({ agy: true });
  const base = `${String.fromCharCode(0xfeff)}${'a'.repeat(2 * 1024 * 1024)}\n끝\n`;
  const { repo } = conflicted(e, base);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, '작업');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 0, JSON.stringify(r));
  const call = JSON.parse(readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim());
  const ancestors = JSON.parse(call.input.split('# 충돌 파일 공통 조상 (JSON 데이터)\n')[1]);
  assert.deepEqual(ancestors, [{ path: 'a.txt', content: base }]);
});

for (const [name, base, expectedError] of [
  ['NUL 바이너리', Buffer.from([0x61, 0, 0x62]), /공통 조상을 읽을 수 없다/],
  ['잘못된 UTF-8', Buffer.from([0x61, 0xff, 0x62]), /공통 조상을 읽을 수 없다/],
  ['크기 초과', 'a'.repeat(16 * 1024 * 1024 + 1), /공통 조상 크기 합계가 16 MiB를 초과한다/],
]) {
  test(`agy 실행 전에 공통 조상을 거부한다 — ${name}`, () => {
    const e = env({ agy: true });
    const { repo } = conflicted(e, base);
    const prompt = path.join(e.tmp, 'p.md');
    writeFileSync(prompt, 'x');
    const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
    assert.equal(r.code, 2, JSON.stringify(r));
    assert.match(r.json.error, expectedError);
    assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
  });
}

test('여러 공통 조상의 크기 합계도 제한한다', () => {
  const e = env({ agy: true });
  const { repo } = conflicted(e, 'a'.repeat(9 * 1024 * 1024));
  const stages = spawnSync('git', ['ls-files', '-u'], { cwd: repo, encoding: 'utf8' });
  const base = stages.stdout.match(/^\d+ ([0-9a-f]+) 1\t/m)?.[1];
  assert.ok(base);
  const add = spawnSync('git', ['update-index', '--index-info'], { cwd: repo, input: `100644 ${base} 1\tb.txt\n`, encoding: 'utf8' });
  assert.equal(add.status, 0, add.stderr);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 2, JSON.stringify(r));
  assert.match(r.json.error, /공통 조상 크기 합계가 16 MiB를 초과한다/);
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

test('공통 조상 읽기 실패 시 agy를 실행하지 않는다', () => {
  const e = env({ agy: true });
  const { repo } = conflicted(e);
  const git = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(e.bin, 'git'), `#!${process.execPath}\nconst {spawnSync} = require('node:child_process');\nconst args = process.argv.slice(2);\nif (args[0] === 'cat-file' && args[1] === 'blob') process.exit(1);\nconst r = spawnSync(${JSON.stringify(git)}, args, {stdio:'inherit'});\nprocess.exit(r.status ?? 1);\n`);
  chmodSync(path.join(e.bin, 'git'), 0o755);
  const prompt = path.join(e.tmp, 'p.md');
  writeFileSync(prompt, 'x');
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', repo, '--prompt-file', prompt, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 2, JSON.stringify(r));
  assert.match(r.json.error, /공통 조상을 읽을 수 없다/);
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

for (const [name, diagnostic, baseExit, branchExit, classification, reason] of [
  ['경로가 나온 새 실패', 'src/a.js:42 failure', 0, 0, 'confirmed', 'merge 로 생긴 실패'],
  ['범위 불명 새 실패', 'general failure', 0, 0, 'confirmed', 'merge 로 생긴 실패'],
  ['기준선 없는 실패', 'general failure', null, 0, 'unknown', '비교 불가'],
  ['기존 실패', 'general failure', 1, 0, 'unknown', 'pre-existing'],
  ['브랜치 실패', 'general failure', 0, 1, 'unknown', 'branch-regression'],
]) {
  test(`검사 결과를 파일별로 보존한다 — ${name}`, () => {
    const e = env({ agy: true });
    const wt = gitRepo(e);
    const response = { verdict: 'partial', resolved: [{path:'src/a.js'}, {path:'src/b.js'}], regenerate: [], escalate: [{path:'old.js', reason:'기존 사유', options:[]}], semanticRisks: [] };
    writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:${JSON.stringify(JSON.stringify(response))}}}));\n`);
    writeFileSync(path.join(wt, 'failure.js'), `console.log('stdout diagnostic'); console.error(${JSON.stringify(diagnostic)}); process.exit(1);`);
    const prompt = path.join(e.tmp, 'p.md');
    const checks = path.join(e.tmp, 'checks.json');
    const out = path.join(e.tmp, 'out');
    writeFileSync(prompt, 'x');
    writeFileSync(checks, JSON.stringify([{command: `${process.execPath} failure.js`, baseExit, branchExit}]));
    const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--checks-file', checks, '--out', out);
    assert.equal(r.code, 0, JSON.stringify(r));
    const result = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(result.resolved, []);
    assert.deepEqual(result.escalate.map((item) => item.path), ['old.js', 'src/a.js', 'src/b.js']);
    assert.equal(result.escalate[0].reason, '기존 사유');
    for (const item of result.escalate.slice(1)) {
      assert.ok(item.reason.includes(reason));
      assert.ok(item.reason.includes('검사 범위 불명'));
    }
    assert.equal(result.verdict, 'escalate');
    assert.equal(result.checks[0].classification, classification);
    assert.equal(result.semanticRisks[0].classification, classification);
    assert.match(result.checks[0].stdout, /stdout diagnostic/);
    assert.match(result.checks[0].stderr, new RegExp(diagnostic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.ok(result.semanticRisks[0].supportingEvidence.some((item) => item.includes(diagnostic)));
  });
}

test('파일 성공 로그 뒤 다른 경로에서 전체 검사가 실패해도 범위 불명으로 보류한다', () => {
  const e = env({ agy: true });
  const wt = gitRepo(e);
  const response = { verdict: 'partial', resolved: [{path:'src/a.js'}, {path:'src/b.js'}], regenerate: [{path:'generated.js', reason:'재생성'}], escalate: [{path:'old.js', reason:'기존 사유', options:[]}], semanticRisks: [] };
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:${JSON.stringify(JSON.stringify(response))}}}));\n`);
  writeFileSync(path.join(wt, 'failure.js'), "console.log('PASS src/a.js TOKEN=example-secret-value'); console.error('FAIL config/global.js PASSWORD=example-secret-value'); process.exit(1);");
  const prompt = path.join(e.tmp, 'p.md');
  const checks = path.join(e.tmp, 'checks.json');
  const out = path.join(e.tmp, 'out');
  writeFileSync(prompt, 'x');
  writeFileSync(checks, JSON.stringify([{command: `${process.execPath} failure.js`, baseExit: 0, branchExit: 0}]));
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--checks-file', checks, '--out', out);
  assert.equal(r.code, 0, JSON.stringify(r));
  const result = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(result.resolved, []);
  assert.deepEqual(result.regenerate, response.regenerate);
  assert.deepEqual(result.escalate[0], response.escalate[0]);
  assert.deepEqual(result.escalate.slice(1).map(({path}) => path), ['src/a.js', 'src/b.js']);
  for (const item of result.escalate.slice(1)) assert.match(item.reason, /merge 로 생긴 실패.*검사 범위 불명/);
  assert.equal(result.verdict, 'partial');
  assert.equal(result.checks[0].classification, 'confirmed');
  assert.match(result.checks[0].stdout, /PASS src\/a\.js/);
  assert.match(result.checks[0].stderr, /FAIL config\/global\.js/);
  assert.match(result.checks[0].stdout, /TOKEN=\[REDACTED\]/);
  assert.match(result.checks[0].stderr, /PASSWORD=\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(result), /example-secret-value/);
});

test('agy 결과의 구조가 잘못됐으면 검사를 실행하지 않고 실패한다', () => {
  const e = env({ agy: true });
  const wt = gitRepo(e);
  writeFileSync(path.join(e.bin, 'agy'), `#!${process.execPath}\nconsole.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'{}'}}));\n`);
  writeFileSync(path.join(wt, 'check.js'), "require('node:fs').writeFileSync('ran', 'yes')");
  const prompt = path.join(e.tmp, 'p.md');
  const checks = path.join(e.tmp, 'checks.json');
  writeFileSync(prompt, 'x');
  writeFileSync(checks, JSON.stringify([{command: `${process.execPath} check.js`, baseExit: 0, branchExit: 0}]));
  const r = resolverWithGit(e, 'run', '--runner', 'agy', '--step', '1', '--worktree', wt, '--prompt-file', prompt, '--checks-file', checks, '--out', path.join(e.tmp, 'o'));
  assert.equal(r.code, 3);
  assert.equal(existsSync(path.join(wt, 'ran')), false);
});

/** 인증 파일을 갖춘 안전한 배치. 각 사례는 여기서 한 곳만 위험하게 바꾼다. */
function layout(e) {
  const wt = gitRepo(e);
  const codexHome = path.join(e.home, '.codex');
  mkdirSync(codexHome);
  writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  return { wt, repo: path.join(e.tmp, 'repo'), codexHome, auth: path.join(codexHome, 'auth.json') };
}

function runLayout(e, worktree, extraEnv = {}) {
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', worktree,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')],
  { cwd: e.tmp, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, ...extraEnv } });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null };
}

test('안전한 링크 워크트리는 codex 를 실행한다', () => {
  const e = env();
  const { wt } = layout(e);
  const r = runLayout(e, wt);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(JSON.parse(readFileSync(path.join(e.bin, 'calls.jsonl'), 'utf8').trim()).args[0], 'exec');
});

function codexHomeAt(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'auth.json'), '{}');
  return dir;
}

const git = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd }).status, 0, args.join(' '));

for (const [name, unsafe] of [
  ['main 체크아웃', (f) => ({ worktree: f.repo })],
  ['워크트리 안의 CODEX_HOME', (f) => ({ env: { CODEX_HOME: codexHomeAt(path.join(f.wt, '.codex')) } })],
  ['/tmp 아래 CODEX_HOME', (f, e, tmp) => ({ env: { CODEX_HOME: codexHomeAt(path.join(tmp, 'codex')) } })],
  ['TMPDIR 아래 CODEX_HOME', (f, e) => ({ env: { TMPDIR: path.join(e.tmp, 'tmpdir'), CODEX_HOME: codexHomeAt(path.join(e.tmp, 'tmpdir', 'codex')) } })],
  ['/tmp 를 거치는 auth.json 심볼릭 링크', (f, e, tmp) => {
    writeFileSync(path.join(e.home, 'real-auth.json'), '{}');
    symlinkSync(path.join(e.home, 'real-auth.json'), path.join(tmp, 'auth.json'));
    rmSync(f.auth);
    symlinkSync(path.join(tmp, 'auth.json'), f.auth);
  }],
  ['.. 가 있는 CODEX_HOME', (f) => {
    mkdirSync(path.join(f.wt, 'sub'));
    return { env: { CODEX_HOME: `${path.dirname(f.auth)}/../${path.basename(path.dirname(f.auth))}` } };
  }],
  ['인증 파일 하드링크', (f) => linkSync(f.auth, path.join(f.wt, 'auth-link'))],
  ['/tmp 아래 저장소', (f, e, tmp) => ({ worktree: gitRepo(e, tmp) })],
  ['워크트리 안의 core.hooksPath', (f) => git(f.repo, 'config', 'core.hooksPath', '.githooks')],
  ['워크트리 안의 include.path', (f) => git(f.repo, 'config', 'include.path', path.join(f.wt, 'extra.config'))],
  ['Git config 하드링크', (f) => linkSync(path.join(f.repo, '.git', 'config'), path.join(f.wt, 'config-link'))],
  // 그 config 는 모델이 고칠 수 있다. 가짜 index 항목을 얹으면 뒤의 `git add -u` 가 gitlink 로 올린다.
  ['원래 있던 중첩 저장소', (f) => mkdirSync(path.join(f.wt, 'vendor', '.git'), { recursive: true })],
  ['활성 hook', (f) => writeFileSync(path.join(f.repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nnpm run lint\n', { mode: 0o755 })],
  ['fsmonitor 명령', (f) => git(f.repo, 'config', 'core.fsmonitor', 'sh watch.sh')],
  ['filter 명령', (f) => git(f.repo, 'config', 'filter.x.clean', 'sh clean.sh')],
  ['git-lfs 뒤에 덧붙인 filter', (f) => git(f.repo, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f; sh x.sh')],
  ['merge driver', (f) => git(f.repo, 'config', 'merge.x.driver', 'sh merge.sh %A')],
  ['textconv', (f) => git(f.repo, 'config', 'diff.x.textconv', 'sh show.sh')],
  ['상대 경로 credential helper', (f) => git(f.repo, 'config', 'credential.helper', '!sh ./scripts/cred.sh')],
  ['워크트리 안의 sshCommand', (f) => git(f.repo, 'config', 'core.sshCommand', `${f.wt}/ssh.sh -v`)],
  ['/tmp 의 로컬 remote', (f, e, tmp) => git(f.repo, 'remote', 'add', 'origin', path.join(tmp, 'bare.git'))],
  ['워크트리를 가리키는 상대 file remote', (f) => git(f.repo, 'remote', 'add', 'origin', './bare.git')],
  ['pushurl 만 /tmp 인 remote', (f, e, tmp) => {
    git(f.repo, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
    git(f.repo, 'config', 'remote.origin.pushurl', `file://${tmp}/bare.git`);
  }],
  ['insteadOf 로 /tmp 를 가리키는 remote', (f, e, tmp) => {
    git(f.repo, 'config', `url.${tmp}/.insteadOf`, 'mirror:');
    git(f.repo, 'remote', 'add', 'origin', 'mirror:bare.git');
  }],
  ['percent-encoding 한 file remote', (f, e, tmp) => git(f.repo, 'remote', 'add', 'origin', `file://${tmp.replace('/tmp', '/%74mp')}/bare.git`)],
  ['transport helper remote', (f) => git(f.repo, 'remote', 'add', 'origin', 'ext::sh push.sh')],
  ['gpg.ssh.defaultKeyCommand', (f) => git(f.repo, 'config', 'gpg.ssh.defaultKeyCommand', './k.sh')],
  ['core.gitProxy', (f) => git(f.repo, 'config', 'core.gitProxy', './proxy.sh')],
  ['상대 PATH 항목', (f, e) => ({ env: { PATH: `tools/bin:${e.bin}:${process.env.PATH}` } })],
  ['쓰기가 열린 PATH 항목', (f, e, tmp) => ({ env: { PATH: `${e.bin}:${process.env.PATH}:${tmp}` } })],
  ['gitlink', (f) => git(f.wt, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`)],
  // 허용 목록 밖의 설정과 환경은 무엇을 실행하는지 몰라도 거부한다.
  ['목록에 없는 설정 키', (f) => git(f.repo, 'config', 'core.alternateRefsCommand', 'refs')],
  ['설정으로 둔 hook', (f) => git(f.repo, 'config', 'hook.lint.command', 'sh lint.sh')],
  ['경로 구분자 없는 helper', (f) => git(f.repo, 'config', 'credential.helper', '!sh cred.sh')],
  ['PATH 로 찾는 helper', (f) => git(f.repo, 'config', 'credential.helper', '!gh auth git-credential')],
  ['인자가 붙은 helper', (f) => git(f.repo, 'config', 'credential.helper', '!/bin/sh cred.sh')],
  ['명령을 덧붙인 helper', (f) => git(f.repo, 'config', 'credential.helper', '!/usr/bin/gh;./x.sh')],
  ['스크립트를 부르는 editor', (f) => git(f.repo, 'config', 'core.editor', 'sh edit.sh')],
  ['bare gpg.program', (f) => git(f.repo, 'config', 'gpg.program', 'gpg')],
  ['인자가 붙은 sshCommand', (f) => git(f.repo, 'config', 'core.sshCommand', 'ssh -F ssh.conf')],
  // git 은 이 값의 `~` 를 펼치지 않고 워크트리 기준 상대 경로로 실행한다.
  ['~ 로 시작하는 askPass', (f) => git(f.repo, 'config', 'core.askPass', '~/bin/askpass')],
  ['~ 로 시작하는 helper', (f) => git(f.repo, 'config', 'credential.helper', '~/bin/helper')],
  ['~ 로 시작하는 GIT_SSH', () => ({ env: { GIT_SSH: '~/bin/ssh' } })],
  // 빈 항목과 상대 항목은 호스트 git 의 cwd 인 워크트리에서 라이브러리를 읽게 한다.
  ['LD_LIBRARY_PATH 의 빈 항목', () => ({ env: { LD_LIBRARY_PATH: ':/usr/lib' } })],
  ['상대 DYLD_LIBRARY_PATH', () => ({ env: { DYLD_LIBRARY_PATH: 'lib' } })],
  ['워크트리 밖 상대 remote', (f) => git(f.repo, 'remote', 'add', 'origin', '../bare.git')],
  ['알 수 없는 transport', (f) => git(f.repo, 'remote', 'add', 'origin', 'hg://example.invalid/r')],
  ['다른 이름의 filter 에 둔 git-lfs', (f) => git(f.repo, 'config', 'filter.x.clean', 'git-lfs clean -- %f')],
  ['filter 속성이 있는 추적 파일', (f) => {
    writeFileSync(path.join(f.wt, '.gitattributes'), '*.bin filter=lfs\n');
    writeFileSync(path.join(f.wt, 'a.bin'), 'x');
    git(f.wt, 'add', '-A');
  }],
  ['remote 이름이 아닌 pushRemote', (f) => git(f.repo, 'config', 'branch.wt.pushRemote', './bare.git')],
  ...[
    ['GIT_SSH_COMMAND', 'ssh'], ['GIT_EXEC_PATH', '/usr/lib/git-core'], ['GIT_PROXY_COMMAND', '/bin/true'],
    ['GIT_CONFIG_COUNT', '0'], ['GIT_CONFIG_PARAMETERS', "'a.b'='c'"], ['GIT_CONFIG_GLOBAL', '/dev/null'],
    ['GIT_TEMPLATE_DIR', '/usr/share'], ['GIT_EXTERNAL_DIFF', 'sh diff.sh'],
    ['EDITOR', 'sh edit.sh'], ['PAGER', './pager'], ['GIT_ASKPASS', './ask.sh'], ['SSH_ASKPASS', 'ask'],
  ].map(([key, value]) => [`환경 변수 ${key}`, () => ({ env: { [key]: value } })]),
]) {
  test(`codex 는 위험한 배치에서 모델을 부르지 않는다 — ${name}`, (t) => {
    const tmp = mkdtempSync('/tmp/samsara-resolver-unsafe-');
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const e = env();
    const fixture = layout(e);
    const changed = unsafe(fixture, e, tmp) ?? {};
    const r = runLayout(e, changed.worktree ?? fixture.wt, changed.env);
    assert.equal(r.code, 2, JSON.stringify(r.json));
    assert.equal(r.json.errorCode, 'CODEX_LAYOUT_UNSUPPORTED');
    assert.match(r.json.error, /claude runner.*보호/);
    assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
  });
}

/** 충돌 중인 링크 워크트리에서 가짜 codex 가 `body` 를 모델 명령처럼 실행한다. */
function runConflict(t, body, setup = () => {}) {
  const e = env();
  const { wt, repo } = layout(e);
  const other = path.join(e.tmp, 'other');
  git(repo, 'worktree', 'add', '-q', '-b', 'other', other);
  for (const [dir, text] of [[other, 'B\n'], [wt, 'A\n']]) {
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src', 'a.txt'), text);
    git(dir, 'add', '-A');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', text.trim());
  }
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', 'other'], { cwd: wt });
  writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { console.log('SAMSARA_AUTH_BLOCKED'); process.exit(0); }
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
${body}
fs.writeFileSync(args[args.indexOf('-o') + 1], '{}');
`);
  setup({ e, wt, repo });
  return { e, wt, r: runLayout(e, wt), index: () => spawnSync('git', ['ls-files', '-s'], { cwd: wt, encoding: 'utf8' }).stdout };
}

function resolveContinue(e, wt, extraEnv = {}) {
  return spawnSync(process.execPath, [SCRIPT, 'resolve', '--continue', '--worktree', wt],
    { cwd: wt, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, ...extraEnv } });
}

for (const [name, change] of [
  ['hook 이 생기면', (wt, e) => {
    writeFileSync(path.join(e.tmp, 'repo', '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
    return {};
  }],
  ['목록 밖 설정이 생기면', (wt) => {
    git(wt, 'config', 'core.alternateRefsCommand', 'refs');
    return {};
  }],
  ['git 실행 환경 변수가 있으면', () => ({ GIT_SSH_COMMAND: 'ssh' })],
]) {
  test(`codex 로 해소한 워크트리는 ${name} --continue 가 커밋하지 않는다`, (t) => {
    const { e, r, wt } = runConflict(t, `fs.writeFileSync('src/a.txt', 'A\\nB\\n');
git('add', 'src/a.txt');`);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    git(wt, 'config', 'user.name', 't');
    git(wt, 'config', 'user.email', 't@t');
    const head = () => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).stdout;
    const before = head();
    const done = resolveContinue(e, wt, change(wt, e));
    assert.equal(done.status, 2, done.stdout + done.stderr);
    assert.equal(JSON.parse(done.stdout).errorCode, 'CODEX_LAYOUT_UNSUPPORTED');
    assert.equal(head(), before);
  });
}

/** git-lfs 를 설정하고, 불리면 `lfs.log` 를 남기는 가짜 git-lfs 를 PATH 에 둔다. */
function fakeLfs({ e, repo }) {
  writeFileSync(path.join(e.bin, 'git-lfs'), `#!/bin/sh\necho "$@" >> '${path.join(e.tmp, 'lfs.log')}'\ncat\n`, { mode: 0o755 });
  git(repo, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f');
  git(repo, 'config', 'filter.lfs.smudge', 'git-lfs smudge -- %f');
}

const RESOLVE = `fs.writeFileSync('src/a.txt', 'A\\nB\\n');
git('add', 'src/a.txt');`;

test('모델이 만든 속성으로는 stage 와 --continue 에서 filter 가 실행되지 않는다', (t) => {
  const { e, r, wt } = runConflict(t, `fs.writeFileSync('.gitattributes', '* filter=lfs\\n');
fs.writeFileSync('src/a.txt', 'A\\nB\\n');
execFileSync('git', ['-c', 'filter.lfs.clean=', 'add', 'src/a.txt']);`, fakeLfs);
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.match(r.json.error, /filter 속성/);
  git(wt, 'config', 'user.name', 't');
  git(wt, 'config', 'user.email', 't@t');
  const done = resolveContinue(e, wt);
  assert.equal(done.status, 2, done.stdout + done.stderr);
  assert.equal(existsSync(path.join(e.tmp, 'lfs.log')), false);
});

test('정상 text 충돌 해소는 양쪽 내용을 담고 미해결 항목을 없앤다', (t) => {
  const { r, wt, index } = runConflict(t, RESOLVE);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.match(index(), /^100644 [0-9a-f]+ 0\tsrc\/a\.txt\n$/);
  assert.equal(spawnSync('git', ['show', ':src/a.txt'], { cwd: wt, encoding: 'utf8' }).stdout, 'A\nB\n');
});

test('해소 결과의 실행 권한과 삭제를 index 에 반영한다', (t) => {
  const executable = runConflict(t, `${RESOLVE}
fs.chmodSync('src/a.txt', 0o755);`);
  assert.match(executable.index(), /^100755 [0-9a-f]+ 0\tsrc\/a\.txt\n$/);
  const removed = runConflict(t, `fs.rmSync('src/a.txt');
git('rm', '-q', '--cached', 'src/a.txt');`);
  assert.equal(removed.r.code, 0, JSON.stringify(removed.r.json));
  assert.equal(removed.index(), '');
});

/** src/a.txt 의 stage 2·3 mode 를 바꿔 다시 적는다. */
function restage(wt, key, modes) {
  git(wt, 'config', key, 'false');
  const lines = spawnSync('git', ['ls-files', '-u'], { cwd: wt, encoding: 'utf8' }).stdout.trim().split('\n');
  const input = lines.map((line) => {
    const [, sha, stage] = line.split(/\s+/);
    return `${modes[stage]} ${sha} ${stage}\tsrc/a.txt\n`;
  }).join('');
  assert.equal(spawnSync('git', ['update-index', '--index-info'], { cwd: wt, input: `0 ${'0'.repeat(40)}\tsrc/a.txt\n${input}` }).status, 0);
}

for (const [name, key, modes, expected] of [
  ['filemode 를 보지 않으면 ours 의 실행 권한을 따른다', 'core.filemode', { 2: '100644', 3: '100755' }, '100644'],
  ['symlinks 를 쓰지 않으면 링크 충돌을 링크로 담는다', 'core.symlinks', { 2: '120000', 3: '120000' }, '120000'],
]) {
  test(`해소 결과의 mode: ${name}`, (t) => {
    const { r, index } = runConflict(t, RESOLVE, ({ wt }) => restage(wt, key, modes));
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.match(index(), new RegExp(`^${expected} [0-9a-f]+ 0\\tsrc/a\\.txt\\n$`));
  });
}

test('SHA-256 저장소의 해소 결과도 index 에 담는다', (t) => {
  process.env.GIT_DEFAULT_HASH = 'sha256';
  t.after(() => delete process.env.GIT_DEFAULT_HASH);
  const { r, index } = runConflict(t, RESOLVE);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.match(index(), /^100644 [0-9a-f]{64} 0\tsrc\/a\.txt\n$/);
});

test('모델이 .git 포인터를 바꾸면 되돌리고 실패한다', (t) => {
  const { r, wt } = runConflict(t, `${RESOLVE}
fs.writeFileSync('.git', 'gitdir: ' + process.cwd() + '/.fake\\n');`);
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.match(r.json.error, /\.git/);
  assert.match(readFileSync(path.join(wt, '.git'), 'utf8'), /\/worktrees\/wt\n$/);
});

test('모델 실행 중 구성이 지원 범위를 벗어나면 index 에 쓰지 않는다', (t) => {
  const { r, index } = runConflict(t, `${RESOLVE}
fs.writeFileSync('../repo/.git/hooks/post-index-change', '#!/bin/sh\\n', { mode: 0o755 });`);
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.match(r.json.error, /hook/);
  assert.doesNotMatch(index(), / 0\tsrc\/a\.txt/);
});

test('줄바꿈 변환 대상에 CRLF 로 해소하면 index 에 쓰지 않는다', (t) => {
  const { r, index } = runConflict(t, `fs.writeFileSync('src/a.txt', 'A\\r\\nB\\r\\n');
git('add', 'src/a.txt');`, ({ repo }) => git(repo, 'config', 'core.autocrlf', 'input'));
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.match(r.json.error, /CRLF/);
  assert.doesNotMatch(index(), / 0\tsrc\/a\.txt/);
});

test('원시 바이트로 담을 수 없는 속성의 충돌 파일이면 모델을 부르지 않는다', (t) => {
  const { e, r } = runConflict(t, RESOLVE, ({ wt }) => writeFileSync(path.join(wt, '.gitattributes'), '*.txt ident\n'));
  assert.equal(r.code, 2, JSON.stringify(r.json));
  assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false);
});

test('호스트 git 의 환경은 허용한 변수만으로 다시 만든다', async () => {
  const { controlledGitEnv } = await import('./issue-merge-git-trust.mjs');
  const env = controlledGitEnv({ PATH: '/usr/bin', HOME: '/h', EDITOR: 'code', GIT_ASKPASS: '/a', GIT_PAGER: 'less', LD_LIBRARY_PATH: '/l', GIT_AUTHOR_NAME: 't' });
  assert.deepEqual(Object.keys(env).filter((key) => !/^GIT_(CONFIG_|EDITOR|TERMINAL)/.test(key)).sort(), ['GIT_AUTHOR_NAME', 'HOME', 'PATH']);
});

test('codex 가 stage 한 것 중 원래 충돌한 경로만 실제 index 에 반영한다', (t) => {
  const { e, r, wt, index } = runConflict(t, `fs.writeFileSync('src/a.txt', 'A\\nB\\n');
fs.writeFileSync('planted', 'x');
git('add', 'src/a.txt', 'planted');`);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.match(index(), /^100644 [0-9a-f]+ 0\tsrc\/a\.txt$/m);
  assert.doesNotMatch(index(), /planted/);
  git(wt, 'config', 'user.name', 't');
  git(wt, 'config', 'user.email', 't@t');
  const done = resolveContinue(e, wt);
  assert.equal(JSON.parse(done.stdout).committed, true, done.stdout + done.stderr);
  assert.equal(spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: wt, encoding: 'utf8' }).stdout, 'src/a.txt\n');
});

test('codex 가 충돌 파일의 상위 디렉터리를 링크로 바꿔도 밖의 파일을 index 에 담지 않는다', (t) => {
  const { r, wt, index } = runConflict(t, `fs.mkdirSync('../secret');
fs.writeFileSync('../secret/a.txt', 'synthetic-secret\\n');
fs.writeFileSync('src/a.txt', 'resolved\\n');
git('add', 'src/a.txt');
fs.rmSync('src', { recursive: true });
fs.symlinkSync('../secret', 'src');`);
  const secret = spawnSync('git', ['hash-object', '--stdin'], { input: 'synthetic-secret\n', encoding: 'utf8' }).stdout.trim();
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.ok(!index().includes(secret), index());
  assert.equal(spawnSync('git', ['cat-file', '-e', secret], { cwd: wt }).status, 1);
});

for (const [name, onExec] of [
  ['실행 중 생긴 중첩 저장소는 해소 실패다', 'sub/.GIT'],
  ['실행 중 읽을 수 없게 만든 디렉터리는 해소 실패다', 'hidden'],
]) {
  test(`codex 실행 뒤 점검: ${name}`, (t) => {
    const e = env();
    const { wt } = layout(e);
    const made = path.join(wt, onExec);
    t.after(() => existsSync(made) && chmodSync(made, 0o755));
    writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { console.log('SAMSARA_AUTH_BLOCKED'); process.exit(0); }
const made = ${JSON.stringify(made)};
fs.mkdirSync(made, { recursive: true });
if (made.endsWith('hidden')) fs.chmodSync(made, 0);
fs.writeFileSync(args[args.indexOf('-o') + 1], '{}');
`);
    const r = runLayout(e, wt);
    assert.equal(r.code, 3, JSON.stringify(r.json));
    assert.match(r.json.error, /중첩 저장소/);
  });
}

test('흔한 git 설정은 codex 를 막지 않는다', () => {
  const e = env();
  const { wt, repo } = layout(e);
  for (const [key, value] of [
    ['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge -- %f'], ['filter.lfs.process', 'git-lfs filter-process'],
    ['filter.lfs.required', 'true'], ['core.fsmonitor', 'true'], ['core.editor', 'code --wait'], ['core.pager', 'less -FRX'],
    ['credential.helper', 'osxkeychain'], ['gpg.program', '/usr/bin/gpg'], ['core.sshCommand', '/usr/bin/ssh'],
    ['alias.lg', 'log --oneline'], ['init.defaultBranch', 'main'], ['pull.rebase', 'true'], ['merge.conflictStyle', 'zdiff3'],
    ['branch.wt.remote', 'origin'], ['branch.wt.merge', 'refs/heads/wt'], ['branch.wt.vscode-merge-base', 'origin/main'],
    ['worktrunk.default-branch', 'main'], ['http.https://example.invalid/.extraHeader', 'x: y'],
  ]) git(repo, 'config', key, value);
  git(repo, 'config', '--add', 'credential.helper', '!/usr/bin/gh auth git-credential');
  git(repo, 'config', '--add', 'credential.helper', 'cache --timeout=3600');
  writeFileSync(path.join(repo, '.git', 'hooks', 'post-update'), '#!/bin/sh\n', { mode: 0o644 });
  for (const [name, url] of [['origin', 'git@github.com:o/r.git'], ['web', 'https://example.invalid/r.git'], ['ssh', 'ssh://git@[::1]/r.git'], ['disk', path.join(e.home, 'bare.git')]]) {
    git(repo, 'remote', 'add', name, url);
  }
  const r = runLayout(e, wt, {
    GIT_EDITOR: 'true', GIT_PAGER: '', PAGER: 'cat', EDITOR: 'code', GIT_ASKPASS: '/usr/bin/true',
    GIT_AUTHOR_NAME: 't', GIT_TERMINAL_PROMPT: '0', SSH_AUTH_SOCK: '/run/x', LD_LIBRARY_PATH: '/usr/lib:/usr/local/lib',
  });
  assert.equal(r.code, 0, JSON.stringify(r.json));
});

test('codex 배치 점검은 Windows 를 거부한다', async () => {
  const { codexLayoutError } = await import('./issue-merge-resolver.mjs');
  assert.match(codexLayoutError(scratch, {}, 'win32'), /win32/);
});

function recover(e, wt, flags = ['--abort'], extraEnv = {}, nodeArgs = []) {
  const r = spawnSync(process.execPath, [...nodeArgs, SCRIPT, 'resolve', ...flags, '--worktree', wt],
    { cwd: wt, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, ...extraEnv } });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, output: r.stdout + r.stderr };
}

const merging = (wt) => spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt }).status === 0;
const markers = (e) => {
  const dir = path.join(e.home, '.issue', 'codex-resolver');
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
};
const storeDir = (e) => path.join(e.home, '.issue', 'codex-resolver');
const markFile = (e) => path.join(storeDir(e), markers(e)[0]);
const FAIL = `fs.writeFileSync('src/a.txt', 'half\\n');
process.exit(1);`;

test('모델 실행이 실패한 안전한 충돌은 --abort 로 되돌리고 해소 diff 를 남긴다', (t) => {
  const { e, r, wt } = runConflict(t, FAIL);
  assert.equal(r.code, 3, JSON.stringify(r.json));
  assert.equal(markers(e).length, 1);
  const done = recover(e, wt);
  assert.equal(done.code, 0, done.output);
  assert.equal(done.json.aborted, true);
  assert.equal(merging(wt), false);
  assert.equal(readFileSync(path.join(wt, 'src', 'a.txt'), 'utf8'), 'A\n');
  assert.match(readFileSync(done.json.diff, 'utf8'), /half/);
  assert.equal(markers(e).length, 0);
});

for (const [name, body, setup, extraEnv] of [
  ['모델이 filter 속성을 심었으면', `fs.writeFileSync('.gitattributes', '* filter=lfs\\n');
${FAIL}`, fakeLfs, {}],
  ['실행 환경을 믿을 수 없으면', FAIL, () => {}, { GIT_SSH_COMMAND: 'ssh' }],
]) {
  test(`${name} --abort 와 재시작은 git 상태를 바꾸지 않고 멈춘다`, (t) => {
    const { e, wt, index } = runConflict(t, body, setup);
    const before = index();
    for (const flags of [['--abort'], [], ['--continue']]) {
      git(wt, 'config', 'user.name', 't');
      git(wt, 'config', 'user.email', 't@t');
      const done = recover(e, wt, flags, extraEnv);
      assert.equal(done.code, 2, `${flags}: ${done.output}`);
      assert.equal(done.json.errorCode, 'CODEX_LAYOUT_UNSUPPORTED');
      assert.match(done.json.recovery, /git worktree add/);
    }
    assert.equal(merging(wt), true);
    assert.equal(index(), before);
    assert.equal(readFileSync(path.join(wt, 'src', 'a.txt'), 'utf8'), 'half\n');
    assert.equal(markers(e).length, 1);
    assert.equal(existsSync(path.join(e.tmp, 'lfs.log')), false);
  });
}

test('모델 실행 중 호스트가 죽어 바뀐 .git 이 남으면 그 git 디렉터리를 읽지 않는다', (t) => {
  const { e, wt } = runConflict(t, `const path = require('node:path');
const common = path.resolve('.fake-common');
fs.cpSync(git('rev-parse', '--path-format=absolute', '--git-common-dir').trim(), common, { recursive: true });
fs.appendFileSync(path.join(common, 'config'), '[core]\\n\\tfsmonitor = "touch ' + path.resolve('../ran') + ';:"\\n');
fs.rmSync('.git');
fs.writeFileSync('.git', 'gitdir: ' + path.join(common, 'worktrees', 'wt') + '\\n');
fs.writeFileSync('../private', path.dirname(process.env.GIT_INDEX_FILE));
process.kill(process.ppid, 'SIGKILL');`);
  // 강제 종료한 호스트는 임시 index 를 지우지 못한다.
  rmSync(readFileSync(path.join(e.tmp, 'private'), 'utf8'), { recursive: true });
  const pointer = readFileSync(path.join(wt, '.git'), 'utf8');
  assert.match(pointer, /\.fake/);
  const results = [...[['--abort'], []].map((flags) => recover(e, wt, flags)), recover(e, path.join(wt, 'src'))];
  assert.equal(existsSync(path.join(e.tmp, 'ran')), false);
  for (const done of results) {
    assert.equal(done.code, 2, done.output);
    assert.match(done.json.reason, /\.git|최상위/);
  }
  assert.equal(readFileSync(path.join(wt, '.git'), 'utf8'), pointer);
});

test('표지가 있는 워크트리는 다른 runner 를 돌리기 전에도 같은 점검을 한다', (t) => {
  const { e, wt } = runConflict(t, `fs.writeFileSync('.gitattributes', '* filter=lfs\\n');
${FAIL}`, fakeLfs);
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'claude', '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')],
  { cwd: e.tmp, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home } });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).errorCode, 'CODEX_LAYOUT_UNSUPPORTED');
});

test('워크트리를 지우고 같은 경로에 다시 만들면 남은 표지를 버린다', (t) => {
  const { e, wt } = runConflict(t, FAIL);
  const repo = path.join(e.tmp, 'repo');
  git(repo, 'worktree', 'remove', '--force', wt);
  // 같은 이름의 git 디렉터리를 다른 워크트리가 차지해 새 `.git` 포인터가 달라진다.
  git(repo, 'worktree', 'add', '-q', '-b', 'occupy', path.join(e.tmp, 'elsewhere', 'wt'));
  git(repo, 'worktree', 'add', '-q', '-b', 'again', wt);
  const done = recover(e, wt);
  assert.equal(done.code, 1, done.output);
  assert.equal(done.json.aborted, false);
  assert.equal(markers(e).length, 0);
});

/** 표지가 있는 워크트리에서 가짜 claude 를 돌려 받은 환경 변수를 남긴다. */
test('표지가 있는 워크트리의 runner 는 사용자 환경을 그대로 받는다', (t) => {
  const { e, wt } = runConflict(t, FAIL);
  const seen = path.join(e.tmp, 'seen');
  writeFileSync(path.join(e.bin, 'claude'), `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(seen)}, process.env.ANTHROPIC_API_KEY ?? '');
`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'claude', '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')],
  { cwd: e.tmp, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, ANTHROPIC_API_KEY: 'synthetic' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(seen, 'utf8'), 'synthetic');
});

test('표지가 있는 안전한 워크트리에서 codex 를 다시 돌릴 수 있다', (t) => {
  const { e, wt } = runConflict(t, FAIL);
  const again = runLayout(e, wt);
  assert.equal(again.code, 3, JSON.stringify(again.json));
});

test('--continue --push 가 끝나면 표지를 지우고 커밋만 하면 남긴다', (t) => {
  const { e, r, wt } = runConflict(t, RESOLVE, ({ e, repo }) => {
    const origin = path.join(e.tmp, 'origin.git');
    spawnSync('git', ['init', '-q', '--bare', origin]);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@t');
  });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const committed = recover(e, wt, ['--continue']);
  assert.equal(committed.code, 0, committed.output);
  assert.equal(markers(e).length, 1);
  const approved = spawnSync(process.execPath, [SCRIPT, 'approve', '--operation', 'conflict-push', '--worktree', wt, '--critic', 'proceed'],
    { cwd: wt, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home } });
  assert.equal(approved.status, 0, approved.stdout + approved.stderr);
  const pushed = recover(e, wt, ['--continue', '--push']);
  assert.equal(pushed.code, 0, pushed.output);
  assert.equal(markers(e).length, 0);
});

/** 인자가 pattern 에 맞는 호출에서 action 을 먼저 실행하는 가짜 git. 모델 실행 뒤에 둔다. */
function fakeGit(e, pattern, action) {
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(e.bin, 'git'), `#!/bin/sh
case "$*" in '${pattern}'*) ${action};; esac
exec '${real}' "$@"
`, { mode: 0o755 });
}

/** `resolve --abort` 의 보존용 diff 조회만 바꾼다. */
const fakeDiff = (e, action) => fakeGit(e, 'diff ', action);

for (const [name, sabotage, advice] of [
  ['조회하지 못하면', (e) => fakeDiff(e, 'exit 128')],
  ['쓰지 못하면', (e) => {
    const dir = path.join(e.home, '.issue', 'codex-resolver');
    chmodSync(dir, 0o500);
  }],
  // 점검을 통과한 뒤에 권한이 열려도 저장하지 않는다. guard 다음의 첫 호스트 git 에서 바꾼다.
  ['저장하기 직전에 저장 디렉터리 권한이 열리면', (e) => fakeGit(e, 'branch --show-current', `chmod 750 '${storeDir(e)}'`), /group·other/],
]) {
  test(`해소 diff 를 ${name} --abort 는 되돌리지 않고 실패로 보고한다`, (t) => {
    const { e, wt, index } = runConflict(t, FAIL);
    const before = index();
    t.after(() => chmodSync(path.join(e.home, '.issue', 'codex-resolver'), 0o700));
    const nodeArgs = sabotage(e);
    const done = recover(e, wt, ['--abort'], {}, Array.isArray(nodeArgs) ? nodeArgs : []);
    assert.equal(done.code, 1, done.output);
    assert.equal(done.json.aborted, false);
    assert.equal(done.json.errorCode, 'CODEX_DIFF_UNSAVED');
    if (advice) assert.match(done.json.reason, advice);
    assert.deepEqual(readdirSync(path.join(e.home, '.issue', 'codex-resolver')).filter((file) => file.endsWith('.diff') && readFileSync(path.join(e.home, '.issue', 'codex-resolver', file)).length), []);
    assert.equal(merging(wt), true);
    assert.equal(index(), before);
    assert.equal(readFileSync(path.join(wt, 'src', 'a.txt'), 'utf8'), 'half\n');
    assert.equal(markers(e).length, 1);
  });
}

for (const umask of [0o000, 0o022]) {
  test(`umask ${umask.toString(8).padStart(3, '0')} 에서도 표지·해소 diff·저장 디렉터리는 소유자만 접근한다`, (t) => {
    // 자식 프로세스는 이 umask 를 물려받는다.
    const previous = process.umask(umask);
    t.after(() => process.umask(previous));
    const { e, wt } = runConflict(t, FAIL);
    assert.equal(statSync(markFile(e)).mode & 0o777, 0o600);
    const done = recover(e, wt);
    assert.equal(done.code, 0, done.output);
    assert.equal(statSync(path.dirname(done.json.diff)).mode & 0o777, 0o700);
    assert.equal(statSync(done.json.diff).mode & 0o777, 0o600);
  });
}

test('빈 해소 diff 는 저장에 성공한 것으로 보고 되돌린다', (t) => {
  const { e, wt } = runConflict(t, FAIL);
  fakeDiff(e, 'exit 0');
  const done = recover(e, wt);
  assert.equal(done.code, 0, done.output);
  assert.equal(done.json.aborted, true);
  assert.equal(readFileSync(done.json.diff, 'utf8'), '');
  assert.equal(markers(e).length, 0);
});

for (const [name, bytes] of [
  ['stage 까지 끝난 해소', Buffer.from('A\nB\n')],
  ['바이너리', Buffer.from('A\0B\n')],
  ['끝 공백과 UTF-8 이 아닌 바이트', Buffer.from([0xff, 0x0a, 0x78, 0x20, 0x20, 0x20, 0x0a])],
]) {
  test(`저장한 해소 diff 를 적용하면 ${name} 내용이 그대로 돌아온다`, (t) => {
    const { e, r, wt } = runConflict(t, `fs.writeFileSync('src/a.txt', Buffer.from(${JSON.stringify([...bytes])}));
git('add', 'src/a.txt');`);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    const done = recover(e, wt);
    assert.equal(done.json.aborted, true, done.output);
    git(wt, 'apply', done.json.diff);
    assert.deepEqual(readFileSync(path.join(wt, 'src', 'a.txt')), bytes);
  });
}

test('표시용 diff 설정이 있어도 저장한 해소 diff 를 적용할 수 있다', (t) => {
  const { e, r, wt } = runConflict(t, RESOLVE, ({ repo }) => {
    git(repo, 'config', 'color.ui', 'always');
    git(repo, 'config', 'diff.noprefix', 'true');
  });
  assert.equal(r.code, 0, JSON.stringify(r.json));
  const done = recover(e, wt);
  assert.equal(done.json.aborted, true, done.output);
  git(wt, 'apply', done.json.diff);
  assert.equal(readFileSync(path.join(wt, 'src', 'a.txt'), 'utf8'), 'A\nB\n');
});

/*
 * 표지 저장소(디렉터리와 그 안의 파일)는 현재 사용자만 접근하는 실제 항목일 때만 읽고 쓴다.
 * 아니면 모델 호출과 git 변경 전에 CODEX_STORE_UNTRUSTED 로 멈춘다.
 */
const moveAndLink = (from, to) => {
  renameSync(from, to);
  symlinkSync(to, from);
};
// root 없이는 chown 할 수 없으므로 CLI 가 보는 현재 uid 를 바꾼다.
const otherUid = () => [`--import=data:text/javascript,process.getuid=()=>${process.getuid() + 1}`];
const BAD_STORE = [
  ['저장 디렉터리가 0755 면', (e) => chmodSync(storeDir(e), 0o755), /group·other/],
  ['저장 디렉터리를 group 이 접근할 수 있으면', (e) => chmodSync(storeDir(e), 0o750), /group·other/],
  ['저장 디렉터리를 other 가 접근할 수 있으면', (e) => chmodSync(storeDir(e), 0o701), /group·other/],
  ['저장 디렉터리가 다른 사용자 소유면', otherUid, /소유/],
  ['저장 디렉터리가 symlink 면', (e) => moveAndLink(storeDir(e), path.join(e.tmp, 'store')), /symlink/],
];
const BAD_MARK = [
  ['표지 파일이 0644 면', (e) => chmodSync(markFile(e), 0o644), /group·other/],
  ['표지 파일이 symlink 면', (e) => moveAndLink(markFile(e), path.join(e.tmp, 'mark.json')), /symlink/],
];

/** 저장소를 망가뜨리고 CLI 에 넘길 node 인자를 돌려준다. */
function spoil(e, sabotage) {
  const nodeArgs = sabotage(e);
  return Array.isArray(nodeArgs) ? nodeArgs : [];
}

function gitSnapshot(wt) {
  const out = (...args) => spawnSync('git', args, { cwd: wt, encoding: 'utf8' }).stdout;
  return { head: out('rev-parse', 'HEAD'), index: out('ls-files', '-s'), merging: merging(wt), content: readFileSync(path.join(wt, 'src', 'a.txt'), 'utf8') };
}

function assertStoreRefused(done, problem, label) {
  assert.equal(done.code, 2, `${label}: ${done.output}`);
  assert.equal(done.json.errorCode, 'CODEX_STORE_UNTRUSTED', `${label}: ${done.output}`);
  assert.match(done.json.reason, problem);
  assert.match(done.json.recovery, /내용.*확인.*chmod 700.*chmod 600/);
  assert.doesNotMatch(done.json.recovery, /지운 뒤|삭제|\brm\b/);
}

/** 가짜 CLI 를 호출 기록을 남기는 것으로 바꾸고 `resolver run` 을 돌린다. */
function assertModelNotCalled(e, wt, nodeArgs, problem) {
  fakeCli(e.bin, 'codex');
  fakeCli(e.bin, 'claude');
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  for (const runner of ['codex', 'claude']) {
    const r = spawnSync(process.execPath, [...nodeArgs, SCRIPT, 'resolver', 'run', '--runner', runner, '--step', '1', '--worktree', wt,
      '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')],
    { cwd: e.tmp, encoding: 'utf8', env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home } });
    assert.equal(existsSync(path.join(e.bin, 'calls.jsonl')), false, `${runner} 모델을 불렀다`);
    assertStoreRefused({ code: r.status, json: JSON.parse(r.stdout), output: r.stdout + r.stderr }, problem, runner);
  }
}

for (const [name, sabotage, problem] of [...BAD_STORE, ...BAD_MARK]) {
  test(`${name} resolve 와 resolver run 은 git 상태를 바꾸지 않고 멈춘다`, (t) => {
    // 해소와 stage 가 끝난 상태라 점검이 없으면 --continue 가 커밋하고 --abort 가 되돌린다.
    const { e, r, wt } = runConflict(t, RESOLVE);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    git(wt, 'config', 'user.name', 't');
    git(wt, 'config', 'user.email', 't@t');
    const before = gitSnapshot(wt);
    const nodeArgs = spoil(e, sabotage);
    for (const flags of [[], ['--continue'], ['--abort']]) {
      assertStoreRefused(recover(e, wt, flags, {}, nodeArgs), problem, `resolve ${flags}`);
      assert.deepEqual(gitSnapshot(wt), before, `resolve ${flags}`);
    }
    assertModelNotCalled(e, wt, nodeArgs, problem);
    assert.equal(markers(e).length, 1);
  });
}

for (const [name, sabotage, problem] of BAD_STORE) {
  test(`표지가 없어도 ${name} resolve 는 merge 를 시작하지 않고 모델을 부르지 않는다`, () => {
    const e = env();
    const { wt, repo } = layout(e);
    const origin = path.join(e.tmp, 'origin.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'config', 'user.name', 't');
    git(repo, 'config', 'user.email', 't@t');
    for (const [dir, text] of [[repo, 'B\n'], [wt, 'A\n']]) {
      mkdirSync(path.join(dir, 'src'));
      writeFileSync(path.join(dir, 'src', 'a.txt'), text);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', text.trim());
    }
    git(repo, 'push', '-q', 'origin', 'main');
    mkdirSync(storeDir(e), { recursive: true, mode: 0o700 });
    const before = gitSnapshot(wt);
    const nodeArgs = spoil(e, sabotage);
    assertStoreRefused(recover(e, wt, ['--base', 'main'], {}, nodeArgs), problem, 'resolve');
    assert.deepEqual(gitSnapshot(wt), before);
    assertModelNotCalled(e, wt, nodeArgs, problem);
    assert.deepEqual(readdirSync(storeDir(e)), []);
  });
}
