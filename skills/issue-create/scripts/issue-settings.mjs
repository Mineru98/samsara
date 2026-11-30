// !!! SHARED MODULE — edit tools/shared/issue-settings.mjs only !!!
/**
 * issue-settings.mjs — 여러 스킬·프로세스가 함께 쓰는 설정 JSON 파일의 읽기·쓰기.
 *
 * 사용자 설정(`~/.issue/settings.json`)은 issue-* 스킬과 gh-setup 이, 저장소 설정
 * (repoSettingsLocation)은 같은 저장소의 여러 워크트리가 동시에 쓴다.
 *
 *   읽기   파일이 없으면 {}. JSON 이 아니거나 객체가 아니면 SettingsError — 빈 설정으로 읽고
 *          다시 쓰면 원본이 사라지므로 덮어쓰지 않고 멈춘다.
 *   쓰기   lock 안에서 다시 읽고 → migration → 중첩 병합 → 임시 파일에 쓰고 rename.
 *          도중에 죽어도 파일은 이전 내용 또는 새 내용 중 하나다.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { withLocks } from './issue-lock.mjs';

export const SETTINGS_SCHEMA_VERSION = 1;

/** MIGRATIONS[n] 은 schemaVersion n 을 n+1 로 바꾼다. 0 은 schemaVersion 이 없던 기존 형식이다. */
const MIGRATIONS = [
  (settings) => settings,
];

export class SettingsError extends Error {
  constructor(code, file, detail) {
    super(`${code}: ${file} — ${detail}`);
    this.name = 'SettingsError';
    this.code = code;
    this.file = file;
  }
}

/**
 * 저장소 설정 파일 위치. 저장소의 모든 워크트리·하위 폴더에서 같은 값이 나온다(ADR-006, R-14).
 *
 *   주 체크아웃이 작업 트리   <주 체크아웃>/.issue/settings.json      checkout = 주 체크아웃
 *   주 저장소가 bare         <git-common-dir>/samsara/settings.json  checkout = null
 *
 * checkout 은 파일이 놓인 작업 트리다. 쓰기 전에 그 트리의 .gitignore 가 파일을 무시하는지 본다.
 */
export function repoSettingsLocation(cwd = process.cwd()) {
  const r = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8' });
  const first = r.status === 0 ? r.stdout.split('\n\n')[0].split('\n') : [];
  const main = first.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
  if (!main) throw new Error(`git 저장소가 아니다: ${cwd}`);
  if (first.includes('bare')) return { file: path.join(fs.realpathSync(main), 'samsara', 'settings.json'), checkout: null };
  return { file: path.join(main, '.issue', 'settings.json'), checkout: main };
}

/**
 * CLI 진입점을 감싼다. SettingsError 는 스택 트레이스 대신 경로와 조치를 한 줄로 알리고 exit 1 로 끝낸다.
 * 그 밖의 예외는 그대로 던진다.
 */
export function reportSettingsError(main) {
  try {
    return main();
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    console.error(`✗ ${error.message}`);
    process.exit(1);
  }
}

/** 없으면 {}. migration 을 적용한 값을 돌려준다. 이 코드보다 새 schemaVersion 이면 그대로 돌려준다. */
export function readSettingsFile(file) {
  const settings = parseSettingsFile(file);
  return schemaVersionOf(settings, file) > SETTINGS_SCHEMA_VERSION ? settings : migrate(settings, file);
}

/** 평범한 객체끼리만 재귀 병합한다. 배열·원시값·null 은 patch 값으로 바꾼다. */
export function mergeSettings(base, patch) {
  const next = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next[key] = isPlainObject(value) && isPlainObject(base[key]) ? mergeSettings(base[key], value) : value;
  }
  return next;
}

/**
 * lock 을 잡고 file 의 현재 내용에 patch 를 중첩 병합해 원자적으로 저장한다.
 * patch 가 함수면 병합 대신 (현재 설정) => 다음 설정 으로 쓴다. 자기 키를 통째로 바꿀 때 쓴다.
 * locks·lockOpts 는 withLocks 에 그대로 넘긴다. 저장한 전체 설정을 돌려준다.
 */
export function updateSettingsFile(file, patch, locks, lockOpts = {}) {
  return withLocks(locks, () => {
    const current = parseSettingsFile(file);
    const version = schemaVersionOf(current, file);
    if (version > SETTINGS_SCHEMA_VERSION) {
      throw new SettingsError('SETTINGS_SCHEMA_NEWER', file,
        `schemaVersion ${version} 은 이 플러그인(${SETTINGS_SCHEMA_VERSION})보다 새 형식이라 쓰지 않는다. 플러그인을 업데이트한다.`);
    }
    const patched = typeof patch === 'function' ? patch(migrate(current, file)) : mergeSettings(migrate(current, file), patch);
    if (!isPlainObject(patched)) {
      throw new TypeError(`설정 patch 함수가 객체가 아닌 값을 돌려줬다: ${file}`);
    }
    const next = {
      ...patched,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }, { operation: `settings ${path.basename(path.dirname(file))}/${path.basename(file)}`, ...lockOpts });
}

/**
 * from 을 to 로 복사한다. to 가 이미 있으면 아무것도 하지 않고 false.
 * 확인과 생성을 link 한 번으로 해서, 그 사이 다른 프로세스가 쓴 to 를 덮지 않는다.
 */
export function copySettingsIfAbsent(from, to) {
  parseSettingsFile(from);
  const tmp = writeTemp(to, fs.readFileSync(from));
  try {
    fs.linkSync(tmp, to);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function parseSettingsFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return {};
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new SettingsError('SETTINGS_CORRUPT', file, `JSON 이 아니다(${error.message}). 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.`);
  }
  if (!isPlainObject(value)) {
    throw new SettingsError('SETTINGS_CORRUPT', file, 'JSON 객체가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.');
  }
  return value;
}

function schemaVersionOf(settings, file) {
  const version = settings.schemaVersion ?? 0;
  if (!Number.isInteger(version) || version < 0) {
    throw new SettingsError('SETTINGS_CORRUPT', file, `schemaVersion 이 0 이상의 정수가 아니다: ${JSON.stringify(version)}`);
  }
  return version;
}

function migrate(settings, file) {
  return MIGRATIONS.slice(schemaVersionOf(settings, file)).reduce((value, step) => step(value), settings);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 심볼릭 링크면 링크를 남기고 대상 파일을 바꾼다. 대상이 아직 없어도 같다. */
function writeFileAtomic(file, text) {
  const target = linkTarget(file);
  const tmp = writeTemp(target, text);
  try {
    fs.renameSync(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

/** 심볼릭 링크를 끝까지 따라간 경로. realpath 와 달리 마지막 대상이 없어도 된다. */
function linkTarget(file) {
  let target = file;
  for (let hops = 0; hops < 40; hops += 1) {
    const dir = realDir(path.dirname(target));
    target = path.join(dir, path.basename(target));
    let link;
    try {
      link = fs.readlinkSync(target);
    } catch (error) {
      if (error.code === 'EINVAL' || error.code === 'ENOENT') return target;
      throw error;
    }
    target = path.resolve(dir, link);
  }
  throw new SettingsError('SETTINGS_SYMLINK_LOOP', file, '심볼릭 링크가 40단계를 넘는다. 링크를 고친 뒤 다시 실행한다.');
}

/** 상대 링크는 링크가 실제로 놓인 디렉터리 기준이라, 디렉터리 링크를 먼저 푼다. 아직 없는 디렉터리는 그대로 둔다. */
function realDir(dir) {
  try {
    return fs.realpathSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return dir;
    throw error;
  }
}

/** file 옆에 `.이름.<pid>.<난수>.tmp` 로 쓰고 fsync 한다. 기존 파일 권한을 이어받는다. */
function writeTemp(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  removeDeadTemps(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o666;
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  return tmp;
}

/** 강제 종료된 쓰기가 남긴 임시 파일. 이름의 pid 가 살아 있지 않을 때만 지운다. */
function removeDeadTemps(file) {
  const prefix = `.${path.basename(file)}.`;
  const dir = path.dirname(file);
  for (const name of fs.readdirSync(dir)) {
    const pid = name.startsWith(prefix) && name.endsWith('.tmp') ? Number(name.slice(prefix.length).split('.')[0]) : NaN;
    if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}
