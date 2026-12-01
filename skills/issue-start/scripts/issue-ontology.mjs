import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// skills/<skill>/scripts/ sits three levels below the plugin root that ships tools/issue-ontology.
const islandRoot = process.env.ISSUE_ONTOLOGY_ROOT
  ? path.resolve(process.env.ISSUE_ONTOLOGY_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tools', 'issue-ontology');
const entry = path.join(islandRoot, 'validate.mjs');
let ontology = null;
let loadError = null;
if (existsSync(entry)) {
  try {
    ontology = await import(pathToFileURL(entry).href);
  } catch (error) {
    loadError = error;
  }
}

export function ontologyStatus() {
  if (!ontology) {
    return { state: 'missing', available: false, reason: loadError?.message ?? 'island missing: ' + islandRoot };
  }
  return { state: 'available', available: true, reason: null };
}

const UNMET_FACTS = {
  gitRepo: ['git 저장소 안이 아닙니다.', '저장소 폴더에서 다시 실행합니다.'],
  trackerAuth: ['트래커 인증이 없습니다.', 'gh auth login(Jira 면 토큰 환경 변수)을 마친 뒤 다시 실행합니다.'],
  issueExists: ['연결된 이슈를 찾지 못했습니다.', '이슈 번호나 브랜치 이름(<prefix>/<번호>-<slug>)을 확인합니다.'],
  trackerStateOpen: ['이슈가 열려 있지 않습니다.', '이슈를 다시 열거나 열린 이슈 번호로 실행합니다.'],
  ready: [
    '선행 이슈가 아직 끝나지 않았습니다.',
    '선행 이슈를 닫거나 status:close 로 옮긴 뒤 다시 실행합니다. 병행 착수가 맞으면 --allow-pending-predecessors 를 붙입니다.',
  ],
  evidenceComplete: [
    '증거가 아직 완성되지 않았습니다.',
    'issue-start 9~11단계(after 캡처, 증거 커밋, 이슈 리포트)를 끝낸 뒤 다시 실행합니다.',
  ],
};

function unmetFact(error) {
  if (error.keyword === 'required') return /'([^']+)'/.exec(error.message)?.[1];
  return error.instancePath?.split('/').pop();
}

/** 스키마 오류를 사람이 읽을 원인과 다음 행동으로 바꾼다. 표에 없는 오류는 원문만 남는다. */
function explain(errors, raw) {
  const lines = [...new Set(errors.map(unmetFact))]
    .filter((fact) => Object.hasOwn(UNMET_FACTS, fact))
    .map((fact) => `${UNMET_FACTS[fact][0]}\n  다음 행동: ${UNMET_FACTS[fact][1]}`);
  return lines.length ? `${lines.join('\n')}\n  (검증 원문: ${raw})` : raw;
}

function blocked(document, reason) {
  const error = '온톨로지 검증기를 쓸 수 없어 막았습니다: ' + reason;
  return { ok: false, document, error, errors: [] };
}

export function gateAction(actionOrDocument, observed, options = {}) {
  const document = typeof actionOrDocument === 'string'
    ? { action: actionOrDocument, observed }
    : actionOrDocument;
  const status = ontologyStatus();
  if (!status.available) return blocked(document, status.reason);
  try {
    ontology.assertAction(document.action, document, { ...options, root: islandRoot });
    return { ok: true, document };
  } catch (error) {
    if (error?.code === 'ONTOLOGY_UNAVAILABLE') return blocked(document, error.message);
    const errors = error?.errors ?? [];
    return {
      ok: false,
      document,
      error: explain(errors, error instanceof Error ? error.message : String(error)),
      errors,
    };
  }
}
