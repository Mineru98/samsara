export const GATE_REASON_CODES = [
  'BLOCKED_BY', 'HAS_OPEN_SUB_ISSUES', 'PARENT_BLOCKED', 'PARENT_CLOSED', 'ISSUE_CLOSED', 'UNVERIFIED', 'DUPLICATE_START_HOLD',
];
export const UNBYPASSABLE = new Set(['PARENT_CLOSED', 'ISSUE_CLOSED', 'DUPLICATE_START_HOLD']);

const positive = (n) => Number.isSafeInteger(n) && n > 0;
const targetNumber = (n) => positive(n) && n <= 999999;
const objectWithKeys = (value, required, optional = []) => value !== null && typeof value === 'object'
  && !Array.isArray(value) && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

export function parseIssueRef(ref) {
  if (typeof ref !== 'string') return { kind: 'other' };
  const match = /^[^/]+\/([0-9]+)-([^/]+)$/.exec(ref);
  if (!match) return { kind: 'other' };
  const number = Number(match[1]);
  return match[1].length <= 6 && targetNumber(number) ? { kind: 'issue', number } : { kind: 'invalid' };
}

function httpUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** gate 기록 형식. 2 부터 판정 대상(target)을 담는다. 그 전 기록은 대상을 몰라 재판정한다(#518). */
export const GATE_RECORD_VERSION = 2;

const segment = (part) => /^[A-Za-z0-9._-]+$/.test(part) && !/^\.+$/.test(part);

const DEFAULT_PORTS = { 'https:': '443', 'http:': '80', 'ssh:': '22', 'git:': '9418' };
/**
 * 전송 방식(https·http·ssh·git)과 경로 대소문자가 달라도 같은 저장소라고 확인된 호스트.
 * 그 밖의 호스트는 전송 방식마다 다른 서비스일 수 있어 `scheme://` 를 남기고 경로도 원문 그대로 비교한다.
 */
const EQUIVALENT_TRANSPORT_HOSTS = new Set(['github.com']);

/**
 * origin URL 을 저장소 식별자로 정규화한다. https·http·ssh·git URL 과 `user@host:path`(ssh) 형식만 받고
 * 인증 정보와 `.git` 은 버린다. 호스트는 소문자, 기본 포트는 생략과 같게, 비기본 포트는 남긴다.
 * EQUIVALENT_TRANSPORT_HOSTS 는 `host[:port]/owner/repo` 를 소문자로, 나머지는 `scheme://host[:port]/owner/repo` 다.
 * 로컬 경로처럼 대상을 알 수 없으면 null.
 */
export function codeIdentity(remote) {
  if (typeof remote !== 'string') return null;
  const value = remote.trim();
  let host;
  let port = '';
  let pathname;
  let scheme = 'ssh';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!Object.hasOwn(DEFAULT_PORTS, url.protocol)) return null;
    host = url.hostname;
    if (url.port !== DEFAULT_PORTS[url.protocol]) port = url.port;
    pathname = url.pathname;
    scheme = url.protocol.slice(0, -1);
  } else {
    const match = /^(?:[^@/\s]+@)?([^/:\s]{2,}):(\S+)$/.exec(value);
    if (!match) return null;
    [, host, pathname] = match;
  }
  const parts = pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').split('/');
  if (!host || parts.length < 2 || !parts.every(segment)) return null;
  host = host.toLowerCase();
  const id = [port ? `${host}:${port}` : host, ...parts].join('/');
  return EQUIVALENT_TRANSPORT_HOSTS.has(host) ? id.toLowerCase() : `${scheme}://${id}`;
}

/**
 * Jira 서버·프로젝트 식별 `jira:<scheme>://<host>[:port]<path>/<PROJECT>`. 설정과 조회 결과가 같은 규칙을 쓴다.
 * 전송 방식이 달라도 같은 서비스라고 확인된 Jira 호스트가 없어 codeIdentity 의 다른 호스트처럼 scheme 과 경로를 남긴다.
 * 호스트 소문자화와 기본 포트 생략은 URL 이 한다.
 */
const jiraId = (url, path, key) => `jira:${url.protocol}//${url.host}${path}/${key.toUpperCase()}`;

/** Jira 사용자 설정의 트래커 식별. */
export function jiraTrackerId(baseUrl, projectKey) {
  const key = String(projectKey ?? '').toUpperCase();
  if (!httpUrl(baseUrl) || !/^[A-Z][A-Z0-9_]*$/.test(key)) return null;
  const url = new URL(baseUrl);
  return jiraId(url, url.pathname.replace(/\/+$/, ''), key);
}

/** 실제로 조회한 이슈 URL 의 트래커 식별. 형식이 다르거나 번호가 다르면 null. */
export function issueTrackerId(provider, issueUrl, number) {
  if (!httpUrl(issueUrl)) return null;
  const url = new URL(issueUrl);
  if (provider === 'jira') {
    const match = /^(.*)\/browse\/([A-Za-z][A-Za-z0-9_]*)-([0-9]+)\/?$/.exec(url.pathname);
    return match && Number(match[3]) === number ? jiraId(url, match[1], match[2]) : null;
  }
  const match = provider === 'github' && /^\/([^/]+)\/([^/]+)\/issues\/([0-9]+)\/?$/.exec(url.pathname);
  const code = match && Number(match[3]) === number ? codeIdentity(`${url.protocol}//${url.host}/${match[1]}/${match[2]}`) : null;
  return code && `github:${code}`;
}

/** 기록의 대상이 현재 대상과 같다. 어느 쪽이든 모르면 같지 않다. */
export function sameTarget(target, expected) {
  return typeof target?.code === 'string' && typeof target.tracker === 'string'
    && target.code === expected?.code && target.tracker === expected.tracker;
}

const identity = (value) => value === null || (typeof value === 'string' && /^\S{1,512}$/.test(value));

export function isDuplicateStartReason({ code, detail }) {
  return code === 'DUPLICATE_START_HOLD' || (code === 'UNVERIFIED' && detail.startsWith('DUPLICATE_START_HOLD='));
}

function validReason(reason, issue, bypassed) {
  if (!objectWithKeys(reason, ['code', 'detail', 'issues'], ['ancestor', 'requestedBranch'])
    || !GATE_REASON_CODES.includes(reason.code) || (bypassed && UNBYPASSABLE.has(reason.code))
    || typeof reason.detail !== 'string' || !reason.detail.trim()
    || !Array.isArray(reason.issues) || reason.issues.length === 0) return false;
  if (Object.hasOwn(reason, 'requestedBranch') && (bypassed || !isDuplicateStartReason(reason)
    || (reason.requestedBranch !== null && (typeof reason.requestedBranch !== 'string' || !reason.requestedBranch.length)))) return false;
  if (Object.hasOwn(reason, 'ancestor') && (reason.code !== 'UNVERIFIED' || reason.ancestor !== true)) return false;
  if (reason.code === 'BLOCKED_BY') {
    return reason.issues.every((entry) => typeof entry === 'string'
      && ((/^#[0-9]+$/.test(entry) && positive(Number(entry.slice(1)))) || httpUrl(entry)));
  }
  if (!reason.issues.every(positive)) return false;
  if (reason.code === 'ISSUE_CLOSED' || reason.code === 'DUPLICATE_START_HOLD') return reason.issues.length === 1 && reason.issues[0] === issue;
  if (reason.code === 'PARENT_BLOCKED' || reason.code === 'PARENT_CLOSED') return reason.issues.length === 1;
  return true;
}

function validBlocker(blocker) {
  if (objectWithKeys(blocker, ['number', 'done'])) {
    return positive(blocker.number) && (blocker.done === null || typeof blocker.done === 'boolean');
  }
  return objectWithKeys(blocker, ['url', 'done']) && httpUrl(blocker.url) && typeof blocker.done === 'boolean';
}

export function validateGateRecord(value, issue) {
  if (!targetNumber(issue) || !objectWithKeys(value, [
    'schemaVersion', 'command', 'issue', 'gate', 'reasons', 'bypassed', 'warnings', 'blockers', 'checkedAt', 'target',
  ]) || value.schemaVersion !== GATE_RECORD_VERSION
    || !objectWithKeys(value.target, ['code', 'tracker']) || !identity(value.target.code) || !identity(value.target.tracker)
    || !['gate', 'fetch', 'worktree'].includes(value.command)
    || value.issue !== issue || !['ready', 'blocked', 'unverified'].includes(value.gate)
    || !Array.isArray(value.reasons) || !value.reasons.every((r) => validReason(r, issue, false))
    || !Array.isArray(value.bypassed) || !value.bypassed.every((r) => validReason(r, issue, true))
    || !Array.isArray(value.warnings) || !value.warnings.every((w) => typeof w === 'string')
    || !Array.isArray(value.blockers) || !value.blockers.every(validBlocker)
    || typeof value.checkedAt !== 'string') return false;
  const date = new Date(value.checkedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.checkedAt) return false;
  const expected = value.reasons.some((r) => r.code !== 'UNVERIFIED') ? 'blocked'
    : value.reasons.length ? 'unverified' : 'ready';
  if (value.gate !== expected) return false;
  if (value.gate === 'ready' && (value.target.code === null || value.target.tracker === null)) return false;
  const all = [...value.reasons, ...value.bypassed];
  if (value.blockers.some((b) => b.done === false) !== all.some((r) => r.code === 'BLOCKED_BY')) return false;
  return !value.blockers.some((b) => b.done === null)
    || all.some((r) => r.code === 'UNVERIFIED' && !Object.hasOwn(r, 'ancestor'));
}

function hasDuplicateKeys(text) {
  let i = 0;
  const whitespace = () => { while (/[\x20\t\r\n]/.test(text[i] ?? '') && i < text.length) i += 1; };
  const string = () => {
    const start = i++;
    while (i < text.length) {
      if (text[i] === '\\') i += 2;
      else if (text[i++] === '"') return JSON.parse(text.slice(start, i));
    }
    throw new SyntaxError('unterminated string');
  };
  const scan = () => {
    whitespace();
    if (text[i] === '{') {
      i += 1;
      whitespace();
      const keys = new Set();
      if (text[i] === '}') { i += 1; return false; }
      while (true) {
        whitespace();
        const key = string();
        if (keys.has(key)) return true;
        keys.add(key);
        whitespace();
        i += 1;
        if (scan()) return true;
        whitespace();
        if (text[i++] === '}') return false;
      }
    }
    if (text[i] === '[') {
      i += 1;
      whitespace();
      if (text[i] === ']') { i += 1; return false; }
      while (true) {
        if (scan()) return true;
        whitespace();
        if (text[i++] === ']') return false;
      }
    }
    if (text[i] === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i])) i += 1;
    return false;
  };
  return scan();
}

export function parseGateRecord(text, issue) {
  try {
    if (typeof text !== 'string') return null;
    const value = JSON.parse(text);
    return !hasDuplicateKeys(text) && validateGateRecord(value, issue) ? value : null;
  } catch {
    return null;
  }
}
