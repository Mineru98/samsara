// !!! SHARED MODULE — edit tools/shared/issue-phase-contract.mjs only !!!
// rebuild: node scripts/build-shared-modules.mjs
// verify : sh scripts/check-shared.sh
/**
 * Versioned machine-phase envelope and RFC 8785 JSON Canonicalization Scheme boundary.
 *
 * Source of truth: tools/shared/issue-phase-contract.mjs. Run scripts/build-shared-modules.mjs after changing it.
 * No runtime dependency beyond Node.js is used.
 */
// allow: SIZE_OK — the dependency-free JSON parser and its phase boundary ship as one vendored module.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TextDecoder } from 'node:util';

export const PHASE_API_VERSION = 'issue-phase/v1';
export const PHASE_CONTRACT_ID = 'issue-phase-api-v1';

export const PHASE_IDS = Object.freeze([
  'issue-start.intake', 'issue-start.fetch', 'issue-start.classify', 'issue-start.plan',
  'issue-start.worktree', 'issue-start.before', 'issue-start.implement', 'issue-start.commit',
  'issue-start.after', 'issue-start.publish-evidence', 'issue-start.comment',
  'issue-start.sync-base', 'issue-start.handback',
  'issue-end.context', 'issue-end.approval-evidence', 'issue-end.before-recapture',
  'issue-end.after-recapture', 'issue-end.report', 'issue-end.publish-evidence',
  'issue-end.sync-base', 'issue-end.comment', 'issue-end.review-approval', 'issue-end.pr',
  'issue-end.handback',
  'issue-merge.base-tree', 'issue-merge.inventory', 'issue-merge.map',
  'issue-merge.candidate', 'issue-merge.preflight-plan', 'issue-merge.resolve-review',
  'issue-merge.merge-verify', 'issue-merge.close-cleanup', 'issue-merge.handback',
]);

export const LEGAL_EXIT_CODES = Object.freeze({
  completed: 0,
  internalError: 1,
  invalidRequest: 2,
  held: 3,
});

export const EFFECT_CLASSIFICATIONS = Object.freeze([
  'local-idempotent',
  'remote-idempotent',
  'approval-required',
  'uncertain-non-idempotent',
]);

export const HANDBACK_RULES = Object.freeze({
  complete: Object.freeze({ resume: 'next', retry: 'never' }),
  held: Object.freeze({ resume: 'same', retry: 'reconcile' }),
  failed: Object.freeze({ resume: 'none', retry: 'never' }),
});

export class PhaseContractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PhaseContractError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new PhaseContractError(code, message);
};

const hasLoneSurrogate = (value) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
};

const decodeInput = (input) => {
  if (typeof input === 'string') return input;
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
    } catch {
      fail('INVALID_UTF8', 'JSON 입력이 올바른 UTF-8 이 아니다');
    }
  }
  fail('INVALID_INPUT', 'JSON 입력은 문자열이나 UTF-8 바이트여야 한다');
};

const MAX_JSON_DEPTH = 256;

class CanonicalJsonParser {
  constructor(text) {
    this.text = text;
    this.offset = 0;
    this.depth = 0;
  }

  parse() {
    if (this.text.charCodeAt(0) === 0xfeff) fail('JSON_BOM', 'JSON 입력에 BOM 이 있으면 안 된다');
    const value = this.value();
    if (this.offset !== this.text.length) fail('JSON_SYNTAX', `${this.offset} 바이트에 예상하지 못한 토큰이 있다`);
    return value;
  }

  value() {
    const token = this.text[this.offset];
    if (token === '"') return this.string();
    if (token === '{' || token === '[') {
      this.depth += 1;
      if (this.depth > MAX_JSON_DEPTH) fail('JSON_TOO_DEEP', `${this.offset} 바이트에서 중첩이 ${MAX_JSON_DEPTH} 단계를 넘는다`);
      const value = token === '{' ? this.object() : this.array();
      this.depth -= 1;
      return value;
    }
    if (token === 't') return this.literal('true', true);
    if (token === 'f') return this.literal('false', false);
    if (token === 'n') return this.literal('null', null);
    return this.number();
  }

  literal(source, value) {
    if (!this.text.startsWith(source, this.offset)) fail('JSON_SYNTAX', `${this.offset} 바이트의 리터럴이 잘못됐다`);
    this.offset += source.length;
    return value;
  }

  string() {
    const start = this.offset;
    this.offset += 1;
    while (this.offset < this.text.length) {
      const code = this.text.charCodeAt(this.offset);
      if (code === 0x22) {
        this.offset += 1;
        let value;
        try {
          value = JSON.parse(this.text.slice(start, this.offset));
        } catch {
          fail('JSON_STRING', `${start} 바이트의 문자열이 잘못됐다`);
        }
        if (hasLoneSurrogate(value)) fail('INVALID_UNICODE', `${start} 바이트에 짝 없는 surrogate 가 있다`);
        return value;
      }
      if (code < 0x20) fail('JSON_STRING', `${this.offset} 바이트에 escape 하지 않은 제어 문자가 있다`);
      if (code === 0x5c) {
        this.offset += 1;
        const escaped = this.text[this.offset];
        if (escaped === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(this.text.slice(this.offset + 1, this.offset + 5))) {
            fail('JSON_STRING', `${this.offset} 바이트의 Unicode escape 가 잘못됐다`);
          }
          this.offset += 5;
          continue;
        }
        if (!'"\\/bfnrt'.includes(escaped ?? '')) fail('JSON_STRING', `${this.offset} 바이트의 escape 가 잘못됐다`);
      }
      this.offset += 1;
    }
    fail('JSON_STRING', `${start} 바이트에서 시작한 문자열이 닫히지 않았다`);
  }

  number() {
    const rest = this.text.slice(this.offset);
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (!match) fail('JSON_SYNTAX', `${this.offset} 바이트의 값이 잘못됐다`);
    const source = match[0];
    const value = Number(source);
    if (!Number.isFinite(value) || JSON.stringify(value) !== source) {
      fail('NON_CANONICAL_NUMBER', `${this.offset} 바이트의 숫자가 정규 IEEE 754 형태가 아니다`);
    }
    this.offset += source.length;
    return value;
  }

  array() {
    this.offset += 1;
    const values = [];
    if (this.text[this.offset] === ']') {
      this.offset += 1;
      return values;
    }
    while (true) {
      values.push(this.value());
      const token = this.text[this.offset];
      this.offset += 1;
      if (token === ']') return values;
      if (token !== ',') fail('JSON_SYNTAX', `${this.offset - 1} 바이트에 쉼표가 있어야 한다`);
    }
  }

  object() {
    this.offset += 1;
    const entries = [];
    const names = new Set();
    if (this.text[this.offset] === '}') {
      this.offset += 1;
      return {};
    }
    while (true) {
      if (this.text[this.offset] !== '"') fail('JSON_SYNTAX', `${this.offset} 바이트에 속성 이름이 있어야 한다`);
      const name = this.string();
      if (names.has(name)) fail('DUPLICATE_PROPERTY', `속성이 중복됐다: ${JSON.stringify(name)}`);
      names.add(name);
      if (this.text[this.offset] !== ':') fail('JSON_SYNTAX', `${this.offset} 바이트에 콜론이 있어야 한다`);
      this.offset += 1;
      entries.push([name, this.value()]);
      const token = this.text[this.offset];
      this.offset += 1;
      if (token === '}') return Object.fromEntries(entries);
      if (token !== ',') fail('JSON_SYNTAX', `${this.offset - 1} 바이트에 쉼표가 있어야 한다`);
    }
  }
}

const serialize = (value, ancestors) => {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) fail('INVALID_UNICODE', '문자열에 짝 없는 surrogate 가 있다');
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('INVALID_NUMBER', '숫자는 유한해야 한다');
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') fail('UNSUPPORTED_VALUE', `지원하지 않는 JSON 값 종류다: ${typeof value}`);
  if (ancestors.has(value)) fail('CYCLIC_VALUE', 'JSON 값에 순환이 있으면 안 된다');
  ancestors.add(value);
  let output;
  if (Array.isArray(value)) {
    let dense = Object.keys(value).length === value.length;
    for (let index = 0; dense && index < value.length; index += 1) {
      dense = Object.hasOwn(value, index);
    }
    if (!dense) {
      fail('UNSUPPORTED_VALUE', '배열은 빈 칸과 이름 붙은 속성이 없어야 한다');
    }
    output = `[${value.map((entry) => serialize(entry, ancestors)).join(',')}]`;
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail('UNSUPPORTED_VALUE', '평범한 JSON 객체만 정규화할 수 있다');
    }
    const names = Object.keys(value).sort();
    output = `{${names.map((name) => {
      if (hasLoneSurrogate(name)) fail('INVALID_UNICODE', '속성 이름에 짝 없는 surrogate 가 있다');
      return `${JSON.stringify(name)}:${serialize(value[name], ancestors)}`;
    }).join(',')}}`;
  }
  ancestors.delete(value);
  return output;
};

export function canonicalJsonBytes(value) {
  return Buffer.from(serialize(value, new Set()), 'utf8');
}

export function canonicalJsonSha256(value) {
  return createHash('sha256').update(canonicalJsonBytes(value)).digest('hex');
}

export function phaseApprovalId({
  checkpoint,
  effect,
  immutableState,
  namespace,
}) {
  if (typeof namespace !== 'string' || namespace.length === 0) {
    fail('INVALID_APPROVAL', '승인 namespace 는 빈 문자열이 아니어야 한다');
  }
  return `${namespace}:${effect.type}:${canonicalJsonSha256({
    checkpoint,
    effect,
    immutableState,
    namespace,
  })}`;
}

export function parseCanonicalJson(input) {
  const text = decodeInput(input);
  const value = new CanonicalJsonParser(text).parse();
  if (!canonicalJsonBytes(value).equals(Buffer.from(text, 'utf8'))) {
    fail('NON_CANONICAL_JSON', 'JSON 입력이 RFC 8785 정규 바이트열이 아니다');
  }
  return value;
}

const READ_FAILURES = {
  ENOENT: '--request 파일이 없다',
  EISDIR: '--request 경로가 파일이 아니라 폴더다',
  EACCES: '--request 파일을 읽을 권한이 없다',
  EPERM: '--request 파일을 읽을 권한이 없다',
};

/** phase --request 파일을 읽어 정규 JSON 으로 푼다. 읽기 실패는 Node 원문 대신 REQUEST_UNREADABLE 로 알린다. */
export function readPhaseRequest(requestPath) {
  let bytes;
  try {
    bytes = readFileSync(requestPath);
  } catch (error) {
    fail('REQUEST_UNREADABLE', `${READ_FAILURES[error?.code] ?? '--request 파일을 읽지 못했다'}: ${requestPath}`);
  }
  return parseCanonicalJson(bytes);
}

/** JSON 으로 읽은 일반 객체인가. 배열과 클래스 인스턴스는 아니다. */
export const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** keys 를 빠짐없이, 그 밖의 키 없이 가진 일반 객체인가. */
export function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...keys].sort();
  return actual.length === wanted.length && actual.every((name, index) => name === wanted[index]);
}

/**
 * hasExactKeys 가 아니면 report(code, message) 를 부른다. report 는 반드시 던진다.
 * 요청 검증마다 던지는 오류 종류가 달라 report 와 객체가 아닐 때의 코드를 받는다. 메시지 형식은 같다.
 */
export function exactKeys(value, keys, label, { report = fail, notObjectCode = 'INVALID_ENVELOPE' } = {}) {
  if (!isRecord(value)) report(notObjectCode, `${label} 는 객체여야 한다`);
  if (!hasExactKeys(value, keys)) report('UNKNOWN_PROPERTY', `${label} 의 키는 정확히 ${[...keys].sort().join(', ')} 여야 한다`);
}

const nonEmptyString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0) fail('INVALID_ENVELOPE', `${label} 는 빈 문자열이 아니어야 한다`);
};

export function validatePhaseEnvelope(envelope) {
  exactKeys(envelope, [
    'apiVersion', 'contractId', 'phaseId', 'checkpoint', 'ok', 'data', 'observedFacts',
    'proposedEffect', 'handback', 'error',
  ], 'envelope');
  if (envelope.apiVersion !== PHASE_API_VERSION) fail('API_VERSION', `지원하지 않는 apiVersion 이다: ${envelope.apiVersion}`);
  if (envelope.contractId !== PHASE_CONTRACT_ID) fail('CONTRACT_ID', `지원하지 않는 contractId 다: ${envelope.contractId}`);
  if (!PHASE_IDS.includes(envelope.phaseId)) fail('PHASE_ID', `모르는 phaseId 다: ${envelope.phaseId}`);
  if (typeof envelope.ok !== 'boolean') fail('INVALID_ENVELOPE', 'ok 는 true 나 false 여야 한다');
  if (!isRecord(envelope.data)) fail('INVALID_ENVELOPE', 'data 는 객체여야 한다');
  canonicalJsonBytes(envelope.data);

  exactKeys(envelope.checkpoint, ['id', 'owner', 'attempt'], 'checkpoint');
  nonEmptyString(envelope.checkpoint.id, 'checkpoint.id');
  const owner = envelope.phaseId.split('.')[0];
  if (envelope.checkpoint.owner !== owner) fail('CHECKPOINT_OWNER', `checkpoint.owner 는 ${owner} 여야 한다: ${envelope.checkpoint.owner}`);
  if (!Number.isSafeInteger(envelope.checkpoint.attempt) || envelope.checkpoint.attempt < 1) {
    fail('INVALID_ENVELOPE', 'checkpoint.attempt 는 1 이상의 정수여야 한다');
  }

  if (!Array.isArray(envelope.observedFacts)) fail('INVALID_ENVELOPE', 'observedFacts 는 배열이어야 한다');
  for (const fact of envelope.observedFacts) {
    exactKeys(fact, ['kind', 'value'], 'observedFact');
    nonEmptyString(fact.kind, 'observedFact.kind');
    canonicalJsonBytes(fact.value);
  }

  if (envelope.proposedEffect !== null) {
    exactKeys(envelope.proposedEffect, ['approvalId', 'classification', 'request', 'type'], 'proposedEffect');
    if (!EFFECT_CLASSIFICATIONS.includes(envelope.proposedEffect.classification)) {
      fail('EFFECT_CLASSIFICATION', '모르는 effect 분류다');
    }
    nonEmptyString(envelope.proposedEffect.type, 'proposedEffect.type');
    if (envelope.proposedEffect.approvalId !== null) {
      nonEmptyString(envelope.proposedEffect.approvalId, 'proposedEffect.approvalId');
    }
    if (envelope.proposedEffect.classification === 'approval-required'
      && envelope.proposedEffect.approvalId === null) {
      fail('EFFECT_APPROVAL', 'approval-required effect 에는 approvalId 가 필요하다');
    }
    if (!isRecord(envelope.proposedEffect.request)) fail('INVALID_ENVELOPE', 'proposedEffect.request 는 객체여야 한다');
    canonicalJsonBytes(envelope.proposedEffect.request);
    if (envelope.handback?.disposition !== 'held') {
      fail('EFFECT_HANDBACK', 'effect 를 제안하면 handback 이 held 여야 한다');
    }
  }

  exactKeys(envelope.handback, ['disposition', 'resume', 'retry'], 'handback');
  const rule = HANDBACK_RULES[envelope.handback.disposition];
  if (rule === undefined
    || envelope.handback.resume !== rule.resume
    || envelope.handback.retry !== rule.retry) {
    fail('HANDBACK_RULE', 'disposition·resume·retry 조합이 허용되지 않는다');
  }

  if (envelope.ok) {
    if (envelope.error !== null || envelope.handback.disposition === 'failed') {
      fail('RESULT_INVARIANT', '성공 envelope 에는 error 나 failed handback 이 있으면 안 된다');
    }
  } else {
    if (envelope.proposedEffect !== null) fail('ZERO_EFFECT_FAILURE', '실패 envelope 는 effect 를 제안할 수 없다');
    if (envelope.handback.disposition !== 'failed') fail('RESULT_INVARIANT', '실패 envelope 의 handback 은 failed 여야 한다');
    exactKeys(envelope.error, ['code', 'message', 'retryable'], 'error');
    nonEmptyString(envelope.error.code, 'error.code');
    nonEmptyString(envelope.error.message, 'error.message');
    if (typeof envelope.error.retryable !== 'boolean') fail('INVALID_ENVELOPE', 'error.retryable 은 true 나 false 여야 한다');
  }
  return envelope;
}
