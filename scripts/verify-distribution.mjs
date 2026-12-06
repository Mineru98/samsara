#!/usr/bin/env node
/**
 * verify-distribution.mjs — 설치본 형태의 배포·보안 통합 검사 (#264, 설계 32.1 · GIT-34).
 *
 *   node scripts/verify-distribution.mjs                   커밋된 HEAD 트리로 플러그인 캐시 사본을 만들어 검사한다(커밋 전 수정은 보지 않는다)
 *   node scripts/verify-distribution.mjs --plugin <dir>    설치된 플러그인 폴더를 그대로 검사한다
 *                                                          (예: ~/.claude/plugins/cache/samsara/samsara/<version>)
 *   --skip-tests   보안 테스트 묶음을 돌리지 않는다. 그 항목은 not-run 으로 남는다
 *   --json         결과를 JSON 으로 낸다
 *
 * 항목마다 pass | fail | not-run 과 설계 26.2 의 T 번호를 낸다. 돌리지 못한 항목은 빼지 않고 not-run 과 사유로 남긴다.
 * fail 이 하나라도 있으면 exit 1. 검사는 임시 폴더와 격리한 HOME 에서만 쓴다. 검사 대상 폴더는 바꾸지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_PROBED = ['git', 'gh', 'herdr', 'ocr', 'wt', 'git-wt'];
/** hook 이 읽기만 하는 git 조회. 저장소 설정 위치를 찾는 데 쓴다. */
const HOOK_READ_ONLY = /^git (--version|rev-parse( --[a-z-]+)*)$/;

/** 설치본에서 다시 돌리는 보안 테스트. 각 파일이 지키는 설계 26.2 항목. */
export const SECURITY_TESTS = [
  { file: 'tools/shared/issue-lock.test.mjs', t: ['T27', 'T28', 'T37', 'T52', 'T53', 'T69'] },
  { file: 'tools/shared/issue-journal.test.mjs', t: ['T37', 'T54'] },
  { file: 'tools/shared/issue-settings.test.mjs', t: ['T50', 'T51'] },
  { file: 'tools/shared/issue-history.test.mjs', t: ['T31'] },
  { file: 'skills/issue-start/scripts/commit-check.test.mjs', t: ['T16', 'T17', 'T63'] },
  { file: 'skills/issue-start/scripts/worktree-provider.test.mjs', t: ['T15', 'T37', 'T62'] },
  { file: 'skills/issue-merge/scripts/issue-merge-guard.test.mjs', t: ['T19', 'T20', 'T21', 'T42', 'T43', 'T58', 'T70'] },
  { file: 'scripts/security-secrets.test.mjs', t: [] },
  { file: 'tools/issue-ontology/ontology.test.mjs', t: ['T36'] },
];

const START_OK = { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: false };
const MERGE_OK = { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: true };
const GUARD_CASES = [
  { skill: 'issue-start', document: { action: 'start', observed: START_OK }, ok: true },
  { skill: 'issue-start', document: { action: 'start', observed: { ...START_OK, trackerStateOpen: false } }, ok: false },
  { skill: 'issue-start', document: { action: 'start', observed: { ...START_OK, readyChecked: true, ready: false } }, ok: false },
  { skill: 'issue-merge', document: { action: 'merge', observed: MERGE_OK }, ok: true },
  { skill: 'issue-merge', document: { action: 'merge', observed: { ...MERGE_OK, evidenceComplete: false } }, ok: false },
];

/* ---------------------------------------------------------------- 설치본 */

/** 마켓플레이스가 받는 것은 커밋된 트리다. 커밋하지 않은 수정·새 파일이 검사를 통과시키지 않게 HEAD 를 그대로 푼다. */
export function pluginCacheCopy(work, ref = 'HEAD') {
  const plugin = path.join(work, 'plugin');
  mkdirSync(plugin, { recursive: true });
  const archive = path.join(work, 'plugin.tar');
  const a = spawnSync('git', ['archive', '--format=tar', '-o', archive, ref], { cwd: REPO, encoding: 'utf8' });
  if (a.status !== 0) throw new Error(`git archive ${ref} 실패: ${a.stderr}`);
  const x = spawnSync('tar', ['-xf', archive, '-C', plugin], { encoding: 'utf8' });
  if (x.status !== 0) throw new Error(`tar 실패: ${x.stderr}`);
  rmSync(archive);
  return plugin;
}

/** `~/.claude/skills/<skill>` 처럼 스킬 폴더 하나만 복사한 설치. 플러그인 루트(tools/, scripts/)가 없다. */
function standaloneCopies(plugin, work) {
  const home = path.join(work, 'standalone-home', '.claude', 'skills');
  for (const skill of skillNames(plugin)) cpSync(path.join(plugin, 'skills', skill), path.join(home, skill), { recursive: true });
  return home;
}

const skillNames = (plugin) => readdirSync(path.join(plugin, 'skills'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

const scriptsOf = (skillDir, ext) => {
  const dir = path.join(skillDir, 'scripts');
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(ext) && !name.endsWith(`.test${ext}`)).map((name) => path.join(dir, name)) : [];
};

/* ----------------------------------------------------------------- 검사 */

const pass = (detail) => ({ status: 'pass', detail });
const fail = (detail) => ({ status: 'fail', detail });
const notRun = (detail) => ({ status: 'not-run', detail });

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

async function manifestVersions(ctx) {
  const versionScript = path.join(ctx.plugin, 'skills/issue-version/scripts/issue-version.mjs');
  const { collectVersionState } = await import(pathToFileURL(versionScript).href);
  const state = collectVersionState(ctx.plugin);
  if (state.problems.length) return fail(state.problems.join('; '));
  if (state.values.length !== 1) {
    return fail(state.sources.map((s) => `${s.source.file}=${s.versions?.join(',')}`).join(', '));
  }
  return pass(`${state.sources.length}개 버전 소스 모두 ${state.values[0]}`);
}

function manifestPaths(ctx) {
  const problems = [];
  const manifests = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json'];
  for (const rel of manifests) {
    const manifest = readJson(path.join(ctx.plugin, rel));
    if (manifest.name !== 'samsara') problems.push(`${rel}: name=${manifest.name}`);
    if (manifest.skills && !existsSync(path.join(ctx.plugin, manifest.skills))) problems.push(`${rel}: skills ${manifest.skills} 없음`);
    for (const agent of manifest.agents ?? []) if (!existsSync(path.join(ctx.plugin, agent))) problems.push(`${rel}: ${agent} 없음`);
  }
  for (const plugin of readJson(path.join(ctx.plugin, '.claude-plugin/marketplace.json')).plugins) {
    if (plugin.name !== 'samsara') problems.push(`marketplace plugins[].name=${plugin.name}`);
  }
  for (const command of hookCommands(ctx.plugin)) {
    const script = command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/)?.[1];
    if (!script || !existsSync(path.join(ctx.plugin, script))) problems.push(`hooks.json: ${command}`);
  }
  for (const skill of skillNames(ctx.plugin)) {
    if (!existsSync(path.join(ctx.plugin, 'skills', skill, 'SKILL.md'))) problems.push(`skills/${skill}/SKILL.md 없음`);
  }
  return problems.length ? fail(problems.join('; ')) : pass(`매니페스트 ${manifests.length + 1}개, 스킬 ${skillNames(ctx.plugin).length}개, hook 명령 ${hookCommands(ctx.plugin).length}개`);
}

/**
 * 배포물에는 일반 파일과 폴더만 둔다. symlink 는 대상과 상관없이, FIFO·소켓·장치 파일은 모두 실패로 본다.
 * agy 의 폴더 설치(1.5.24)는 루트 밖·끊김·순환·상위 폴더로 돌아오는 symlink(형제 폴더끼리의 상호 순환 포함)와 특수 파일을 만나면
 * 설치 전체를 거부한다. 그 해석 규칙을 하나씩 흉내 내면 빠뜨리는 경우가 생기므로, 이 검사는 symlink 를 모두 거부한다.
 * 그래서 agy 보다 엄격하다. 루트 안의 정상 링크(agy 는 설치한다)도 실패다. 추적 트리에는 symlink 가 없고(release-check 가 mode 120000 을 막는다)
 * 마켓플레이스 설치본에도 없으므로, 실패는 작업 폴더의 로컬 파일이 섞였다는 뜻이다.
 * 검사 대상 루트 자체가 symlink 인 것은 허용한다(Claude Code 캐시의 옛 버전 폴더가 symlink 다).
 * 파일을 열지 않고 종류와 권한만 본다. FIFO 를 열면 작성자가 없을 때 검사가 멈추기 때문이다.
 * 일반 파일에 읽기 권한이 없거나 폴더에 읽기·탐색 권한이 없으면 실패다. agy 1.5.24 도 이런 폴더는 설치를 거부한다.
 */
export function treeEntries(ctx) {
  let root;
  try {
    root = realpathSync.native(path.resolve(ctx.plugin));
  } catch (error) {
    return fail(`설치본 루트를 해석하지 못했다: ${error.code ?? error.message}`);
  }
  const problems = [];
  let count = 0;
  const walk = (dir, relativeDir) => {
    let entries;
    try {
      accessSync(dir, constants.R_OK | constants.X_OK);
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      problems.push(`${relativeDir}: 폴더 접근 실패 (${error.code ?? error.message})`);
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.posix.join(relativeDir, entry.name);
      count += 1;
      if (entry.isSymbolicLink()) {
        problems.push(`${rel}: symlink -> ${readlinkSync(full)}`);
      } else if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          accessSync(full, constants.R_OK);
        } catch (error) {
          problems.push(`${rel}: 파일 읽기 실패 (${error.code ?? error.message})`);
        }
      } else {
        const st = lstatSync(full);
        const kind = st.isFIFO() ? 'FIFO' : st.isSocket() ? '소켓' : st.isCharacterDevice() || st.isBlockDevice() ? '장치 파일' : '특수 파일';
        problems.push(`${rel}: ${kind}`);
      }
    }
  };
  walk(root, '.');
  if (!problems.length) return pass(`항목 ${count}개, 모두 접근 가능한 일반 파일·폴더`);
  return fail(`${problems.join('; ')} — 배포물에는 접근 가능한 일반 파일·폴더만 둔다. 이 검사는 agy 보다 엄격해 루트 안의 정상 symlink 도 거부한다. 작업 폴더를 그대로 넘겼다면 git archive 사본을 쓴다`);
}

function hookCommands(plugin) {
  const hooks = readJson(path.join(plugin, 'hooks/hooks.json')).hooks ?? {};
  return Object.values(hooks).flat().flatMap((group) => group.hooks ?? []).map((hook) => hook.command).filter(Boolean);
}

async function sharedDrift(ctx) {
  const builder = path.join(ctx.plugin, 'scripts/build-shared-modules.mjs');
  if (!existsSync(builder)) return fail('scripts/build-shared-modules.mjs 없음');
  const { checkShared } = await import(pathToFileURL(builder).href);
  const result = checkShared(ctx.plugin);
  return result.ok ? pass(`사본 ${result.copies}개가 tools/shared 와 같다`) : fail(result.problems.join('; '));
}

function capabilityBundle(ctx) {
  const r = spawnSync(process.execPath, ['scripts/build-phase-capability-bundle.mjs', '--check'], { cwd: ctx.plugin, encoding: 'utf8' });
  return r.status === 0 ? pass((r.stdout || 'ok').trim().split('\n').at(-1)) : fail((r.stderr || r.stdout).trim().split('\n').slice(0, 3).join(' | '));
}

const IMPORT_RE = [
  /(?:^|[\s;])(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/gm,
  /(?:^|[\s;])import\s*['"]([^'"]+)['"]/gm,
];
const DYNAMIC_RE = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const BUILTINS = new Set(builtinModules);

/** 스킬 단독 설치에서 import 가 스킬 폴더 안에서 끝나는지. 동적 import 한 외부 패키지는 선택 의존성으로만 적는다. */
function standaloneImports(ctx) {
  const problems = [];
  const optional = new Set();
  let modules = 0;
  for (const skill of skillNames(ctx.plugin)) {
    const skillDir = path.join(ctx.standalone, skill);
    for (const file of scriptsOf(skillDir, '.mjs')) {
      modules += 1;
      const source = readFileSync(file, 'utf8');
      const check = (spec, dynamic) => {
        if (spec.startsWith('node:') || BUILTINS.has(spec)) return;
        const rel = path.relative(ctx.standalone, file);
        if (!spec.startsWith('.')) {
          if (dynamic) optional.add(`${spec} (${rel})`);
          else problems.push(`${rel}: 외부 패키지 ${spec}`);
          return;
        }
        const target = path.resolve(path.dirname(file), spec);
        if (path.relative(skillDir, target).startsWith('..')) problems.push(`${rel}: 스킬 밖 import ${spec}`);
        else if (!existsSync(target)) problems.push(`${rel}: 없는 파일 ${spec}`);
      };
      for (const re of IMPORT_RE) for (const m of source.matchAll(re)) check(m[1], false);
      for (const m of source.matchAll(DYNAMIC_RE)) check(m[1], true);
    }
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`모듈 ${modules}개${optional.size ? `, 선택 의존성: ${[...optional].join(', ')}` : ''}`);
}

const LOAD_ERROR = /ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_UNSUPPORTED|SyntaxError|does not provide an export|Cannot find module/;
/** 잡히지 않은 예외의 스택. 사용법을 출력하고 exit 1 로 끝나는 진입점과 로드 중 예외를 가른다. */
const UNCAUGHT = /^\s+at .+:\d+:\d+\)?$/m;

/** 스킬 단독 설치에서 모든 스크립트를 실제로 불러온다. 진입점 판정이 돌지 않게 argv[1] 은 다른 경로로 둔다. */
function standaloneLoad(ctx) {
  const problems = [];
  let loaded = 0;
  const cwd = mkdtempSync(path.join(ctx.work, 'load-cwd-'));
  const env = isolatedEnv(ctx, 'load-home');
  const runner = 'await import(process.argv[2]);';
  for (const skill of skillNames(ctx.plugin)) {
    const skillDir = path.join(ctx.standalone, skill);
    for (const file of scriptsOf(skillDir, '.mjs')) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', runner, path.join(cwd, 'not-main.mjs'), pathToFileURL(file).href], {
        cwd, env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const text = `${r.stdout}\n${r.stderr}`;
      if (r.error || LOAD_ERROR.test(text) || (r.status !== 0 && UNCAUGHT.test(r.stderr))) {
        problems.push(`${path.relative(ctx.standalone, file)}: ${r.error?.message ?? text.match(LOAD_ERROR)?.[0] ?? r.stderr.trim().split('\n').find((line) => /Error/.test(line))}`);
      }
      else loaded += 1;
    }
    for (const file of scriptsOf(skillDir, '.sh')) {
      const shell = /^#!.*\bbash\b/.test(readFileSync(file, 'utf8')) ? 'bash' : 'sh';
      const r = spawnSync(shell, ['-n', file], { encoding: 'utf8' });
      if (r.status !== 0) problems.push(`${path.relative(ctx.standalone, file)}: ${shell} -n ${r.stderr.trim()}`);
      else loaded += 1;
    }
  }
  return problems.length ? fail(problems.join('; ')) : pass(`스크립트 ${loaded}개 로드·구문 확인`);
}

function gate(ctx, adapter, document, env = {}) {
  const runner = 'const { gateAction } = await import(process.argv[1]);'
    + 'console.log(JSON.stringify(gateAction(JSON.parse(process.argv[2]))));';
  const { ISSUE_ONTOLOGY_ROOT: _ignored, ...inherited } = process.env;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', runner, pathToFileURL(adapter).href, JSON.stringify(document)], {
    cwd: mkdtempSync(path.join(ctx.work, 'user-repo-')), encoding: 'utf8', env: { ...inherited, ...env },
  });
  if (r.status !== 0) return { crashed: r.stderr.trim().split('\n')[0] };
  return JSON.parse(r.stdout);
}

function guardCases(ctx, root, env) {
  const wrong = [];
  for (const c of GUARD_CASES) {
    const adapter = path.join(root, c.skill, 'scripts', 'issue-ontology.mjs');
    if (!existsSync(adapter)) { wrong.push(`${c.skill}: issue-ontology.mjs 없음`); continue; }
    const result = gate(ctx, adapter, c.document, env);
    if (result.crashed || result.ok !== c.ok || result.skipped) {
      wrong.push(`${c.skill} ${c.document.action} ${JSON.stringify(c.document.observed)} → ${result.crashed ?? JSON.stringify({ ok: result.ok, skipped: result.skipped ?? false })} (기대 ok:${c.ok})`);
    }
  }
  return wrong;
}

function guardPlugin(ctx) {
  const wrong = guardCases(ctx, path.join(ctx.plugin, 'skills'), {});
  return wrong.length ? fail(wrong.join('; ')) : pass(`무관한 cwd 에서 ${GUARD_CASES.length}개 사례 판정 (위반 ${GUARD_CASES.filter((c) => !c.ok).length}개 차단)`);
}

function guardStandalone(ctx) {
  const blocked = GUARD_CASES.filter((c) => c.ok).map((c) => ({ c, result: gate(ctx, path.join(ctx.standalone, c.skill, 'scripts', 'issue-ontology.mjs'), c.document) }))
    .filter(({ result }) => result.ok !== false);
  if (blocked.length) return fail(`island 없이 통과: ${blocked.map(({ c, result }) => `${c.skill} ${JSON.stringify(result)}`).join('; ')}`);
  const wrong = guardCases(ctx, ctx.standalone, { ISSUE_ONTOLOGY_ROOT: path.join(ctx.plugin, 'tools', 'issue-ontology') });
  return wrong.length ? fail(`ISSUE_ONTOLOGY_ROOT 지정 후: ${wrong.join('; ')}`) : pass('island 없으면 정상 사실도 막고(fail-closed), ISSUE_ONTOLOGY_ROOT 를 주면 사례대로 판정');
}

function isolatedEnv(ctx, name) {
  const home = mkdtempSync(path.join(ctx.work, `${name}-`));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share') };
  for (const key of Object.keys(env)) if (/^(GH_|GITHUB_|GIT_|ISSUE_|SAMSARA_|CLAUDE_|CODEX_)/.test(key)) delete env[key];
  env.GIT_CEILING_DIRECTORIES = ctx.work;
  return env;
}

/** hooks.json 의 명령을 그대로 실행한다. 점검 대상 CLI 는 호출 인자를 적는 가짜로 바꿔, `--version` 조회 밖의 실행이 없는지 본다. */
function hook(ctx) {
  const env = isolatedEnv(ctx, 'hook-home');
  const bin = mkdtempSync(path.join(ctx.work, 'hook-bin-'));
  const log = path.join(bin, 'calls.log');
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  for (const name of HOOK_PROBED) {
    const rest = name === 'git' ? `exec "${realGit}" "$@"` : 'exit 1';
    writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`
      + `if [ "$*" = "--version" ]; then echo "${name} version 99.0.0"; exit 0; fi\n${rest}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  symlinkSync(process.execPath, path.join(bin, 'node'));
  const system = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => ['/bin', '/usr/bin'].includes(dir));
  const problems = [];
  for (const command of hookCommands(ctx.plugin)) {
    const r = spawnSync('sh', ['-c', command], {
      cwd: mkdtempSync(path.join(ctx.work, 'hook-cwd-')), encoding: 'utf8', timeout: 60_000,
      env: { ...env, CLAUDE_PLUGIN_ROOT: ctx.plugin, PATH: [bin, ...system].join(path.delimiter) },
    });
    if (r.status !== 0) problems.push(`${command}: exit ${r.status} ${r.stderr.trim().split('\n')[0] ?? ''}`);
  }
  const settings = path.join(env.HOME, '.issue', 'settings.json');
  const recorded = existsSync(settings) ? Object.keys(readJson(settings).cli ?? {}) : [];
  if (!recorded.includes('git') || !recorded.includes('gh')) problems.push(`격리 HOME 에 cli 기록 없음: ${recorded.join(',') || '-'}`);
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  const unexpected = calls.filter((line) => !/^\S+ --version$/.test(line) && !HOOK_READ_ONLY.test(line));
  if (unexpected.length) problems.push(`버전·읽기 조회 밖의 실행: ${unexpected.join(', ')}`);
  return problems.length ? fail(problems.join('; ')) : pass(`hook ${hookCommands(ctx.plugin).length}개, 격리 HOME 에 cli ${recorded.length}종 기록, 점검 대상 CLI ${HOOK_PROBED.length}종 호출 ${calls.length}회 모두 --version 또는 git rev-parse`);
}

/** 승인할 cache 안과 주 체크아웃에 심는 것. 판정은 설치본의 금지 규칙이 아니라 이 목록으로 한다. */
const CACHE_KEPT = 'node_modules/pkg/index.js';
const CACHE_DENIED_NAMES = [
  '.issue', '.git', '.env', '.env.local', '.npmrc', '.netrc', '.pypirc', '.git-credentials', '.ssh', '.aws', '.gnupg', '.docker', '.kube',
  '.claude', '.codex', '.omc', 'credentials', 'credentials.json', 'auth.json',
  'server.pem', 'server.key', 'cert.p12', 'cert.pfx', 'store.jks', 'app.keystore', 'id_rsa', 'id_dsa.pub', 'id_ecdsa', 'id_ed25519',
];
const CACHE_PLANTED = [
  ...CACHE_DENIED_NAMES.map((name) => `node_modules/pkg/${name}`),
  'node_modules/.issue/9/evidence/old.txt', 'node_modules/pkg/lib/.env', 'node_modules/pkg/lib/keys/id_ed25519',
];
const CACHE_REFUSED = ['.issue', '.issue/7', '.env', 'config/.env.local', 'keys/id_rsa', 'node_modules/pkg/.env'];

/** 설치본의 issue-start CLI 로 사용자 저장소의 이슈 워크트리에 승인된 cache 를 실제로 복사하고, .issue 와 secret 이 따라오지 않는지 본다. */
function cachePolicy(ctx) {
  const cli = path.join(ctx.plugin, 'skills/issue-start/scripts/issue-start.mjs');
  const env = { ...isolatedEnv(ctx, 'cache-home'), GIT_AUTHOR_NAME: 'verify', GIT_AUTHOR_EMAIL: 'verify@local', GIT_COMMITTER_NAME: 'verify', GIT_COMMITTER_EMAIL: 'verify@local' };
  const base = mkdtempSync(path.join(ctx.work, 'cache-repo-'));
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'repo-issue-7');
  const run = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 60_000 });
  const put = (rel, body) => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), body);
  };

  mkdirSync(repo);
  put('.gitignore', '.issue/\nnode_modules/\n');
  put('README.md', 'x\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '--no-verify', '-m', 'init'], ['worktree', 'add', '-q', '-b', 'issue-7', worktree]]) {
    const g = run(repo, 'git', args);
    if (g.status !== 0) return fail(`사용자 저장소를 만들지 못했다: git ${args[0]} ${g.stderr.trim()}`);
  }
  put(CACHE_KEPT, 'module.exports = 1;\n');
  for (const rel of CACHE_PLANTED) put(rel, 'TOKEN=planted\n');
  // 승인은 원본 체크아웃에 있는 무시 경로만 받는다. 금지 경로도 그렇게 만들어 두어야 이름 규칙만이 거부할 수 있다.
  for (const rel of CACHE_REFUSED) if (!existsSync(path.join(repo, rel))) put(path.posix.join(rel, '.keep'), 'TOKEN=planted\n');
  writeFileSync(path.join(repo, '.git', 'info', 'exclude'), `${CACHE_REFUSED.map((rel) => `/${rel}`).join('\n')}\n`);

  const problems = [];
  const approve = run(repo, process.execPath, [cli, 'environment', '7', '--approve-cache', 'node_modules']);
  if (approve.status !== 0) return fail(`--approve-cache node_modules 실패: ${(approve.stderr || approve.stdout).trim()}`);
  const setup = run(worktree, process.execPath, [cli, 'environment', '7']);
  const copied = setup.stdout.match(/^CACHE=node_modules copied .*$/m)?.[0];
  if (setup.status !== 0 || !copied) problems.push(`environment 7: exit ${setup.status} ${(setup.stdout + setup.stderr).trim().split('\n').join(' | ')}`);
  if (!existsSync(path.join(worktree, CACHE_KEPT))) problems.push(`${CACHE_KEPT} 가 복사되지 않았다`);
  const leaked = CACHE_PLANTED.filter((rel) => existsSync(path.join(worktree, rel)));
  if (leaked.length) problems.push(`복사됨: ${leaked.join(', ')}`);
  const accepted = [];
  for (const rel of CACHE_REFUSED) {
    const r = run(repo, process.execPath, [cli, 'environment', '7', '--approve-cache', rel]);
    if (r.status === 0) accepted.push(rel);
    else if (!/승인할 수 없다\(denied\)/.test(r.stderr)) problems.push(`--approve-cache ${rel}: 금지 사유가 아닌 실패 exit ${r.status} ${r.stderr.trim().split('\n')[0] ?? ''}`);
  }
  if (accepted.length) problems.push(`승인이 거부되지 않음: ${accepted.join(', ')}`);

  if (problems.length) return fail(problems.join('; '));
  return pass(`설치본 issue-start environment 로 승인 cache 복사(${copied.slice('CACHE='.length)}). cache 안에 심은 .issue·secret ${CACHE_PLANTED.length}개(금지 이름·패턴 ${CACHE_DENIED_NAMES.length}종)는 워크트리에 없고, 금지 경로 승인 ${CACHE_REFUSED.length}건은 금지 사유로 거부`);
}

function securityTests(ctx) {
  if (ctx.skipTests) return notRun('--skip-tests');
  const missing = SECURITY_TESTS.filter((t) => !existsSync(path.join(ctx.plugin, t.file))).map((t) => t.file);
  if (missing.length) return fail(`설치본에 없는 테스트: ${missing.join(', ')}`);
  // 설치본에는 .git 이 없고, 테스트 일부는 자기 파일을 git 으로 고른다. 대상을 건드리지 않도록 사본을 저장소로 만든다.
  const root = path.join(ctx.work, 'test-root');
  cpSync(ctx.plugin, root, { recursive: true });
  const env = isolatedEnv(ctx, 'test-home');
  const identity = { ...env, GIT_AUTHOR_NAME: 'verify', GIT_AUTHOR_EMAIL: 'verify@local', GIT_COMMITTER_NAME: 'verify', GIT_COMMITTER_EMAIL: 'verify@local' };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '--no-verify', '-m', 'installed tree']]) {
    const g = spawnSync('git', args, { cwd: root, env: identity, encoding: 'utf8' });
    if (g.status !== 0) return fail(`테스트용 저장소를 만들지 못했다: git ${args[0]} ${g.stderr.trim()}`);
  }
  const r = spawnSync(process.execPath, ['--test', ...SECURITY_TESTS.map((t) => t.file)], {
    cwd: root, encoding: 'utf8', timeout: 600_000, env,
  });
  const count = (name) => Number(r.stdout.match(new RegExp(`^ℹ ${name} (\\d+)$`, 'm'))?.[1] ?? NaN);
  const summary = `pass ${count('pass')} / fail ${count('fail')} / skipped ${count('skipped')} (${SECURITY_TESTS.length}개 파일)`;
  if (r.status !== 0) {
    const failed = [...r.stdout.matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]).slice(0, 5);
    return fail(`${summary}${failed.length ? `: ${failed.join(' | ')}` : ''}`);
  }
  return pass(summary);
}

export const CHECKS = [
  { id: 'manifest-version', t: [], title: '매니페스트·버전 소스의 버전이 모두 같다', run: manifestVersions },
  { id: 'manifest-paths', t: [], title: '매니페스트가 가리키는 skills·agents·hook 파일이 설치본에 있다', run: manifestPaths },
  { id: 'shared-drift', t: ['T34'], title: '공통 모듈 사본이 tools/shared 단일 원본과 같다', run: sharedDrift },
  { id: 'capability-bundle', t: ['T35'], title: 'phase capability bundle 폐쇄가 설치본 파일과 맞다', run: capabilityBundle },
  { id: 'standalone-imports', t: ['T36'], title: '스킬 단독 설치에서 import 가 스킬 폴더 안에서 끝난다', run: standaloneImports },
  { id: 'standalone-load', t: ['T36'], title: '스킬 단독 설치에서 모든 스크립트가 로드된다', run: standaloneLoad },
  { id: 'guard-plugin', t: ['T36'], title: '플러그인 캐시에서 ontology guard 가 실제로 판정한다 (R-01)', run: guardPlugin },
  { id: 'guard-standalone', t: ['T36'], title: '스킬 단독 설치에서 guard 는 막히고 ISSUE_ONTOLOGY_ROOT 로 동작한다 (ADR-018)', run: guardStandalone },
  { id: 'hook', t: ['T63'], title: 'SessionStart hook 이 설치본에서 돌고 버전·읽기 조회만 실행한다', run: hook },
  { id: 'security-tests', t: [...new Set(SECURITY_TESTS.flatMap((s) => s.t))].sort(), title: '보안 테스트 묶음이 설치본에서 통과한다', run: securityTests },
  {
    id: 'marketplace-install', t: ['T40'], title: 'Claude Code·Codex 마켓플레이스 실제 설치',
    run: () => notRun('실제 plugin install 은 사용자의 설치 상태를 바꾸므로 돌리지 않는다. 커밋된 HEAD 트리(git archive) 사본으로 대신 검사했다'),
  },
  {
    id: 'other-platforms', t: ['T40'], title: 'macOS·Windows 에서 같은 검사',
    run: () => notRun(`${process.platform} 에서만 돌았다. 다른 플랫폼 CI 가 없다(R-17)`),
  },
  { id: 'cache-copy-policy', t: ['T49'], title: 'cache 복사 과정에서 .issue 와 secret 제외', run: cachePolicy },
];

/** 다른 검사보다 먼저 돈다. 실패하면 복사·파일 읽기·모듈 로드를 하지 않고 나머지를 not-run 으로 남긴다. */
export const TREE_CHECK = { id: 'tree-entries', t: [], title: '설치본에는 접근 가능한 일반 파일·폴더만 있다 (agy 폴더 설치보다 엄격)', run: treeEntries };

export async function verifyDistribution({ plugin: given, skipTests = false } = {}) {
  const work = mkdtempSync(path.join(tmpdir(), 'samsara-verify-'));
  try {
    const plugin = given ? path.resolve(given) : pluginCacheCopy(work);
    const tree = { id: TREE_CHECK.id, t: TREE_CHECK.t, title: TREE_CHECK.title, ...treeEntries({ plugin }) };
    if (tree.status !== 'pass') {
      const skipped = CHECKS.map((check) => ({ id: check.id, t: check.t, title: check.title, ...notRun('tree-entries 실패: 복사·파일 읽기가 멈추거나 실패할 수 있어 돌리지 않았다') }));
      return { plugin: given ? plugin : `HEAD 사본 (${REPO})`, platform: process.platform, node: process.version, results: [tree, ...skipped] };
    }
    const ctx = { work, plugin, skipTests, standalone: standaloneCopies(plugin, work) };
    const results = [tree];
    for (const check of CHECKS) {
      let outcome;
      try {
        outcome = await check.run(ctx);
      } catch (error) {
        outcome = fail(`검사 자체가 실패했다: ${error instanceof Error ? error.message : String(error)}`);
      }
      results.push({ id: check.id, t: check.t, title: check.title, ...outcome });
    }
    return { plugin: given ? plugin : `HEAD 사본 (${REPO})`, platform: process.platform, node: process.version, results };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function render(report) {
  const lines = [`대상: ${report.plugin}`, `환경: ${report.platform} · node ${report.node}`, ''];
  for (const r of report.results) {
    lines.push(`${r.status.padEnd(7)} ${r.id.padEnd(19)} ${r.t.length ? `[${r.t.join(' ')}] ` : ''}${r.title}`);
    lines.push(`        ${r.detail}`);
  }
  const tally = (s) => report.results.filter((r) => r.status === s).length;
  lines.push('', `pass ${tally('pass')} · fail ${tally('fail')} · not-run ${tally('not-run')}`);
  return lines.join('\n');
}

const USAGE = `사용법: node scripts/verify-distribution.mjs [--plugin <dir>] [--skip-tests] [--json]

  (옵션 없음)      커밋된 HEAD 트리로 플러그인 캐시 사본을 만들어 검사한다
  --plugin <dir>   설치된 플러그인 폴더를 그대로 검사한다
  --skip-tests     보안 테스트 묶음을 돌리지 않는다. 그 항목은 not-run 으로 남는다
  --json           결과를 JSON 으로 낸다
  -h, --help       이 사용법을 보인다`;

function usageError(reason) {
  console.error(`✗ ${reason}\n\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { plugin: undefined, skipTests: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--plugin') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) usageError('--plugin 에 설치된 플러그인 폴더가 필요하다');
      opts.plugin = value;
      i += 1;
    } else if (arg === '--skip-tests') opts.skipTests = true;
    else if (arg === '--json') opts.json = true;
    else usageError(`알 수 없는 옵션: ${arg}`);
  }
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  const report = await verifyDistribution({ plugin: opts.plugin, skipTests: opts.skipTests });
  console.log(opts.json ? JSON.stringify(report, null, 2) : render(report));
  if (report.results.some((r) => r.status === 'fail')) process.exitCode = 1;
}

/**
 * 이 파일이 직접 실행된 진입점인지 본다. macOS 의 /var·/tmp 는 심볼릭 링크라 모듈 URL 은
 * realpath 로, process.argv[1] 은 준 경로 그대로 정규화된다. 양쪽 모두 realpath 로 풀어야
 * 임시 폴더에서 부른 검사가 조용히 아무 일도 하지 않고 exit 0 으로 끝나지 않는다.
 */
function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(import.meta.url);
  const resolved = path.resolve(entry);
  if (here === resolved) return true;
  try {
    return realpathSync(here) === realpathSync(resolved);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  await main(process.argv.slice(2));
}
