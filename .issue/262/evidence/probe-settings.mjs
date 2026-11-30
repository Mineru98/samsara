// Usage: node probe-settings.mjs <plugin-root>
// Runs each #262 acceptance check against tools/shared in a throwaway HOME and repo.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-262-'));
const home = path.join(dir, 'home');
const repo = path.join(dir, 'repo');
fs.mkdirSync(home);
process.env.HOME = home;
process.env.USERPROFILE = home;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
fs.writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
spawnSync('git', ['add', '-A'], { cwd: repo, env });
spawnSync('git', ['commit', '-qm', 'init'], { cwd: repo, env });

const userFile = path.join(home, '.issue', 'settings.json');
const repoFile = path.join(repo, '.issue', 'settings.json');
const legacyFile = path.join(home, '.issue-plugin', 'settings.json');
const put = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const settings = await import(pathToFileURL(path.join(root, 'tools/shared/issue-settings.mjs')).href);
const common = await import(pathToFileURL(path.join(root, 'tools/shared/issue-common.mjs')).href);
const userLock = [[{ scope: 'global-user-settings' }], { home }];

const rows = [];
function check(name, fn) {
  let result;
  try { result = fn(); } catch (error) { result = { ok: false, note: `${error.code ?? error.name}: ${error.message.split('\n')[0]}` }; }
  rows.push({ name, ...result });
}
function capture(fn) {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  try { return { value: fn(), stderr: lines.join('\n') }; } finally { console.error = original; }
}

check('1 잘못된 값 git.provider="foo" 가 오류로 거부되고 기존 값이 남는다', () => {
  put(userFile, { git: { provider: 'native' } });
  try {
    settings.updateSettingsFile(userFile, { git: { provider: 'foo' } }, ...userLock);
  } catch (error) {
    const kept = read(userFile).git.provider;
    return { ok: kept === 'native', note: `${error.code}: 저장값 ${kept}` };
  }
  return { ok: false, note: `거부 없이 저장됨: ${read(userFile).git.provider}` };
});

check('2 미지 필드가 저장 뒤에도 남고 경고가 나온다', () => {
  put(userFile, { custom: { keep: 1 } });
  const { stderr } = capture(() => settings.updateSettingsFile(userFile, { merge: { autoProceeed: true } }, ...userLock));
  const after = read(userFile);
  const kept = after.custom?.keep === 1 && after.merge?.autoProceeed === true;
  const warned = /autoProceeed/.test(stderr);
  return { ok: kept && warned, note: `보존=${kept} 경고=${warned ? stderr.trim() : '없음'}` };
});

check('3 0.3.15 형식 사용자·저장소 설정과 legacy 경로가 이관 없이 읽힌다', () => {
  fs.rmSync(path.join(home, '.issue'), { recursive: true, force: true });
  const v0315 = {
    version: 1, platform: { os: 'linux', family: 'debian', arch: 'x64' }, runtime: 'node', terminals: ['bash'],
    downloaders: ['curl'], packageManagers: ['apt'], gh: { installed: true, authenticated: true, attachExtension: true },
    worktree: { layout: 'sibling', decidedAt: 't' }, git: { defaultBaseBranch: 'main', decidedAt: 't' },
    merge: { autoProceed: false, resolverRunner: 'codex', decidedAt: 't' },
    issue: { createMode: 'direct', subagentModel: { claude: 'haiku' } },
    provider: { type: 'jira', jira: { baseUrl: 'https://x', projectKey: 'P', email: 'a@b', tokenEnv: 'JIRA_API_TOKEN' } },
    docs: { type: 'confluence', confluence: { baseUrl: 'https://x', spaceKey: 'S', parentPageId: '1', email: 'a@b' } },
    cli: { git: { status: 'ok' } }, updatedAt: 't',
  };
  put(legacyFile, v0315);
  const legacy = common.readIssueSettings({ persist: false });
  put(userFile, v0315);
  put(repoFile, { git: { baseBranch: 'main', detectedAt: 't' }, merge: { noCi: true } });
  const user = common.readIssueSettings({ persist: false });
  const project = common.readProjectSettings(repo);
  const ok = legacy.worktree?.layout === 'sibling' && user.merge?.autoProceed === false && project.merge?.noCi === true;
  const report = settings.checkSettings?.(user);
  const clean = report ? report.errors.length === 0 && report.unknown.length === 0 : 'checkSettings 없음';
  return { ok: ok && clean === true, note: `읽기=${ok} 스키마 오류·미지 필드 없음=${clean}` };
});

check('4 명시적 override > 저장소 > 사용자 > 기본값', () => {
  if (typeof common.resolveSetting !== 'function') return { ok: false, note: 'resolveSetting 없음 (우선순위 규칙이 코드에 없다)' };
  fs.rmSync(repoFile, { force: true });
  put(userFile, {});
  const d = common.resolveSetting('git.provider', { root: repo });
  put(userFile, { git: { provider: 'auto' } });
  const u = common.resolveSetting('git.provider', { root: repo });
  put(repoFile, { git: { provider: 'worktrunk' } });
  const r = common.resolveSetting('git.provider', { root: repo });
  const o = common.resolveSetting('git.provider', { root: repo, override: 'native' });
  const seq = [d, u, r, o].map((x) => `${x.source}:${x.value}`).join(' → ');
  return { ok: seq === 'default:native → user:auto → repo:worktrunk → override:native', note: seq };
});

check('4b 승인 정책 키(merge.autoProceed)는 override 로 끌 수 없다', () => {
  if (typeof common.resolveSetting !== 'function') return { ok: false, note: 'resolveSetting 없음' };
  put(userFile, { merge: { autoProceed: false } });
  fs.rmSync(repoFile, { force: true });
  try {
    const v = common.resolveSetting('merge.autoProceed', { root: repo, override: true });
    return { ok: false, note: `override 가 통과: ${v.value}` };
  } catch (error) {
    return { ok: error.code === 'SETTINGS_POLICY_OVERRIDE', note: error.code };
  }
});

check('5 설정 파일에 credential 이 기록되지 않는다', () => {
  put(userFile, { provider: { type: 'jira', jira: { tokenEnv: 'JIRA_API_TOKEN' } } });
  try {
    settings.updateSettingsFile(userFile, { provider: { jira: { token: 'secret-value' } } }, ...userLock);
  } catch (error) {
    const leaked = fs.readFileSync(userFile, 'utf8').includes('secret-value');
    return { ok: !leaked, note: `${error.code}: 파일에 남음=${leaked}` };
  }
  return { ok: false, note: `기록됨: ${JSON.stringify(read(userFile).provider.jira)}` };
});

fs.rmSync(dir, { recursive: true, force: true });
const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
console.log(`# #262 설정 검사 (commit ${head}, node ${process.version})\n`);
for (const row of rows) console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${row.name}\n      ${row.note}`);
console.log(`\n${rows.filter((r) => r.ok).length}/${rows.length} PASS`);
