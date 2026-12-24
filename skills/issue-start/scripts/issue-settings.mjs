// !!! SHARED MODULE — edit tools/shared/issue-settings.mjs only !!!
/**
 * issue-settings.mjs — 여러 스킬·프로세스가 함께 쓰는 설정 JSON 파일의 읽기·쓰기.
 *
 * 사용자 설정(`~/.issue/settings.json`)은 issue-* 스킬과 gh-setup 이, 저장소 설정
 * (repoSettingsLocation)은 같은 저장소의 여러 워크트리가 동시에 쓴다.
 *
 *   읽기   파일이 없으면 {}. JSON 이 아니거나 객체가 아니면 SettingsError — 빈 설정으로 읽고
 *          다시 쓰면 원본이 사라지므로 덮어쓰지 않고 멈춘다.
 *   쓰기   lock 안에서 다시 읽고 → migration → 중첩 병합 → 스키마 검사 → 임시 파일에 쓰고 rename.
 *          도중에 죽어도 파일은 이전 내용 또는 새 내용 중 하나다.
 *   스키마  SETTINGS_SCHEMA. 허용되지 않는 값과 credential 은 쓰지 않고, 미지 필드는 경고하고 남긴다.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { readWorktreeList, repoIdentity, withLocks, writeFileAtomic, writeTempFile } from './issue-lock.mjs';

export function detectHarness(skillPath, env = process.env) {
  const parts = skillPath.replaceAll('\\', '/').split('/');
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i] === '.gemini') return 'agy';
    if (parts[i] === '.codex') return 'codex';
    if (parts[i] === '.claude') return 'claude';
  }
  return env.ANTIGRAVITY_AGENT ? 'agy' : null;
}

export const SETTINGS_SCHEMA_VERSION = 1;

/** MIGRATIONS[n] 은 schemaVersion n 을 n+1 로 바꾼다. 0 은 schemaVersion 이 없던 기존 형식이다. */
const MIGRATIONS = [
  (settings) => settings,
];

export class SettingsError extends Error {
  /** suggestedAction 을 주면 메시지 끝에 붙는다. 조치를 detail 에 문장으로 담은 지점은 넘기지 않는다. */
  constructor(code, file, detail, suggestedAction) {
    super(`${code}: ${file} — ${detail}${suggestedAction ? ` — ${suggestedAction}` : ''}`);
    this.name = 'SettingsError';
    this.code = code;
    this.file = file;
    this.detail = detail;
    if (suggestedAction) this.suggestedAction = suggestedAction;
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
  const r = readWorktreeList(cwd, ['-z']);
  const first = r.code === 0 ? r.out.split('\0\0', 1)[0].split('\0') : [];
  const main = first.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
  if (!main) throw new Error(`git 저장소가 아니다: ${cwd} (${r.diagnostic})`);
  if (first.includes('bare')) return { file: path.join(fs.realpathSync(main), 'samsara', 'settings.json'), checkout: null };
  return { file: path.join(main, '.issue', 'settings.json'), checkout: main };
}

/** 메시지가 코드·경로·사유와 조치를 담은 한 줄인 오류. 스킬마다 모듈 사본이 따로라 instanceof 대신 이름으로 본다. */
const KNOWN_ERRORS = ['SettingsError', 'JournalError', 'LockError'];

/**
 * CLI 진입점을 감싼다. 설정·Journal·lock 오류는 스택 트레이스 대신 코드와 경로를 한 줄로 알리고 exit 1 로 끝낸다.
 * 그 밖의 예외는 그대로 던진다.
 */
export function reportSettingsError(main) {
  try {
    return main();
  } catch (error) {
    if (!KNOWN_ERRORS.includes(error?.name)) throw error;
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
  // 사용자 설정의 lock 은 설정 폴더 안에 있어서, 링크 루프는 lock 을 만들기 전에 알려야 원시 ELOOP 로 끝나지 않는다.
  linkTarget(file);
  return withLocks(locks, () => {
    const current = parseSettingsFile(file);
    const version = schemaVersionOf(current, file);
    if (version > SETTINGS_SCHEMA_VERSION) {
      throw new SettingsError('SETTINGS_SCHEMA_NEWER', file,
        `schemaVersion ${version} 은 이 플러그인(${SETTINGS_SCHEMA_VERSION})보다 새 형식이라 쓰지 않는다. 플러그인을 업데이트한다.`);
    }
    const previous = migrate(current, file);
    const patched = typeof patch === 'function' ? patch(structuredClone(previous)) : mergeSettings(previous, patch);
    if (!isPlainObject(patched)) {
      throw new TypeError(`설정 patch 함수가 객체가 아닌 값을 돌려줬다: ${file}`);
    }
    const next = {
      ...patched,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    assertWritable(file, previous, next);
    writeSettingsFile(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }, { operation: `settings ${path.basename(path.dirname(file))}/${path.basename(file)}`, ...lockOpts, brief: true });
}

/**
 * 설정 파일을 읽지 못한 fs 오류를 사유와 조치가 맞는 SettingsError 로 바꾼다.
 * 권한 오류는 상위 폴더의 검색(x) 권한부터 본다. 폴더에 들어갈 수 없으면 파일이 아니라 그 폴더를 고쳐야 한다.
 */
export function settingsReadError(file, error) {
  if (error.code === 'ELOOP') return symlinkLoop(file);
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    const dir = unsearchableFolder(file);
    if (dir) {
      return new SettingsError('SETTINGS_UNREADABLE', dir, `폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: ${file}`,
        `폴더 권한을 되돌린 뒤(chmod u+rwx ${dir}) 다시 실행한다`);
    }
    return new SettingsError('SETTINGS_UNREADABLE', file, `읽지 못했다: ${readFailureReason(error)}.`,
      `파일 권한을 되돌린 뒤(chmod u+rw ${file}) 다시 실행한다`);
  }
  if (error.code === 'EISDIR') {
    return new SettingsError('SETTINGS_UNREADABLE', file, `읽지 못했다: ${readFailureReason(error)}.`, '그 디렉터리를 옮기거나 지운 뒤 다시 실행한다');
  }
  if (error.code === 'ENOTDIR') {
    const at = existingAncestor(path.dirname(file));
    return new SettingsError('SETTINGS_UNREADABLE', at, `디렉터리가 아닌 파일이라 설정 파일을 읽지 못했다: ${file}`, '그 파일을 옮기거나 지운 뒤 다시 실행한다');
  }
  return new SettingsError('SETTINGS_UNREADABLE', file, `읽지 못했다: ${readFailureReason(error)}.`, '파일을 고치거나 지운 뒤 다시 실행한다');
}

/** existsSync 와 달리 권한·링크 루프로 확인할 수 없으면 '없음' 대신 settingsReadError 로 멈춘다. */
export function settingsFileExists(file) {
  try {
    fs.statSync(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw settingsReadError(file, error);
  }
}

/**
 * 커널이 경로를 푸는 순서대로 루트부터 내려가며 검색(x) 권한이 없는 첫 폴더를 찾는다. 모두 들어갈 수 있으면 null.
 * symlink 는 그 대상으로 이어 간다. 링크 경로에 chmod 하면 대상 쪽 막힌 폴더는 그대로라서다.
 */
function unsearchableFolder(file) {
  const parts = (p) => path.relative(path.parse(p).root, p).split(path.sep).filter(Boolean);
  const target = path.resolve(file);
  let current = path.parse(target).root;
  const queue = parts(target);
  for (let hops = 0; queue.length > 0;) {
    try {
      fs.accessSync(current, fs.constants.X_OK);
    } catch (error) {
      return error.code === 'EACCES' || error.code === 'EPERM' ? current : null;
    }
    const next = path.join(current, queue.shift());
    let link;
    try {
      link = fs.readlinkSync(next);
    } catch {
      current = next;
      continue;
    }
    if (++hops > 40) return null;
    const resolved = path.resolve(current, link);
    current = path.parse(resolved).root;
    queue.unshift(...parts(resolved));
  }
  return null;
}

/** 파일을 읽지 못한 이유를 사람이 읽는 말로. Node 오류 코드를 그대로 내보내지 않는다. */
export function readFailureReason(error) {
  return { ENOENT: '파일이 없다', EISDIR: '파일이 아니라 디렉터리다', EACCES: '읽기 권한이 없다', EPERM: '읽기 권한이 없다' }[error?.code]
    ?? '파일을 열 수 없다';
}

/* ---------------------------------------------------------------- schema */

class Field {
  constructor(type, { values, pattern, items, fallback, policy } = {}) {
    Object.assign(this, { type, values, pattern, items, fallback, policy });
  }

  /** 값이 이 필드에 맞지 않으면 사유, 맞으면 null. null 은 키를 비운 상태라 허용한다. */
  problem(value) {
    if (value === null) return null;
    const ok = this.type === 'array' ? Array.isArray(value)
      : this.type === 'object' ? isPlainObject(value)
        : this.type === 'integer' ? Number.isInteger(value)
          : typeof value === this.type;
    if (!ok) return `${this.type} 이어야 한다`;
    if (this.values && !this.values.includes(value)) return `${JSON.stringify(value)} 는 허용되지 않는다 (가능: ${this.values.join(', ')})`;
    if (this.pattern && !this.pattern.test(value)) return `${JSON.stringify(value)} 는 허용되지 않는 형식이다`;
    const bad = this.items && value.find((item) => typeof item !== 'string' || !this.items.test(item));
    if (bad !== undefined) return `${JSON.stringify(bad)} 는 허용되지 않는 항목이다`;
    return null;
  }
}

const text = new Field('string');
const list = new Field('array');
const open = new Field('object');
const oneOf = (values, opts) => new Field('string', { values, ...opts });
const matching = (pattern) => new Field('string', { pattern });
/** 확인받을 때 보인 글자와 실행되는 글자가 다르지 않도록 제어 문자와 보이지 않는 서식 문자를 받지 않는다. */
const visibleLines = new Field('array', { items: /^(?=.*\S)[^\p{Cc}\p{Cf}\u2028\u2029]+$/u });
/** 하위 세션 실행 명령에 들어가는 값(herdr-orch session-launch.mjs). 셸 명령이 되므로 허용 문자를 좁힌다. */
const launch = {
  runner: oneOf(['cc', 'cx']),
  mode: matching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  model: matching(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}(\[[A-Za-z0-9]{1,16}\])?$/),
  effort: oneOf(['low', 'medium', 'high', 'xhigh', 'max']),
};

/**
 * 0.4.0 이 읽거나 쓰는 키. 사용자 설정과 저장소 설정이 같은 트리를 쓴다.
 * Field 는 끝 값이고, open 아래는 하위 키를 검사하지 않는다. 트리에 없는 키는 미지 필드다.
 * fallback 은 어느 파일에도 값이 없을 때의 안전한 기본값이다.
 * policy.safe 는 보안·승인 정책 키의 안전한 쪽 값이다. override 는 이 값으로만 바꿀 수 있고,
 * 사용자·저장소 중 한 곳이라도 이 값이면 우선순위와 무관하게 이 값을 쓴다.
 * policy.userOnly 면 안전하지 않은 값은 사용자 설정에서만 받는다. 저장소 설정은 커밋으로 들어오므로 그 키를 켜지 못한다.
 */
export const SETTINGS_SCHEMA = {
  schemaVersion: new Field('integer'),
  updatedAt: text,
  version: new Field('integer'),
  runtime: text,
  platform: open,
  terminals: list,
  downloaders: list,
  packageManagers: list,
  gh: open,
  cli: open,
  git: {
    provider: oneOf(['native', 'worktrunk', 'auto'], { fallback: 'auto' }),
    worktrunk: {
      hooksEnabled: new Field('boolean', { fallback: false, policy: { safe: false, userOnly: true } }),
      autoSetup: new Field('boolean', { fallback: false, policy: { safe: false, userOnly: true } }),
    },
    defaultBaseBranch: text,
    baseBranch: text,
    decidedAt: text,
    detectedAt: text,
  },
  worktree: {
    layout: oneOf(['sibling', 'children']),
    decidedAt: text,
  },
  merge: {
    autoProceed: new Field('boolean', { fallback: true, policy: { safe: false } }),
    noCi: new Field('boolean', { policy: { safe: false } }),
    resolverRunner: oneOf(['codex', 'claude', 'agy']),
    decidedAt: text,
  },
  session: {
    start: launch,
    merge: launch,
    instructions: matching(/^[^\p{Cc}\u2028\u2029]+$/u),
  },
  issue: {
    createMode: oneOf(['issue-first', 'direct'], { fallback: 'issue-first' }),
    subagentModel: open,
  },
  flow: {
    until: oneOf(['pr', 'merge']),
  },
  release: {
    commands: visibleLines,
    skills: visibleLines,
  },
  provider: {
    type: oneOf(['github', 'jira'], { fallback: 'github' }),
    github: open,
    jira: open,
  },
  docs: {
    type: oneOf(['none', 'confluence'], { fallback: 'none' }),
    confluence: open,
  },
};

/** 토큰 자체를 담는 키 이름. 토큰을 담은 환경변수 이름(`tokenEnv`)은 허용한다. */
const SECRET_KEY = /(token|password|passwd|secret|api[-_]?key|credentials?|private[-_]?key)$/i;
const SECRET_VALUE = /^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/;

function secretProblem(key, value) {
  const filled = Array.isArray(value) ? value.length > 0
    : isPlainObject(value) ? Object.keys(value).length > 0
      : typeof value === 'string' ? value !== '' : typeof value === 'number';
  if (filled && SECRET_KEY.test(key)) return 'credential 은 설정 파일에 쓰지 않는다. 토큰은 환경변수에 두고 그 이름을 `tokenEnv` 에 적는다';
  if (typeof value === 'string' && SECRET_VALUE.test(value)) return 'GitHub 토큰으로 보이는 값은 설정 파일에 쓰지 않는다';
  return null;
}

/**
 * 스키마에 비춘 결과. errors 는 허용되지 않는 값과 credential, unknown 은 스키마에 없는 키 경로다.
 * 미지 필드는 오류가 아니다. 저장할 때 그대로 남는다.
 */
export function checkSettings(settings) {
  const errors = [];
  const unknown = [];
  const walk = (value, node, at) => {
    for (const [key, child] of Object.entries(value)) {
      const name = [...at, key].join('.');
      const secret = secretProblem(key, child);
      if (secret) errors.push({ path: name, code: 'SETTINGS_SECRET', message: secret, value: child });
      const known = node !== undefined && Object.hasOwn(node, key);
      if (node !== undefined && !known) unknown.push(name);
      const spec = known ? node[key] : undefined;
      if (spec instanceof Field) {
        const problem = spec.problem(child);
        if (problem) errors.push({ path: name, code: 'SETTINGS_INVALID', message: problem, value: child });
      } else if (spec && child !== null && !isPlainObject(child)) {
        errors.push({ path: name, code: 'SETTINGS_INVALID', message: '객체여야 한다', value: child });
      }
      if (isPlainObject(child) || Array.isArray(child)) walk(child, spec instanceof Field || Array.isArray(child) ? undefined : spec, [...at, key]);
    }
  };
  walk(settings, SETTINGS_SCHEMA, []);
  return { errors, unknown };
}

/**
 * 이번 쓰기가 새로 만든 오류만 막는다. 오류는 경로와 값이 함께 같아야 기존 것으로 본다.
 * 사용자가 손으로 넣어 둔 기존 값 때문에 다른 키의 기록(check-cli 등)까지 멈추지 않게 한다.
 * 새 미지 필드는 경고만 하고 저장한다.
 */
function assertWritable(file, previous, next) {
  const before = checkSettings(previous);
  const after = checkSettings(next);
  const id = (e) => `${e.code} ${e.path} ${JSON.stringify(e.value)}`;
  const seen = new Set(before.errors.map(id));
  const added = after.errors.filter((e) => !seen.has(id(e)));
  if (added.length) {
    throw new SettingsError(added[0].code, file,
      `${added.map((e) => `${e.path}: ${e.message}`).join('; ')}. 파일은 바꾸지 않았다. 값을 고친 뒤 다시 실행한다.`);
  }
  const unknown = after.unknown.filter((name) => !before.unknown.includes(name));
  if (unknown.length) console.error(`! ${file}: 스키마에 없는 키 ${unknown.join(', ')} — 그대로 저장했지만 플러그인은 읽지 않는다.`);
}

function fieldAt(key) {
  const spec = key.split('.').reduce((node, part) => (node && !(node instanceof Field) && Object.hasOwn(node, part) ? node[part] : undefined), SETTINGS_SCHEMA);
  return spec instanceof Field ? spec : null;
}

function valueAt(settings, key) {
  return key.split('.').reduce((value, part) => (isPlainObject(value) ? value[part] : undefined), settings);
}

/** key 로 가는 길의 상위 키가 객체가 아니면 사유. 그 값은 미설정이 아니라 잘못 쓴 설정이다. */
function parentProblem(settings, key) {
  const parts = key.split('.');
  for (let i = 1; i < parts.length; i += 1) {
    const at = parts.slice(0, i).join('.');
    const value = valueAt(settings, at);
    if (value === undefined) return null;
    if (value !== null && !isPlainObject(value)) return `상위 키 ${at} 는 객체여야 한다`;
  }
  return null;
}

const FIX_SETTING = '설정 파일에서 그 값을 고치거나 지운 뒤 다시 실행한다';

/**
 * 설정 키 하나의 값을 우선순위대로 정한다: override → sources 순서(저장소, 사용자) → fallback.
 * sources 는 [{ source, file, settings }]. 정책 키는 policy.safe 가 어느 곳에든 있으면 그 값이다.
 * policy.userOnly 키는 저장소(source: 'repo')의 안전하지 않은 값을 건너뛴다.
 * 기준 브랜치(git.baseBranch·git.defaultBaseBranch)는 detectBase 의 별도 순서를 따르므로 여기로 읽지 않는다.
 */
export function resolveSettingValue(key, { override, sources = [] } = {}) {
  const spec = fieldAt(key);
  if (!spec) throw new Error(`스키마에 없는 설정 키: ${key}`);
  if (override != null) {
    if (spec.policy && override !== spec.policy.safe) {
      throw new SettingsError('SETTINGS_POLICY_OVERRIDE', 'override',
        `${key} 는 보안·승인 정책 키라 실행 중 override 로 ${JSON.stringify(override)} 가 될 수 없다. 설정 파일에서 바꾼다.`);
    }
    const problem = spec.problem(override);
    if (problem) throw new SettingsError('SETTINGS_INVALID', 'override', `${key}: ${problem}`, '그 값을 고친 뒤 다시 실행한다');
    return { value: override, source: 'override' };
  }
  for (const s of sources) {
    const parent = parentProblem(s.settings, key);
    if (parent) throw new SettingsError('SETTINGS_INVALID', s.file, `${key}: ${parent}`, FIX_SETTING);
  }
  const found = sources
    .map((s) => ({ source: s.source, file: s.file, value: valueAt(s.settings, key) }))
    .filter((s) => s.value != null);
  const trusted = spec.policy?.userOnly ? found.filter((s) => s.source !== 'repo' || s.value === spec.policy.safe) : found;
  for (const s of found) {
    const problem = spec.problem(s.value);
    if (problem) throw new SettingsError('SETTINGS_INVALID', s.file, `${key}: ${problem}`, FIX_SETTING);
  }
  const chosen = (spec.policy && trusted.find((s) => s.value === spec.policy.safe)) || trusted[0];
  return chosen ?? { value: spec.fallback, source: 'default' };
}

/* ------------------------------------------------------------------ flow */

/** `--until` 이 받는 단계. 뒤로 갈수록 더 멀리 간다. 저장소 설정 flow.until 은 release 를 받지 않는다. */
export const FLOW_STAGES = ['pr', 'merge', 'release'];

/** until 로 정한 범위가 stage 를 포함하는지. 정한 범위가 없으면(null) 늘 false 다. */
export function flowReaches(until, stage) {
  return FLOW_STAGES.includes(stage) && FLOW_STAGES.indexOf(until) >= FLOW_STAGES.indexOf(stage);
}

/**
 * 어디까지 묻지 않고 갈지 정한다: --until 옵션 → 저장소 설정 flow.until → 없음(null, 단계마다 묻는다).
 * 승인을 대신하는 값이라 모든 저장소에 걸리는 사용자 설정에서는 읽지 않는다(merge.noCi 와 같다).
 */
export function resolveFlowUntil(root, option) {
  if (option !== undefined) {
    if (!FLOW_STAGES.includes(option)) {
      throw new SettingsError('FLOW_UNTIL_INVALID', '--until', `${JSON.stringify(option)} 는 허용되지 않는다 (가능: ${FLOW_STAGES.join(', ')})`,
        '값을 고친 뒤 다시 실행한다');
    }
    return { until: option, source: 'option' };
  }
  const { file } = repoSettingsLocation(root);
  const settings = readSettingsFile(file);
  if (valueAt(settings, 'flow.until') === 'release') {
    throw new SettingsError('SETTINGS_INVALID', file,
      'flow.until: release 는 저장소 기본값으로 둘 수 없다. 태그와 릴리즈는 되돌리기 어려워 실행할 때 --until release 로만 받는다', FIX_SETTING);
  }
  const { value, source } = resolveSettingValue('flow.until', { sources: [{ source: 'repo', file, settings }] });
  return value ? { until: value, source } : { until: null, source: 'none' };
}

function flowRecordPath(root, issue) {
  return path.join(repoIdentity(root), 'samsara', 'flows', `${Number(issue)}.json`);
}

/** 이 이슈에 정한 범위를 승인 근거로 남긴다. until 이 null 이면 지난 착수의 기록을 지운다. 기록 경로 또는 null 을 돌려준다. */
export function writeFlowRecord(root, issue, { until, source }) {
  const file = flowRecordPath(root, issue);
  if (until === null) {
    fs.rmSync(file, { force: true });
    return null;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify({ schemaVersion: 1, issue: Number(issue), until, source, recordedAt: new Date().toISOString() }, null, 2)}\n`);
  return file;
}

/** 이 이슈에 정한 범위 { until, source, recordedAt }. 없거나 읽을 수 없으면 null 이고, 호출부는 지금처럼 묻는다. */
export function readFlowRecord(root, issue) {
  let record;
  try {
    record = JSON.parse(fs.readFileSync(flowRecordPath(root, issue), 'utf8'));
  } catch {
    return null;
  }
  if (record?.schemaVersion !== 1 || record.issue !== Number(issue) || !FLOW_STAGES.includes(record.until)
    || !['option', 'repo'].includes(record.source)) return null;
  return { until: record.until, source: record.source, recordedAt: record.recordedAt };
}

/**
 * from 을 to 로 복사한다. to 가 이미 있으면 아무것도 하지 않고 false.
 * 확인과 생성을 link 한 번으로 해서, 그 사이 다른 프로세스가 쓴 to 를 덮지 않는다.
 */
export function copySettingsIfAbsent(from, to) {
  parseSettingsFile(from);
  const data = fs.readFileSync(from);
  let tmp;
  try {
    tmp = writeTempFile(to, data, { mode: prepareTarget(to) });
  } catch (error) {
    throw writeFailure(to, error);
  }
  try {
    fs.linkSync(tmp, to);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw writeFailure(to, error);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** gh_env.py WRITE_FAILURES 와 같은 문구. 경로 문제가 아닌 오류는 그대로 돌려준다. */
const WRITE_FAILURES = {
  EACCES: ['쓰기 권한이 없다', (at) => `폴더 권한을 되돌린 뒤(chmod u+rwx ${at}) 다시 실행한다`],
  EPERM: ['쓰기 권한이 없다', (at) => `폴더 권한을 되돌린 뒤(chmod u+rwx ${at}) 다시 실행한다`],
  EROFS: ['읽기 전용 파일 시스템이다', '쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다'],
  ENOTDIR: ['경로 중간이 디렉터리가 아닌 파일이다', '그 파일을 옮기거나 지운 뒤 다시 실행한다'],
  EEXIST: ['경로 중간이 디렉터리가 아닌 파일이다', '그 파일을 옮기거나 지운 뒤 다시 실행한다'],
  EISDIR: ['파일 자리에 디렉터리가 있다', '그 디렉터리를 옮기거나 지운 뒤 다시 실행한다'],
};

function writeFailure(file, error) {
  if (error.code === 'ELOOP') return symlinkLoop(file);
  const at = existingAncestor(path.dirname(file));
  const broken = brokenLink(at);
  if (broken === 'loop') return symlinkLoop(at);
  const failure = broken === 'dangling' ? DANGLING : WRITE_FAILURES[error.code];
  if (!failure) return error;
  const action = typeof failure[1] === 'function' ? failure[1](at) : failure[1];
  return new SettingsError('SETTINGS_UNWRITABLE', at, `쓰지 못했다(${failure[0]}). ${action}`);
}

const DANGLING = ['대상이 없는 symlink 다', '링크 대상 폴더를 만들거나 symlink 를 지운 뒤 다시 실행한다'];

/** symlink 를 따라가지 못하면 그 사유(loop·dangling), 따라가지면 null. */
function brokenLink(file) {
  try {
    fs.statSync(file);
    return null;
  } catch (error) {
    return error.code === 'ELOOP' ? 'loop' : error.code === 'ENOENT' ? 'dangling' : null;
  }
}

function existingAncestor(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    try {
      fs.lstatSync(current);
      return current;
    } catch {
      if (path.dirname(current) === current) return current;
    }
  }
}

function parseSettingsFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return {};
    throw settingsReadError(file, error);
  }
  let value;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new SettingsError('SETTINGS_CORRUPT', file, 'JSON 이 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.');
  }
  if (!isPlainObject(value)) {
    throw new SettingsError('SETTINGS_CORRUPT', file, 'JSON 객체가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.');
  }
  return value;
}

function schemaVersionOf(settings, file) {
  const version = settings.schemaVersion ?? 0;
  if (!Number.isInteger(version) || version < 0) {
    throw new SettingsError('SETTINGS_CORRUPT', file, 'schemaVersion 이 0 이상의 정수가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다.');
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
function writeSettingsFile(file, text) {
  const target = linkTarget(file);
  writeFileAtomic(target, text, { mode: prepareTarget(target) });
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
      if (error.code === 'EINVAL' || error.code === 'ENOENT' || error.code === 'ENOTDIR') return target;
      if (error.code === 'EACCES' || error.code === 'EPERM') throw settingsReadError(file, error);
      throw error;
    }
    target = path.resolve(dir, link);
  }
  throw symlinkLoop(file);
}

function symlinkLoop(file) {
  return new SettingsError('SETTINGS_SYMLINK_LOOP', file, '심볼릭 링크가 순환하거나 40단계를 넘는다. 링크를 고친 뒤 다시 실행한다.');
}

/** 상대 링크는 링크가 실제로 놓인 디렉터리 기준이라, 디렉터리 링크를 먼저 푼다. 아직 없는 디렉터리는 그대로 둔다. */
function realDir(dir) {
  try {
    return fs.realpathSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return dir;
    if (error.code === 'ELOOP') throw symlinkLoop(dir);
    throw error;
  }
}

/** 쓰기 전 준비. 디렉터리를 만들고 죽은 임시 파일을 지운 뒤, 기존 파일 권한(없으면 0600)을 돌려준다. */
function prepareTarget(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  removeDeadTemps(file);
  return fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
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
