import '../../../tests/isolate-git-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * 이슈 #183. resolver 실행 계열은 설정을 우선하고 둘 다 설치됐으면 codex 를 선택하며,
 * 사다리 모델을 실행 시점 최신 버전으로 해석하는지 가짜 codex/claude 로 확인한다.
 */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'issue-merge.mjs');
const scratch = mkdtempSync(path.join(tmpdir(), 'issue-merge-resolver-test-'));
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
if (args[0] === 'sandbox') { require('node:fs').writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0); }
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

/** resolver run 이 HEAD 를 읽을 수 있는 커밋 하나짜리 저장소. */
function gitRepo(e) {
  const repo = path.join(e.tmp, 'wt');
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: repo });
  return repo;
}

/** codex resolver 가 지원하는 연결 워크트리. 주 저장소는 `<tmp>/main` 이다. */
function linkedRepo(e) {
  const main = path.join(e.tmp, 'main');
  const wt = path.join(e.tmp, 'wt');
  spawnSync('git', ['init', '-q', '-b', 'main', main]);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: main });
  spawnSync('git', ['worktree', 'add', '-q', '-b', 'feat/1-x', wt], { cwd: main });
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
  const repo = gitRepo(e);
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
  const wt = linkedRepo(e);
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

test('codex profile 은 인증 파일 실제 대상을 막고 .git 파일을 잠그며 -s·--add-dir 를 쓰지 않는다', () => {
  const e = env();
  const wt = linkedRepo(e);
  mkdirSync(path.join(e.home, '.codex'));
  mkdirSync(path.join(e.tmp, 'secret'));
  writeFileSync(path.join(e.tmp, 'secret', 'auth.json'), '{}');
  symlinkSync(path.join(e.tmp, 'secret', 'auth.json'), path.join(e.home, '.codex', 'auth.json'));
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const { json } = resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'), '--dry-run');
  const table = json.command.find((a) => a.startsWith('permissions.samsara_resolver.filesystem='));
  assert.equal(table, `permissions.samsara_resolver.filesystem={${JSON.stringify(realpathSync(path.join(e.tmp, 'secret', 'auth.json')))}="deny",${JSON.stringify(path.join(realpathSync(wt), '.git'))}="read"}`);
  assert.ok(json.command.includes('--ignore-user-config'));
  assert.ok(json.command.includes('default_permissions="samsara_resolver"'));
  assert.ok(!json.command.includes('-s') && !json.command.includes('--add-dir'), JSON.stringify(json.command));
  assert.equal(json.blocked, undefined);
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

/** sandbox 호출에 주어진 동작을 하고, exec 가 불리면 표지를 남기는 가짜 codex. */
function codexProbe(e, probe) {
  const marker = path.join(e.tmp, 'model-called');
  writeFileSync(path.join(e.bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug') { console.log(${JSON.stringify(JSON.stringify(CATALOG))}); process.exit(0); }
if (args[0] === 'sandbox') { fs.writeFileSync(${JSON.stringify(path.join(e.tmp, 'sandbox-args'))}, JSON.stringify(args)); fs.writeFileSync(${JSON.stringify(path.join(e.tmp, 'sandbox-home'))}, process.env.CODEX_HOME + '\\n' + fs.readdirSync(process.env.CODEX_HOME).length); ${probe} }
fs.writeFileSync(${JSON.stringify(marker)}, 'yes');
console.log('{"verdict":"resolved"}');
`);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  return marker;
}

function runCodex(e, wt) {
  return resolverWithGit(e, 'run', '--runner', 'codex', '--step', '1', '--worktree', wt, '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o'));
}

for (const [name, probe, errorCode, error] of [
  ['샌드박스를 띄우지 못하면', "console.error('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted'); process.exit(1);", 'SANDBOX_UNAVAILABLE', /bwrap.*Operation not permitted/],
  ['샌드박스에서 보호 경로가 열리면', "process.stderr.write('read /x/auth.json'); process.exit(42);", 'CODEX_AUTH_PROTECTION_UNVERIFIED', /보호해야 할 경로가 열려.*read/],
  ['점검이 확인 표지 없이 끝나면', 'process.exit(0);', 'SANDBOX_UNAVAILABLE', /사전 점검 실패/],
]) {
  test(`Codex ${name} 모델을 실행하지 않는다`, () => {
    const e = env();
    const marker = codexProbe(e, probe);
    const r = runCodex(e, linkedRepo(e));
    assert.equal(r.code, 2, JSON.stringify(r.json));
    assert.equal(r.json.errorCode, errorCode);
    assert.match(r.json.error, error);
    assert.equal(existsSync(marker), false);
  });
}

test('Codex 사전 점검은 모델과 같은 profile 로 인증·git 보호 경로를 넘긴다', () => {
  const e = env();
  const wt = linkedRepo(e);
  mkdirSync(path.join(e.home, '.codex'));
  writeFileSync(path.join(e.home, '.codex', 'auth.json'), '{}');
  const marker = codexProbe(e, "fs.writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0);");
  const r = runCodex(e, wt);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(existsSync(marker), true);
  const args = JSON.parse(readFileSync(path.join(e.tmp, 'sandbox-args'), 'utf8'));
  const profile = (list) => list.filter((a, i) => list[i - 1] === '-c' && a.includes('permissions'));
  assert.deepEqual(profile(args), profile(r.json.command));
  assert.deepEqual(args.slice(args.indexOf('-P'), args.indexOf('-P') + 4), ['-P', 'samsara_resolver', '-C', wt]);
  const [read, write, create] = JSON.parse(args.at(-1));
  const auth = realpathSync(path.join(e.home, '.codex', 'auth.json'));
  const common = realpathSync(path.join(e.tmp, 'main', '.git'));
  assert.deepEqual(read, [auth]);
  for (const file of [auth, path.join(realpathSync(wt), '.git'), path.join(common, 'config')]) assert.ok(write.includes(file), `${file} ∉ ${write}`);
  for (const dir of [realpathSync(path.join(e.home, '.codex')), path.join(common, 'worktrees', 'wt'), common, path.join(common, 'hooks'), e.bin]) assert.ok(create.includes(dir), `${dir} ∉ ${create}`);
  // 사용자 config 를 읽지 않도록 빈 CODEX_HOME 으로 점검하고 지운다.
  const [probeHome, count] = readFileSync(path.join(e.tmp, 'sandbox-home'), 'utf8').split('\n');
  assert.notEqual(probeHome, path.join(e.home, '.codex'));
  assert.equal(count, '0');
  assert.equal(existsSync(probeHome), false);
});

for (const [name, setup, errorCode, error] of [
  ['main 체크아웃', (e) => gitRepo(e), 'CODEX_AUTH_PROTECTION_UNSUPPORTED', /main 체크아웃/],
  ['core.hooksPath', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /core\.hookspath/i],
  ['실행 가능한 hook', (e) => { const wt = linkedRepo(e); writeFileSync(path.join(e.tmp, 'main', '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n'); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /hooks\/pre-commit/],
  ['clean filter', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'filter.x.clean', './clean.sh'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /filter\.x\.clean/],
  ['fsmonitor', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'core.fsmonitor', './fsmon'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /core\.fsmonitor/],
  ['textconv', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'diff.x.textconv', './t'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /diff\.x\.textconv/],
  ['merge driver', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'merge.x.driver', './m %A'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /merge\.x\.driver/],
  ['서브모듈', (e) => {
    const wt = linkedRepo(e);
    spawnSync('git', ['update-index', '--add', '--cacheinfo', `160000,${spawnSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).stdout.trim()},sub`], { cwd: wt });
    return wt;
  }, 'CODEX_GIT_CALLBACK_REFUSED', /서브모듈/],
  ['상대 경로 서명 명령', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'gpg.ssh.defaultKeyCommand', 'sh tools/key.sh'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /gpg\.ssh\.defaultkeycommand/i],
  ['인자로 스크립트를 넘기는 서명 명령', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'gpg.ssh.defaultKeyCommand', '/bin/sh tools/key.sh'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /gpg\.ssh\.defaultkeycommand/i],
  ['셸 조각 credential helper', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'credential.helper', '!./helper.sh'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /credential\.helper/],
  ['인자 있는 core.sshCommand', (e) => { const wt = linkedRepo(e); spawnSync('git', ['config', 'core.sshCommand', 'ssh -F ./ssh_config'], { cwd: wt }); return wt; }, 'CODEX_GIT_CALLBACK_REFUSED', /core\.sshcommand/i],
  ['인증 파일 하드 링크', (e) => {
    const wt = linkedRepo(e);
    mkdirSync(path.join(e.home, '.codex'));
    writeFileSync(path.join(e.home, '.codex', 'auth.json'), '{}');
    linkSync(path.join(e.home, '.codex', 'auth.json'), path.join(e.tmp, 'alias.json'));
    return wt;
  }, 'CODEX_AUTH_PROTECTION_UNVERIFIED', /하드 링크/],
]) {
  test(`Codex resolver 는 ${name} 구성에서 샌드박스 점검과 모델 호출 전에 멈춘다`, () => {
    const e = env();
    const wt = setup(e);
    const marker = codexProbe(e, "fs.writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0);");
    const r = runCodex(e, wt);
    assert.equal(r.code, 2, JSON.stringify(r.json));
    assert.equal(r.json.errorCode, errorCode);
    assert.match(r.json.error, error);
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(path.join(e.tmp, 'sandbox-args')), false);
  });
}

test('git-lfs 표준 filter 와 gh credential helper 는 막지 않고 프로그램은 점검 대상에 넣는다', () => {
  const e = env();
  const wt = linkedRepo(e);
  for (const [k, v] of [['credential.https://github.com.helper', `!${path.join(e.tmp, 'tools', 'gh')} auth git-credential`], ['credential.helper', 'store'],['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge -- %f'], ['filter.lfs.process', 'git-lfs filter-process']]) {
    spawnSync('git', ['config', k, v], { cwd: wt });
  }
  const marker = codexProbe(e, "fs.writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0);");
  assert.equal(runCodex(e, wt).code, 0);
  assert.equal(existsSync(marker), true);
  // 아직 없는 gh 와 전역 설정은 가장 가까운 상위 디렉터리에 새 파일을 만들 수 없어야 한다.
  const create = JSON.parse(JSON.parse(readFileSync(path.join(e.tmp, 'sandbox-args'), 'utf8')).at(-1))[2];
  for (const dir of [e.tmp, e.home]) assert.ok(create.includes(dir), `${dir} ∉ ${create}`);
});

test('Windows 에서는 Codex resolver 를 돌리지 않는다', async () => {
  const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    assert.equal(codexGuard(scratch).failure.errorCode, 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

test('PATH 에 상대 항목이 있으면 Codex resolver 를 돌리지 않는다', async () => {
  const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
  assert.equal(codexGuard(scratch, { PATH: `/usr/bin${path.delimiter}.` }).failure.errorCode, 'CODEX_GIT_CALLBACK_REFUSED');
});

test('모델이 hook 구성을 바꾸면 성공으로 보고하지 않는다', () => {
  const e = env();
  const wt = linkedRepo(e);
  codexDoing(e, `git config --file ${JSON.stringify(path.join(e.tmp, 'main', '.git', 'config'))} core.hooksPath .h`);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = runCodex(e, wt);
  assert.equal(r.code, 4, JSON.stringify(r.json));
  assert.equal(r.json.ok, false);
  assert.equal(r.json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  assert.match(r.json.error, /보호 조건이 깨졌다.*main\/\.git\/config.*사람에게 넘긴다/);
});

test('모델이 워크트리의 .git 파일을 바꾸면 성공으로 보고하지 않는다', () => {
  const e = env();
  const wt = linkedRepo(e);
  codexDoing(e, `printf 'gitdir: ${path.join(e.tmp, 'main', '.git', 'worktrees', 'wt')}\\n\\n' > .git`);
  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = runCodex(e, wt);
  assert.equal(r.code, 4, JSON.stringify(r.json));
  assert.equal(r.json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  assert.match(r.json.error, /보호 경로가 바뀌었다: .*wt\/\.git\./);
});

/** 호출을 기록하고 진짜 git 을 부르는 git. 가짜 모델은 끝날 때 MODEL_DONE 을 남긴다. */
function loggedGit(e, script, prelude = '') {
  const log = path.join(e.tmp, 'git.log');
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(e.bin, 'git'), `#!/bin/sh\necho "git $*" >> '${log}'\n${prelude}exec '${real}' "$@"\n`);
  chmodSync(path.join(e.bin, 'git'), 0o755);
  codexDoing(e, `${script} && echo MODEL_DONE >> '${log}'`);
  return () => readFileSync(log, 'utf8').split('MODEL_DONE\n')[1].split('\n').filter(Boolean);
}

for (const [name, tamper] of [
  ['.git 파일', (e) => `printf 'gitdir: ${path.join(e.tmp, 'main', '.git', 'worktrees', 'wt')}\\n\\n' > .git`],
  ['공통 git 설정', (e) => `printf '[core]\\n\\tfsmonitor = ./fsm\\n' >> '${path.join(e.tmp, 'main', '.git', 'config')}'`],
  ['hook', (e) => `printf '#!/bin/sh\\n' > '${path.join(e.tmp, 'main', '.git', 'hooks', 'pre-commit')}'`],
  ['PATH 의 git', (e) => `mkdir -p '${path.join(e.home, 'bin')}' && printf '#!/bin/sh\\n' > '${path.join(e.home, 'bin', 'git')}'`],
  ['아직 없는 전역 설정', (e) => `printf '[core]\\n\\tfsmonitor = ./fsm\\n' > '${path.join(e.home, '.gitconfig')}'`],
]) {
  test(`모델이 보호 경로(${name})를 바꾸면 호스트 git 을 한 번도 부르지 않고 exit 4 로 멈춘다`, () => {
    const e = env();
    const wt = linkedRepo(e);
    const afterModel = loggedGit(e, tamper(e));
    writeFileSync(path.join(e.tmp, 'p.md'), 'x');
    const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
      '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')], {
      cwd: e.tmp, encoding: 'utf8',
      env: { PATH: [e.bin, path.join(e.home, 'bin'), process.env.PATH].join(path.delimiter), HOME: e.home, GIT_CEILING_DIRECTORIES: scratch },
    });
    const json = JSON.parse(r.stdout);
    assert.equal(r.status, 4, r.stdout);
    assert.equal(json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
    assert.deepEqual(afterModel(), []);
  });
}

// git config --list 는 항목이 있는 파일만 출처로 돌려주므로, 항목이 없는 공통 설정도 보호·지문에 들어가야 한다.
for (const [name, prepare] of [
  ['없음', (file) => rmSync(file)],
  ['빈 파일', (file) => writeFileSync(file, '')],
  ['주석 전용', (file) => writeFileSync(file, '# 비어 있다\n; 주석\n')],
]) {
  test(`공통 git 설정이 ${name}이어도 사전 점검과 지문에 들어가고, 모델이 쓰면 호스트 git 없이 exit 4 로 멈춘다`, async () => {
    const e = env();
    const wt = linkedRepo(e);
    const config = path.join(e.tmp, 'main', '.git', 'config');
    prepare(config);
    const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
    // 내부 git var 가 보는 process.env(GIT_CONFIG_NOSYSTEM=1)와 같은 환경을 넘긴다.
    const guard = codexGuard(wt, { ...process.env, CODEX_HOME: path.join(e.tmp, 'codex') });
    assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
    const real = path.join(realpathSync(path.join(e.tmp, 'main', '.git')), 'config');
    assert.ok(guard.trust.includes(real), `${real} ∉ ${guard.trust}`);
    // 있으면 쓰기로 열리지 않아야 하고, 없으면 공통 git 디렉터리에 새로 만들 수 없어야 한다.
    if (existsSync(config)) assert.ok(guard.probe[1].includes(real), `${real} ∉ ${guard.probe[1]}`);
    else assert.ok(guard.probe[2].includes(path.dirname(real)), `${path.dirname(real)} ∉ ${guard.probe[2]}`);

    const afterModel = loggedGit(e, `printf '[core]\\n\\tfsmonitor = ./fsm\\n' >> '${config}'`);
    writeFileSync(path.join(e.tmp, 'p.md'), 'x');
    const r = runCodex(e, wt);
    assert.equal(r.code, 4, JSON.stringify(r.json));
    assert.equal(r.json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
    assert.match(r.json.error, /보호 경로가 바뀌었다: .*main\/\.git\/config/);
    assert.deepEqual(afterModel(), []);
  });
}

// 공통 config 외에 git 이 읽는 고정 경로도 항목이 없으면 출처 조회에 나오지 않는다.
for (const [name, setup] of [
  ['config.worktree', (e) => ({ file: path.join(realpathSync(path.join(e.tmp, 'main', '.git')), 'worktrees', 'wt', 'config.worktree'), vars: {} })],
  ['GIT_CONFIG_GLOBAL', (e) => ({ file: path.join(e.tmp, 'global.gitconfig'), vars: { GIT_CONFIG_GLOBAL: path.join(e.tmp, 'global.gitconfig') } })],
  ['GIT_CONFIG_SYSTEM', (e) => ({ file: path.join(e.tmp, 'system.gitconfig'), vars: { GIT_CONFIG_SYSTEM: path.join(e.tmp, 'system.gitconfig') } })],
]) {
  test(`항목이 없는 ${name} 도 사전 점검과 지문에 들어가고, 모델이 쓰면 호스트 git 없이 exit 4 로 멈춘다`, async () => {
    const e = env();
    const wt = linkedRepo(e);
    const { file, vars } = setup(e);
    writeFileSync(file, '# 비어 있다\n');
    const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
    // 내부 git var·config 도 같은 환경을 보도록 process.env 를 잠시 바꾼다.
    const saved = { ...process.env };
    Object.assign(process.env, vars);
    delete process.env.GIT_CONFIG_NOSYSTEM;
    if (!vars.GIT_CONFIG_GLOBAL) delete process.env.GIT_CONFIG_GLOBAL;
    let guard;
    try {
      guard = codexGuard(wt, { ...process.env, CODEX_HOME: path.join(e.tmp, 'codex') });
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
    assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
    assert.ok(guard.trust.includes(file), `${file} ∉ ${guard.trust}`);
    assert.ok(guard.probe[1].includes(file), `${file} ∉ ${guard.probe[1]}`);
    if (name === 'config.worktree') assert.ok(guard.probe[1].includes(path.join(path.dirname(file), 'commondir')), `commondir ∉ ${guard.probe[1]}`);

    const afterModel = loggedGit(e, `printf '[core]\\n\\tfsmonitor = ./fsm\\n' >> '${file}'`);
    writeFileSync(path.join(e.tmp, 'p.md'), 'x');
    const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
      '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')], {
      cwd: e.tmp, encoding: 'utf8',
      env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, GIT_CEILING_DIRECTORIES: scratch, ...vars },
    });
    const json = JSON.parse(r.stdout);
    assert.equal(r.status, 4, r.stdout);
    assert.equal(json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
    assert.ok(json.error.includes(file), json.error);
    assert.deepEqual(afterModel(), []);
  });
}

test('GIT_CONFIG_NOSYSTEM 이면 시스템 설정을, /dev/null 전역 설정은 점검 대상에 넣지 않는다', async () => {
  const e = env();
  const wt = linkedRepo(e);
  const system = path.join(e.tmp, 'system.gitconfig');
  writeFileSync(system, '');
  const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
  const guard = codexGuard(wt, { ...process.env, GIT_CONFIG_SYSTEM: system, CODEX_HOME: path.join(e.tmp, 'codex') });
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  for (const file of [system, '/dev/null']) assert.ok(!guard.probe[1].includes(file) && !guard.trust.includes(file), file);
});

/** git var <name> 에 주어진 셸 동작을 하는 git 테스트 더블의 앞부분. 나머지 호출은 진짜 git 으로 넘긴다. */
const gitVarDouble = (name, action) => `if [ "$1" = var ] && [ "$2" = ${name} ]; then ${action}; fi\n`;

/** process.env 를 잠시 바꿔 codexGuard 를 부른다. 내부 git 호출도 같은 환경을 본다. */
async function guardWith(e, wt, vars, drop = []) {
  const { codexGuard } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
  const saved = { ...process.env };
  Object.assign(process.env, vars);
  for (const key of drop) delete process.env[key];
  try {
    return codexGuard(wt, { ...process.env, CODEX_HOME: path.join(e.tmp, 'codex') });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

// 시스템·전역 설정 경로를 git var 로 확인하지 못하면 /etc/gitconfig 같은 추정으로 진행하지 않는다.
for (const [name, extra] of [
  ['GIT_CONFIG_SYSTEM', {}],
  ['GIT_CONFIG_SYSTEM', { GIT_CONFIG_NOSYSTEM: '0' }],
  ['GIT_CONFIG_GLOBAL', {}],
  ['GIT_CONFIG_GLOBAL', { GIT_CONFIG_NOSYSTEM: '1' }],
]) {
  test(`git var ${name} 조회가 실패하면(${JSON.stringify(extra)}) 사전 점검과 모델을 부르지 않고 exit 2 로 멈춘다`, () => {
    const e = env();
    const wt = linkedRepo(e);
    const marker = codexProbe(e, 'process.exit(0);');
    const log = path.join(e.tmp, 'git.log');
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(path.join(e.bin, 'git'), `#!/bin/sh\necho "git $*" >> '${log}'\n${gitVarDouble(name, "echo 'usage: git var' >&2; exit 129")}exec '${real}' "$@"\n`);
    chmodSync(path.join(e.bin, 'git'), 0o755);
    const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
      '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')], {
      cwd: e.tmp, encoding: 'utf8',
      env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, GIT_CEILING_DIRECTORIES: scratch, ...extra },
    });
    const json = JSON.parse(r.stdout);
    assert.equal(r.status, 2, r.stdout);
    assert.equal(json.errorCode, 'CODEX_AUTH_PROTECTION_UNSUPPORTED');
    assert.match(json.error, new RegExp(`git var ${name}.*2\\.42 이상`));
    assert.ok(readFileSync(log, 'utf8').includes(`git var ${name}`));
    assert.equal(existsSync(path.join(e.tmp, 'sandbox-args')), false, '사전 점검 샌드박스가 불렸다');
    assert.equal(existsSync(marker), false, '모델이 불렸다');
  });
}

test('git var GIT_CONFIG_SYSTEM 이 준 경로는 /etc/gitconfig 가 아니어도 없음 상태로 보호·지문에 들어가고, 모델이 만들면 exit 4 로 멈춘다', async () => {
  const e = env();
  const wt = linkedRepo(e);
  const system = path.join(e.tmp, 'prefix', 'etc', 'gitconfig');
  mkdirSync(path.dirname(system), { recursive: true });
  const prelude = gitVarDouble('GIT_CONFIG_SYSTEM', `echo '${system}'; exit 0`);
  const afterModel = loggedGit(e, `printf '[core]\\n\\tfsmonitor = ./fsm\\n' > '${system}'`, prelude);
  const guard = await guardWith(e, wt, { PATH: `${e.bin}${path.delimiter}${process.env.PATH}` }, ['GIT_CONFIG_NOSYSTEM']);
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  assert.deepEqual(guard.trustState, [['git var GIT_CONFIG_SYSTEM', system]]);
  assert.ok(guard.trust.includes(system), `${system} ∉ ${guard.trust}`);
  assert.ok(!guard.trust.includes('/etc/gitconfig'), '추정 경로가 들어갔다');
  assert.ok(guard.probe[2].includes(path.dirname(system)), `${path.dirname(system)} ∉ ${guard.probe[2]}`);
  const { trustFingerprint } = await import(pathToFileURL(path.join(path.dirname(SCRIPT), 'issue-merge-resolver.mjs')));
  assert.equal(JSON.parse(trustFingerprint([system])[0][1])[2], null);

  writeFileSync(path.join(e.tmp, 'p.md'), 'x');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', wt,
    '--prompt-file', path.join(e.tmp, 'p.md'), '--out', path.join(e.tmp, 'o')], {
    cwd: e.tmp, encoding: 'utf8',
    env: { PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, HOME: e.home, GIT_CEILING_DIRECTORIES: scratch },
  });
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, 4, r.stdout);
  assert.equal(json.errorCode, 'CODEX_AUTH_PROTECTION_UNVERIFIED');
  assert.ok(json.error.includes(system), json.error);
  assert.deepEqual(afterModel(), []);
});

test('GIT_CONFIG_NOSYSTEM 으로 시스템 설정을 끄면 점검 대상에서 빼고 그 상태를 지문에 남긴 채 기존처럼 성공한다', async () => {
  const e = env();
  const wt = linkedRepo(e);
  const guard = await guardWith(e, wt, { GIT_CONFIG_NOSYSTEM: 'true' });
  assert.equal(guard.failure, undefined, JSON.stringify(guard.failure));
  assert.deepEqual(guard.trustState, [['git var GIT_CONFIG_SYSTEM', '읽지 않음(GIT_CONFIG_NOSYSTEM)']]);
  const system = spawnSync('git', ['var', 'GIT_CONFIG_SYSTEM'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '' } }).stdout.trim();
  assert.ok(system && !guard.trust.includes(system) && !guard.probe.flat().includes(system), system);

  const e2 = env();
  const { repo } = conflicted(e2);
  const afterModel = loggedGit(e2, 'printf "feat\\nmain\\n" > a.txt');
  writeFileSync(path.join(e2.tmp, 'p.md'), 'x');
  const r = spawnSync(process.execPath, [SCRIPT, 'resolver', 'run', '--runner', 'codex', '--step', '1', '--worktree', repo,
    '--prompt-file', path.join(e2.tmp, 'p.md'), '--out', path.join(e2.tmp, 'o')], {
    cwd: e2.tmp, encoding: 'utf8', env: { PATH: `${e2.bin}${path.delimiter}${process.env.PATH}`, HOME: e2.home, GIT_CONFIG_NOSYSTEM: '1' },
  });
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(json.ok, true);
  assert.ok(afterModel().some((line) => line.includes('rev-parse --verify HEAD')), afterModel().join('\n'));
});

for (const value of ['~nobody/extra.gitconfig', '%(prefix)/etc/extra.gitconfig']) {
  test(`위치를 짐작해야 하는 include 경로(${value})는 모델을 부르기 전에 멈춘다`, async () => {
    const e = env();
    const wt = linkedRepo(e);
    spawnSync('git', ['config', '--file', path.join(e.tmp, 'main', '.git', 'config'), 'include.path', value]);
    const guard = await guardWith(e, wt, {});
    assert.equal(guard.failure?.errorCode, 'CODEX_AUTH_PROTECTION_UNSUPPORTED', JSON.stringify(guard));
    assert.ok(guard.failure.error.includes(value), guard.failure.error);
  });
}

test('보호 경로가 그대로면 모델 뒤 상태 확인을 거쳐 기존처럼 성공한다', () => {
  const e = env();
  const { repo } = conflicted(e);
  const afterModel = loggedGit(e, 'printf "feat\\nmain\\n" > a.txt');
  const r = runIn(e, repo);
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);
  assert.equal(r.json.errorCode, undefined);
  assert.ok(afterModel().some((line) => line.includes('rev-parse --verify HEAD')), afterModel().join('\n'));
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

/** main 과 feat 가 같은 줄을 고쳐 merge 가 충돌로 멈춘 연결 워크트리. */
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
if (args[0] === 'sandbox') { require('node:fs').writeSync(1, 'SAMSARA_PROTECTED'); process.exit(0); }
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
