// 사용: node catalog.mjs <저장소 경로>
// tools/shared 의 SettingsError·JournalError·LockError 생성 지점을 전부 세고, 지점마다 CLI 한 줄 오류(reportSettingsError 출력)를 만들어 조치 유무를 판정한다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(process.argv[2] ?? '.');
const shared = (name) => path.join(repo, 'tools/shared', name);
const { SettingsError, reportSettingsError } = await import(pathToFileURL(shared('issue-settings.mjs')));
const { JournalError } = await import(pathToFileURL(shared('issue-journal.mjs')));
const { LockError } = await import(pathToFileURL(shared('issue-lock.mjs')));

export const ACTION = /(실행한다|지운다|업데이트한다|바꾼다|고친다|보고한다)\.?$/;

const F = '/h/.issue/settings.json';
const J = '/r/.git/samsara/journal/20261202-ab.json';
const L = '/h/.issue/locks/global-user-settings.lock';
const owner = { pid: 4242, host: 'host-a' };
const key = { scope: 'global-user-settings', path: L };

// [파일, 지점 설명, 오류를 만드는 함수]. 지점 설명은 생성 코드의 고유 조각이다.
const SITES = [
  ['issue-settings.mjs', "'SETTINGS_SCHEMA_NEWER'", () => new SettingsError('SETTINGS_SCHEMA_NEWER', F, 'schemaVersion 99 은 이 플러그인(1)보다 새 형식이라 쓰지 않는다. 플러그인을 업데이트한다.')],
  ['issue-settings.mjs', '폴더에 들어갈 권한(x)', () => new SettingsError('SETTINGS_UNREADABLE', '/h/.issue', `폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${F}`, '폴더 권한을 되돌린 뒤(chmod u+rwx /h/.issue) 다시 실행한다')],
  ['issue-settings.mjs', 'chmod u+rw ${file}', () => new SettingsError('SETTINGS_UNREADABLE', F, '읽지 못했다: 읽기 권한이 없다.', `파일 권한을 되돌린 뒤(chmod u+rw ${F}) 다시 실행한다`)],
  ['issue-settings.mjs', "'그 디렉터리를 옮기거나 지운 뒤 다시 실행한다');", () => new SettingsError('SETTINGS_UNREADABLE', F, '읽지 못했다: 파일이 아니라 디렉터리다.', '그 디렉터리를 옮기거나 지운 뒤 다시 실행한다')],
  ['issue-settings.mjs', '디렉터리가 아닌 파일이라 설정 파일을', () => new SettingsError('SETTINGS_UNREADABLE', '/h/.issue', `디렉터리가 아닌 파일이라 설정 파일을 읽지 못했다: ${F}`, '그 파일을 옮기거나 지운 뒤 다시 실행한다')],
  ['issue-settings.mjs', "\n  return new SettingsError('SETTINGS_UNREADABLE', file,", () => repoModule.settingsReadError(F, Object.assign(new Error('EIO'), { code: 'EIO' }))],
  ['issue-settings.mjs', 'added[0].code', () => generic('SETTINGS_SECRET', F, 'terminals.0: GitHub 토큰으로 보이는 값은 설정 파일에 쓰지 않는다. 파일은 바꾸지 않았다.', 'assertWritable')],
  ['issue-settings.mjs', "'SETTINGS_POLICY_OVERRIDE'", () => new SettingsError('SETTINGS_POLICY_OVERRIDE', 'override', 'merge.requireApproval 는 보안·승인 정책 키라 실행 중 override 로 false 가 될 수 없다. 설정 파일에서 바꾼다.')],
  ['issue-settings.mjs', "'SETTINGS_INVALID', 'override'", () => generic('SETTINGS_INVALID', 'override', 'worktree.layout: sibling·children 중 하나여야 한다', 'override')],
  ['issue-settings.mjs', '`${key}: ${parent}`', () => generic('SETTINGS_INVALID', F, 'worktree.layout: 상위 키 worktree 는 객체여야 한다', 'parent')],
  ['issue-settings.mjs', "'SETTINGS_INVALID', s.file, `${key}: ${problem}`", () => generic('SETTINGS_INVALID', F, 'worktree.layout: sibling·children 중 하나여야 한다', 'file')],
  ['issue-settings.mjs', "'SETTINGS_UNWRITABLE'", () => new SettingsError('SETTINGS_UNWRITABLE', '/h', '쓰지 못했다(쓰기 권한이 없다). 폴더 권한을 되돌린 뒤(chmod u+rwx /h) 다시 실행한다')],
  ['issue-settings.mjs', "'JSON 이 아니다.", () => new SettingsError('SETTINGS_CORRUPT', F, 'JSON 이 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.')],
  ['issue-settings.mjs', "'JSON 객체가 아니다.", () => new SettingsError('SETTINGS_CORRUPT', F, 'JSON 객체가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.')],
  ['issue-settings.mjs', "'schemaVersion 이 0 이상의 정수가 아니다", () => generic('SETTINGS_CORRUPT', F, null, 'schemaVersion')],
  ['issue-settings.mjs', "'SETTINGS_SYMLINK_LOOP'", () => new SettingsError('SETTINGS_SYMLINK_LOOP', F, '심볼릭 링크가 순환하거나 40단계를 넘는다. 링크를 고친 뒤 다시 실행한다.')],
  ['issue-journal.mjs', '`알 수 없는 상태 ${status}`', () => new JournalError('JOURNAL_INVALID_TRANSITION', '알 수 없는 상태 bogus', '플러그인 결함이니 이 한 줄과 함께 이슈로 보고한다')],
  ['issue-journal.mjs', '-> ${status}`', () => new JournalError('JOURNAL_INVALID_TRANSITION', '20261202-ab succeeded -> running')],
  ['issue-journal.mjs', '는 running 이 아니다', () => new JournalError('JOURNAL_INVALID_TRANSITION', '20261202-ab succeeded 는 running 이 아니다')],
  ['issue-journal.mjs', "'JOURNAL_NOT_FOUND'", () => new JournalError('JOURNAL_NOT_FOUND', J)],
  ['issue-journal.mjs', 'symlink 는 읽지 않는다', () => new JournalError('JOURNAL_UNSAFE_PATH', `symlink 는 읽지 않는다: ${J}`, '그 기록을 쓰는 작업이 없는지 확인한 뒤 symlink 를 지우고 다시 실행한다')],
  ['issue-journal.mjs', 'if (!canEnter(path.dirname(file)))', () => new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${path.dirname(J)}`)],
  ['issue-journal.mjs', "'기록 파일 권한을", () => new JournalError('JOURNAL_PERMISSION_DENIED', `읽을 권한이 없다: ${J}`, '기록 파일 권한을 되돌린 뒤(chmod u+rw) 다시 실행한다')],
  ['issue-journal.mjs', 'JSON 이 아니다(잘린 파일)', () => new JournalError('JOURNAL_CORRUPT', `JSON 이 아니다(잘린 파일): ${J}`)],
  ['issue-journal.mjs', 'checksum 불일치', () => new JournalError('JOURNAL_CORRUPT', `checksum 불일치: ${J}`)],
  ['issue-journal.mjs', "'JOURNAL_UNSUPPORTED_SCHEMA'", () => new JournalError('JOURNAL_UNSUPPORTED_SCHEMA', `schemaVersion 9: ${J}`)],
  ['issue-journal.mjs', '`알 수 없는 상태 ${record.status}: ${file}`', () => new JournalError('JOURNAL_CORRUPT', `알 수 없는 상태 bogus: ${J}`)],
  ['issue-journal.mjs', '읽기 전용 파일 시스템이다: ${dir}', () => new JournalError('JOURNAL_PERMISSION_DENIED', '읽기 전용 파일 시스템이다: /r/.git/samsara/journal', '쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다')],
  ['issue-journal.mjs', '`${reason}: ${dir}`', () => new JournalError('JOURNAL_PERMISSION_DENIED', '읽고 쓸 권한이 없다: /r/.git/samsara/journal')],
  ['issue-journal.mjs', '`읽을 권한이 없다: ${dir}`', () => new JournalError('JOURNAL_PERMISSION_DENIED', '읽을 권한이 없다: /r/.git/samsara/journal')],
  ['issue-journal.mjs', '`읽을 권한이 없다: ${path.dirname(file)}`);\n    //', () => new JournalError('JOURNAL_PERMISSION_DENIED', '읽을 권한이 없다: /r/.git/samsara')],
  ['issue-journal.mjs', '디렉터리가 아니거나 symlink 다', () => new JournalError('JOURNAL_UNSAFE_PATH', '디렉터리가 아니거나 symlink 다: /r/.git/samsara')],
  ['issue-journal.mjs', '다른 사용자 소유: ${part}', () => new JournalError('JOURNAL_UNSAFE_PATH', '다른 사용자 소유: /r/.git/samsara')],
  ['issue-lock.mjs', "'LOCK_ORDER_VIOLATION'", () => new LockError('LOCK_ORDER_VIOLATION', { scope: 'repository', path: '/r/.git/samsara/locks/repository.lock', heldScope: 'issue', heldId: '355' })],
  ['issue-lock.mjs', "'LOCK_HELD_IN_PROCESS'", () => new LockError('LOCK_HELD_IN_PROCESS', { ...key, owner, ownerState: 'alive', waitedMs: 0 })],
  ['issue-lock.mjs', "'LOCK_OWNER_UNKNOWN' : 'LOCK_TIMEOUT'", () => [
    new LockError('LOCK_TIMEOUT', { ...key, owner, ownerState: 'alive', waitedMs: 10000, claim: null }),
    new LockError('LOCK_TIMEOUT', { ...key, owner: null, ownerState: 'alive', waitedMs: 10000, claim: null }),
    new LockError('LOCK_OWNER_UNKNOWN', { ...key, owner, ownerState: 'unknown', waitedMs: 10000, claim: null }),
  ]],
  ['issue-lock.mjs', "new LockError('LOCK_UNSAFE_PATH', { scope: key.scope", () => ['symlink', 'loop', 'dangling', 'owner', 'not-directory', 'permission', 'read-only'].map((reason) => new LockError('LOCK_UNSAFE_PATH', { ...key, path: '/h/.issue/locks', reason }))],
  ['issue-lock.mjs', "'LOCK_NOT_OWNER'", () => new LockError('LOCK_NOT_OWNER', { ...key, owner: null })],
  ['issue-lock.mjs', "reason: 'symlink-file'", () => new LockError('LOCK_UNSAFE_PATH', { scope: 'symlink', path: L, reason: 'symlink-file' })],
  ['issue-lock.mjs', "reason: 'file-permission'", () => new LockError('LOCK_UNSAFE_PATH', { scope: 'file', path: L, reason: 'file-permission' })],
  ['issue-lock.mjs', "reason: 'directory-file'", () => new LockError('LOCK_UNSAFE_PATH', { scope: 'file', path: L, reason: 'directory-file' })],
];

// 생성 인자를 그대로 흉내 낼 수 없는 지점은 실제 함수로 만든다.
function generic(code, file, detail, kind) {
  const settings = repoModule;
  if (kind === 'schemaVersion') return captureThrow(() => settings.readSettingsFile(tempSettings('{"schemaVersion":-1}')));
  if (kind === 'assertWritable') return captureThrow(() => settings.updateSettingsFile(tempSettings('{"schemaVersion":1}'), { terminals: [`gh${'p'}_${'a'.repeat(24)}`] }, [], {}));
  if (kind === 'override') return captureThrow(() => settings.resolveSettingValue('worktree.layout', { override: 'bogus' }));
  if (kind === 'parent') return captureThrow(() => settings.resolveSettingValue('worktree.layout', { sources: [{ source: 'user', file: F, settings: { worktree: 'x' } }] }));
  if (kind === 'file') return captureThrow(() => settings.resolveSettingValue('worktree.layout', { sources: [{ source: 'user', file: F, settings: { worktree: { layout: 'bogus' } } }] }));
  return new SettingsError(code, file, detail);
}

const repoModule = await import(pathToFileURL(shared('issue-settings.mjs')));
const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'm05-catalog-'));
function tempSettings(text) {
  const file = path.join(fs.mkdtempSync(path.join(scratch, 's-')), 'settings.json');
  fs.writeFileSync(file, text);
  return file;
}
function captureThrow(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('오류가 나지 않았다');
}

function render(error) {
  const lines = [];
  const { exit } = process;
  const { error: log } = console;
  process.exit = () => { throw Object.assign(new Error('exit'), { exited: true }); };
  console.error = (line) => lines.push(line);
  try {
    reportSettingsError(() => { throw error; });
  } catch (e) {
    if (!e.exited) throw e;
  } finally {
    process.exit = exit;
    console.error = log;
  }
  return lines.join('\n').replaceAll(scratch, '<TMP>').replace(/<TMP>\/s-[^/]+/g, '<TMP>/s-*');
}

const sources = Object.fromEntries(['issue-settings.mjs', 'issue-journal.mjs', 'issue-lock.mjs'].map((f) => [f, fs.readFileSync(shared(f), 'utf8')]));
let missing = 0;
for (const [file, text] of Object.entries(sources)) {
  const total = (text.match(/new (SettingsError|JournalError|LockError)\(/g) ?? []).length;
  const listed = SITES.filter(([f]) => f === file);
  const unmatched = listed.filter(([, needle]) => !text.includes(needle));
  missing += Math.abs(total - listed.length) + unmatched.length;
  console.log(`# ${file}: 생성 지점 ${total}곳, 목록 ${listed.length}곳${unmatched.length ? `, 코드에서 못 찾은 목록 ${unmatched.map(([, n]) => n).join(' | ')}` : ''}`);
}

let rows = 0;
let noAction = 0;
for (const [file, needle, make] of SITES) {
  for (const error of [make()].flat()) {
    const line = render(error);
    const ok = ACTION.test(line);
    rows += 1;
    if (!ok) noAction += 1;
    console.log(`${ok ? 'ok  ' : 'NONE'} ${file.padEnd(18)} ${error.code.padEnd(26)} ${line}`);
  }
}
fs.rmSync(scratch, { recursive: true, force: true });
console.log(`ROWS=${rows} NO_ACTION=${noAction} SITE_LIST_MISMATCH=${missing}`);
