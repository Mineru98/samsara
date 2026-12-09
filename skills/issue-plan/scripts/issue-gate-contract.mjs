export const GATE_REASON_CODES = [
  'BLOCKED_BY', 'HAS_OPEN_SUB_ISSUES', 'PARENT_BLOCKED', 'PARENT_CLOSED', 'ISSUE_CLOSED', 'UNVERIFIED',
];
export const UNBYPASSABLE = new Set(['PARENT_CLOSED', 'ISSUE_CLOSED']);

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

function validReason(reason, issue, bypassed) {
  if (!objectWithKeys(reason, ['code', 'detail', 'issues'], ['ancestor'])
    || !GATE_REASON_CODES.includes(reason.code) || (bypassed && UNBYPASSABLE.has(reason.code))
    || typeof reason.detail !== 'string' || !reason.detail.trim()
    || !Array.isArray(reason.issues) || reason.issues.length === 0) return false;
  if (Object.hasOwn(reason, 'ancestor') && (reason.code !== 'UNVERIFIED' || reason.ancestor !== true)) return false;
  if (reason.code === 'BLOCKED_BY') {
    return reason.issues.every((entry) => typeof entry === 'string'
      && ((/^#[0-9]+$/.test(entry) && positive(Number(entry.slice(1)))) || httpUrl(entry)));
  }
  if (!reason.issues.every(positive)) return false;
  if (reason.code === 'ISSUE_CLOSED') return reason.issues.length === 1 && reason.issues[0] === issue;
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
    'schemaVersion', 'command', 'issue', 'gate', 'reasons', 'bypassed', 'warnings', 'blockers', 'checkedAt',
  ]) || value.schemaVersion !== 1 || !['gate', 'fetch', 'worktree'].includes(value.command)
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
