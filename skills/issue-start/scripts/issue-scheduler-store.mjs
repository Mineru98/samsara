/**
 * scheduler 저장 파일(<git common dir>/samsara/scheduler/<base 해시>.json)의 판정 규칙.
 * 쓰는 쪽(issue-merge schedule·mark·hold·release)과 읽는 쪽(issue-start queue·doctor·overview)이
 * 같은 파일을 다르게 판정하지 않도록 한 곳에 둔다.
 */
import { createHash } from 'node:crypto';

export const SCHEMA_VERSION = 1;

/** issue-merge-scheduler.mjs 의 TRANSITIONS 키와 같다. 테스트가 대조한다. */
export const SCHEDULER_STATUSES = Object.freeze(['discovered', 'waiting', 'blocked', 'ready', 'analyzing', 'preflight', 'resolving',
  'reviewing', 'awaiting-approval', 'merging', 'verifying', 'recovery-required', 'completed', 'failed', 'cancelled']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function storeFileName(base) {
  return `${createHash('sha256').update(base).digest('hex').slice(0, 16)}.json`;
}

/** 사유에 싣는 받은 값. 길면 줄인다. 값이 없을(null·undefined) 때는 부르지 않고 "없음" 으로 쓴다. */
function shown(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

/** 파일 전체를 쓸 수 없으면 { code, detail }, 쓸 수 있으면 null. fileName 은 실제 파일 이름이다. */
export function storeProblem(store, { fileName, repositoryId }) {
  if (store?.schemaVersion !== SCHEMA_VERSION) {
    const version = store?.schemaVersion;
    return { code: 'SCHEDULER_UNSUPPORTED_SCHEMA',
      detail: version == null ? `schemaVersion 없음 (지원: ${SCHEMA_VERSION})` : `schemaVersion ${shown(version)} 는 지원하지 않는다 (지원: ${SCHEMA_VERSION})` };
  }
  if (!isRecord(store.entries)) return { code: 'SCHEDULER_CORRUPT', detail: 'entries 가 객체가 아니다' };
  if (typeof store.baseBranch !== 'string' || storeFileName(store.baseBranch) !== fileName || store.repositoryId !== repositoryId) {
    return { code: 'SCHEDULER_CORRUPT', detail: '다른 저장소·base 의 파일' };
  }
  return null;
}

const positiveInteger = (value) => Number.isInteger(value) && value > 0;
/** scheduler 가 쓰는 toISOString() 형식만. schedule 은 이 값을 새 조회 시각과 문자열로 비교하므로 형식이 다르거나 미래면 그 항목을 영영 건너뛴다. */
const observedTime = (value) => value == null
  || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Date.parse(value) <= Date.now());

/**
 * issue-merge scheduler 가 계산·잠금·전개에 쓰는 항목 필드와 그 모양. 하나라도 어긋나면 그 항목은 쓸 수 없다.
 * 나머지 필드는 읽기 전에 다시 쓰이거나 출력에만 쓰인다. status 는 허용값 목록으로 따로 본다.
 */
const ENTRY_FIELDS = [
  ['prNumber', positiveInteger, '양의 정수'],
  ['issueId', positiveInteger, '양의 정수'],
  ['retryCount', (v) => Number.isInteger(v) && v >= 0, '0 이상의 정수'],
  ['history', Array.isArray, '배열'],
  ['settledOperations', Array.isArray, '배열'],
  // 아직 관측하지 않은 항목은 비어 있다.
  ['observedAt', observedTime, '비었거나 지나간 ISO 시각'],
];

/**
 * 항목 하나를 쓸 수 없으면 사유, 쓸 수 있으면 null. 사유가 있는 항목이 하나라도 있으면 파일은 SCHEDULER_CORRUPT 다.
 * key 는 entries 의 키다. schedule 은 키(PR 번호)로 항목을 찾는다.
 */
export function entryProblem(key, entry) {
  if (!isRecord(entry)) return '값이 객체가 아니다';
  if (!SCHEDULER_STATUSES.includes(entry.status)) {
    const allowed = `(가능: ${SCHEDULER_STATUSES.join('|')})`;
    return entry.status == null ? `status 없음 ${allowed}` : `status ${shown(entry.status)} 는 허용되지 않는다 ${allowed}`;
  }
  for (const [field, ok, expected] of ENTRY_FIELDS) {
    if (ok(entry[field])) continue;
    return entry[field] == null ? `${field} 없음 (필요: ${expected})` : `${field} 값이 맞지 않는다 (받은 값: ${shown(entry[field])}, 필요: ${expected})`;
  }
  if (String(entry.prNumber) !== key) return `prNumber ${entry.prNumber} 가 항목 키 ${shown(key)} 와 다르다`;
  return null;
}
