/**
 * issue-merge-guard.mjs — merge·close·cleanup·해소 push 의 실행 시점 guard 와 승인 레코드 (#206, ADR-008).
 *
 * phase 는 판정만 한다. 실행 명령을 직접 불러도 같은 판정을 실행 직전의 최신 상태로 다시 계산한다.
 * 순서는 승인 레코드 확인 → lock → 최신 상태 재검증 → Journal → 실행 → postcondition → Journal 종료다.
 * 승인을 기다리는 동안에는 lock 을 잡지 않는다. 레코드는 승인이 끝난 뒤에만 생긴다.
 *
 *   approve --operation pr-merge --batch-file <f>                     MERGE-BATCH 줄로 merge 승인을 기록
 *     --flow  사람의 답 대신 issue-start 가 남긴 진행 범위(--until·flow.until)를 근거로 기록. merge 를 포함한 이슈의 PR 만 받는다
 *   approve --operation worktree-cleanup --worktree <p> [--branch <b>] cleanup 승인을 기록
 *   approve --operation conflict-push --worktree <p> --critic proceed  충돌 해소 push 승인을 기록
 *
 * 승인 레코드  <git-common-dir>/samsara/approvals/<id>.json   approve 가 쓰고 실행 명령이 읽는다
 * 서명 키      <git-common-dir>/samsara/approval.key          HMAC-SHA256, 32바이트(hex 64자). 손으로 만든 JSON 을 거른다
 * 두 경로와 samsara/ 가 symlink·다른 종류·다른 사용자 소유이거나 키가 32바이트가 아니면 승인을 기록하지도 인정하지도 않는다.
 *
 * 신뢰 경계: 키는 같은 OS 사용자면 읽을 수 있다. MAC 은 레코드가 approve 를 거쳐 만들어졌고 이후 고쳐지지
 * 않았다는 것만 보장한다. 사람이 실제로 승인했는지는 증명하지 못한다. 그 보장은 서버 측 보호의 몫이다.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { currentBranch, fail, git, inferIssue, resolveSetting, run } from './issue-common.mjs';
import { redact } from './issue-redact.mjs';
import { beginOperation, transition } from './issue-journal.mjs';
import { repoIdentity, repositoryId, withLocks, writeFileAtomic, writeTempFile } from './issue-lock.mjs';
import { revalidateFor, reviewState } from './issue-history.mjs';
import { ciGate, readNoCi } from './issue-merge-ci.mjs';
import { codexGuard } from './issue-merge-codex-guard.mjs';
import { codexExpected, withResolverHandoff } from './issue-merge-resolver.mjs';
import { staleMergeCode, triggerIssues } from './issue-merge-phase.mjs';
import { LEGAL_EXIT_CODES, canonicalJsonBytes, canonicalJsonSha256, hasExactKeys, phaseApprovalId } from './issue-phase-contract.mjs';
import { flowReaches, readFailureReason, readFlowRecord } from './issue-settings.mjs';
import { gitHost } from './issue-tracker.mjs';
import { nativeGitProvider, providerFor, selectProvider } from './worktree-provider.mjs';

const SCHEMA_VERSION = 1;
const POLICY_VERSION = 1;
const APPROVAL_TTL_MS = 12 * 60 * 60 * 1000;
const RECORD_KEYS = [
  'schemaVersion', 'approvalId', 'repositoryId', 'effect', 'allowedOperations', 'targets',
  'approvedBy', 'approvalChannel', 'approvedAt', 'expiresAt', 'policyVersion', 'mac',
];

/**
 * 승인 종류별로 허가하는 실행 작업과 대상 필드. effectType 은 phase proposedEffect.type 과 같은 이름이다.
 * merge 승인은 그 PR 이 merge 된 뒤의 이슈 close 까지 허가한다. 지금 흐름이 close 를 따로 묻지 않기 때문이다.
 */
const APPROVALS = {
  'pr-merge': {
    effectType: 'pr-merge',
    allows: ['pr-merge', 'issue-close'],
    target: [
      'pr', 'issue', 'branch', 'baseBranch', 'expectedHeadSha', 'expectedBaseSha', 'expectedPrBodyDigest',
      'expectedChecksDigest', 'checkNames', 'ci', 'preflight', 'critic',
    ],
  },
  'conflict-push': {
    effectType: 'conflict-resolution-push',
    allows: ['conflict-push'],
    target: ['worktree', 'branch', 'expectedHeadSha', 'expectedMergeHead', 'expectedDiffDigest', 'critic'],
  },
  'worktree-cleanup': {
    effectType: 'closed-issue-worktree-cleanup',
    allows: ['worktree-cleanup'],
    target: ['worktree', 'branch', 'expectedHeadSha', 'expectedStateDigest'],
  },
};
const APPROVAL_BY_EFFECT = Object.fromEntries(Object.values(APPROVALS).map((spec) => [spec.effectType, spec]));

const HINT = {
  MERGE_APPROVAL_REQUIRED: '이 PR 과 head 를 허가하는 승인 레코드가 없다. 사용자 승인을 받은 뒤 approve --operation pr-merge --batch-file <MERGE-BATCH 파일> 로 기록한다.',
  CLOSE_APPROVAL_REQUIRED: '이 이슈를 허가하는 merge 승인 레코드가 없다(만료 12시간 포함). close 는 승인받아 merge 한 PR 의 이슈만 닫는다. 만료됐으면 통합 검증 결과를 보여 주고 close 를 다시 승인받아 같은 MERGE-BATCH 줄로 approve 한다.',
  CLEANUP_APPROVAL_REQUIRED: 'cleanup --dry-run 이 auto 가 아니다. askReasons 를 사용자에게 묻고 승인받은 뒤 approve --operation worktree-cleanup 으로 기록한다.',
  CLEANUP_RECOVERY_REQUIRED: '이 워크트리의 정리가 중간에 멈춘 기록이 있다. recovery 의 분류가 partially-executed 면 같은 --worktree·--branch 에 --recover 를 붙여 브랜치 정리를 이어서 하고, 그 밖이면 reasons 대로 실제 상태를 정리한 뒤 다시 실행한다.',
  CLEANUP_APPROVAL_MISMATCH: '승인한 뒤 워크트리의 브랜치·HEAD·미커밋 변경·잠금 상태가 바뀌었다. 다시 dry-run 하고 승인받는다.',
  CLEANUP_TARGET_INVALID: '이 경로는 지울 수 있는 워크트리가 아니다. blockers 를 보고하고 경로를 확인한다. 승인으로 넘길 수 없다.',
  CLEANUP_FORCE_REQUIRED: '승인한 워크트리에 미커밋 변경이나 잠금이 있다. 승인한 그대로 버리려면 --force 를 붙여 다시 실행한다.',
  CLEANUP_FORCE_UNSUPPORTED: 'Worktrunk Provider 는 미커밋 변경·잠금이 있는 워크트리를 강제로 지우지 않는다. 변경을 커밋하거나 git.provider 를 native 로 적고 다시 승인받는다. git.provider 가 없으면 Worktrunk 가 설치된 장비에서는 Worktrunk 가 지운다.',
  CLEANUP_PROVIDER_HOLD: 'git.provider 로 고른 Provider 를 쓸 수 없어 아무것도 지우지 않았다. reason 을 보고한다. Worktrunk 를 설치·갱신하거나 git.provider 를 auto·native 로 둔다.',
  STALE_BASE: 'base 가 바뀌었고 새 base 로 preflight 를 다시 계산하지 못했다. preflight 를 다시 돌린다.',
  PREFLIGHT_NOT_CLEAN: '최신 base 와 합치면 충돌한다. preflight·resolve 로 해소하고 그 PR 승인을 다시 받는다.',
  STALE_CHECKS: '승인할 때 있던 check 가 하나 이상 사라졌다. 필수 check 정책을 확인하고 다시 승인받는다.',
  CONFLICT_PUSH_APPROVAL_REQUIRED: '이 워크트리의 지금 해소 내용을 허가하는 push 승인이 없다. critic PASS 와 승인 뒤 approve --operation conflict-push --worktree <경로> --critic proceed 로 기록한다. 해소 내용을 바꿨으면 critic 부터 다시 받는다.',
  CI_NOT_SUCCESSFUL: 'CI 가 성공 또는 check 없음(merge.noCi)이 아니다. 조회 실패도 여기에 들어간다.',
  CRITIC_BLOCK: 'critic 판정이 proceed 가 아니다.',
  AUTO_CLOSE_TRIGGER_REMAINS: 'merge 하면 GitHub 이 이슈를 닫을 문구나 연결이 있다. triggerSources 의 출처(title·body·commits·linked)를 고친 뒤 다시 실행한다. 커밋 메시지를 고쳤으면 head 가 바뀌므로 다시 승인받는다.',
  PR_NOT_OPEN: 'PR 이 merge 되지 않은 채 닫혀 있다. merge 하지 않는다.',
  MERGE_QUEUED: 'GitHub merge queue 에 들어갔고 아직 merge 되지 않았다. queue 가 끝난 뒤 같은 merge 명령을 다시 실행하면 merge commit 을 확인한다.',
  APPROVAL_STORE_INVALID: '승인 저장소(<git-common-dir>/samsara 의 approvals/·approval.key)를 믿을 수 없어 승인을 기록하지 않았다. detail 의 경로가 symlink·다른 사용자 소유면 실제 디렉터리·파일로 되돌린 뒤 다시 승인받는다. approval.key 가 hex 64자가 아니면 그 키로 검증되는 레코드가 이미 없으니, 그 파일만 지우고 다시 approve 하면 새 키를 만든다. 형식이 맞는 키는 지우지 않는다. 지우면 그 키로 서명한 승인이 모두 무효가 된다.',
  JOURNAL_UNSAFE_PATH: 'samsara·journal 폴더가 symlink 거나 다른 사용자 소유라 Journal 을 쓰지 않았다. 아무것도 실행하지 않았다. detail 의 경로를 실제 디렉터리로 되돌리거나 지운 뒤 다시 실행한다.',
  JOURNAL_PERMISSION_DENIED: 'samsara·journal 폴더나 기록 파일 권한이 없어 Journal 을 쓰지 않았다. 아무것도 실행하지 않았다. detail 의 경로 권한을 되돌린 뒤 다시 실행한다.',
  LOCK_UNSAFE_PATH: 'lock 경로를 쓸 수 없어(symlink·링크 루프·다른 사용자 소유·디렉터리 아님·권한 없음) lock 을 잡지 않았다. 아무것도 실행하지 않았다. detail 의 사유와 조치대로 고친 뒤 다시 실행한다.',
  LOCK_TIMEOUT: '다른 실행이 같은 lock 을 쥐고 있어 기다리다 멈췄다. 아무것도 실행하지 않았다. issue-start locks 로 소유자를 확인하고 그 실행이 끝난 뒤 다시 실행한다.',
  LOCK_OWNER_UNKNOWN: 'lock 소유자를 확인할 수 없어 회수하지 않았다. 아무것도 실행하지 않았다. detail 의 안내대로 소유 프로세스를 확인한 뒤 다시 실행한다.',
  STALE_HEAD: '승인한 head 와 지금 PR head 가 다르다. 새 head 로 다시 검사하고 승인받는다.',
  STALE_BASE_BRANCH: '승인한 뒤 PR 의 base 브랜치가 바뀌었다. 새 base 로 다시 검사하고 승인받는다.',
  MERGE_RECORD_MISSING: '이 PR 의 merge 를 issue-merge merge 로 하지 않아 Journal 에 merge 기록이 없다. 통합 검증 실패를 이번 회차에 묶을 수 없으니 기록하지 않았다. 이슈를 닫지 말고 실패를 이슈 코멘트로 남긴다.',
  INTEGRATION_NOT_VERIFIED: '이번 merge 뒤의 close 기록이 통합 검증 실패다. 복구한 뒤 통합 검증을 다시 통과시키고 close --issue <n> --integration passed 로 닫는다.',
  JOURNAL_UNREADABLE: 'Journal 에 읽지 못한 기록이 있어 이번 merge 뒤 통합 검증 실패가 있었는지 판정할 수 없다. unreadable 의 파일을 확인하고, 통합 검증을 통과했으면 close --issue <n> --integration passed 로 닫는다.',
  MERGE_NOT_OBSERVED: 'PR 이 merge 된 것을 확인하지 못했다. merge 결과를 확인한 뒤 다시 실행한다.',
  PR_STATE_UNAVAILABLE: 'PR 상태를 조회하지 못했다. 모르는 상태를 통과로 보지 않는다.',
  REVIEW_INCOMPLETE: '검토한 파일이 없는 review.json 이다. issue-review 를 다시 돌려 올린 뒤 다시 승인받는다.',
  REVIEW_MISSING: 'PR head 에 이 이슈의 review.json 이 없다. issue-review 를 돌려 증거 커밋으로 올린 뒤 다시 승인받는다.',
  REVIEW_STALE: '리뷰한 커밋 뒤에 리뷰하지 않은 코드 변경이 있다(review.changes). issue-review 를 다시 돌려 올린 뒤 다시 승인받는다. critic 이 승인한 충돌 해소 merge 커밋은 여기에 들지 않지만, 그 conflict-push 승인이 만료(12시간)됐거나 다른 clone 에서 기록됐으면 리뷰를 다시 돌려야 한다. merge 커밋 뒤 critic 요구로 만든 보정 커밋은 코드 변경이라 리뷰를 다시 돌린다.',
  REVIEW_UNKNOWN: 'review.json 을 읽지 못했거나 리뷰한 커밋을 찾지 못했다. 모르는 리뷰를 통과로 보지 않는다.',
};

/** 실행하지 않고 멈춘다. phase 의 held 와 같은 exit 3 이다. */
export function hold(holdCode, fields = {}) {
  console.log(JSON.stringify({ held: true, holdCode, hint: HINT[holdCode] ?? null, ...fields }, null, 2));
  process.exit(LEGAL_EXIT_CODES.held);
}

/* ------------------------------------------------------------- 승인 저장소 */

function samsaraDir(root) {
  return path.join(repoIdentity(root), 'samsara');
}

const KEY_HEX = /^[0-9a-f]{64}$/;

/**
 * 승인 저장소를 믿으면 안 되는 이유. 믿을 수 있으면 null.
 * symlink 를 따라가면 레코드가 저장소 밖에 쓰이고, 짧은 키는 누구나 같은 MAC 을 만든다(빈 키 HMAC).
 */
function approvalStoreProblem(root) {
  const dir = samsaraDir(root);
  const entries = [[dir, 'directory'], [path.join(dir, 'approvals'), 'directory'], [path.join(dir, 'approval.key'), 'file']];
  for (const [file, kind] of entries) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !(kind === 'file' ? stat.isFile() : stat.isDirectory())) return `${kind} 가 아니거나 symlink 다: ${file}`;
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return `다른 사용자 소유다: ${file}`;
    if (kind === 'file' && !KEY_HEX.test(fs.readFileSync(file, 'utf8').trim())) return `서명 키가 32바이트(hex 64자)가 아니다: ${file}`;
  }
  return null;
}

/**
 * 서명 키. approvalStoreProblem 이 null 일 때만 부른다. 없으면 create 일 때 만들고, 아니면 null 이다.
 * 키는 임시 파일에 다 쓴 뒤 link 로 붙인다. 동시에 처음 approve 하는 다른 프로세스가 내용이 빈 키를 읽지 않고, 먼저 붙은 키를 덮지 않는다.
 */
function signingKey(root, { create }) {
  const file = path.join(samsaraDir(root), 'approval.key');
  if (!fs.existsSync(file)) {
    if (!create) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = writeTempFile(file, randomBytes(32).toString('hex'));
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  const text = fs.readFileSync(file, 'utf8').trim();
  return KEY_HEX.test(text) ? Buffer.from(text, 'hex') : null;
}

const sign = (key, body) => createHmac('sha256', key).update(canonicalJsonBytes(body)).digest('hex');

function writeRecord(root, record) {
  const dir = path.join(samsaraDir(root), 'approvals');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${record.approvalId.split(':').at(-1)}.json`);
  writeFileAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

function readRecords(root) {
  const dir = path.join(samsaraDir(root), 'approvals');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => {
    try {
      return { file: name, record: JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) };
    } catch {
      return { file: name, record: null };
    }
  });
}

/** 레코드를 쓸 수 없는 이유. 쓸 수 있으면 null. */
function recordDefect(record, key, repoId, now) {
  if (!hasExactKeys(record, RECORD_KEYS) || record.schemaVersion !== SCHEMA_VERSION) return 'malformed';
  const spec = APPROVAL_BY_EFFECT[record.effect?.type];
  if (!spec || !Array.isArray(record.targets) || !record.targets.every((t) => hasExactKeys(t, spec.target))) return 'malformed';
  if (typeof record.mac !== 'string' || !/^[0-9a-f]{64}$/.test(record.mac) || !key) return 'signature-invalid';
  const { mac, ...body } = record;
  if (!timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(sign(key, body), 'hex'))) return 'signature-invalid';
  if (record.repositoryId !== repoId) return 'other-repository';
  if (!(Date.parse(record.expiresAt) > now)) return 'expired';
  return null;
}

/**
 * operation 을 허가하는 대상 하나를 찾는다. match(target) 는 맞으면 true, 아니면 거부 사유 문자열을 돌려준다.
 * 거부한 레코드는 사유와 함께 돌려줘서 호출부가 "왜 승인이 없는지" 를 보고할 수 있게 한다.
 */
export function findApproval(root, operation, match) {
  const storeProblem = approvalStoreProblem(root);
  if (storeProblem) return { record: null, target: null, rejected: [{ file: null, reason: `approval-store-invalid: ${storeProblem}` }] };
  const key = signingKey(root, { create: false });
  const repoId = repositoryId(repoIdentity(root));
  const now = Date.now();
  const rejected = [];
  let found = null;
  for (const { file, record } of readRecords(root)) {
    const defect = recordDefect(record, key, repoId, now);
    if (defect) {
      rejected.push({ file, reason: defect });
      continue;
    }
    if (!record.allowedOperations.includes(operation)) continue;
    const reasons = [];
    for (const target of record.targets) {
      const verdict = match(target);
      if (verdict === true) {
        if (!found || record.approvedAt > found.record.approvedAt) found = { record, target };
        reasons.length = 0;
        break;
      }
      reasons.push(verdict);
    }
    if (reasons.length) rejected.push({ approvalId: record.approvalId, reason: [...new Set(reasons)].join(', ') });
  }
  return found ? { ...found, rejected } : { record: null, target: null, rejected };
}

/** 만료된 레코드를 지운다. 서명과 무관하게 만료 시각이 지난 파일만 대상이다. */
function pruneExpired(root, now) {
  const dir = path.join(samsaraDir(root), 'approvals');
  for (const { file, record } of readRecords(root)) {
    if (typeof record?.expiresAt === 'string' && Date.parse(record.expiresAt) <= now) fs.rmSync(path.join(dir, file), { force: true });
  }
}

function recordApproval(root, kind, targets, approvalChannel = 'issue-merge approve') {
  const spec = APPROVALS[kind];
  const storeProblem = approvalStoreProblem(root);
  if (storeProblem) hold('APPROVAL_STORE_INVALID', { recorded: false, detail: storeProblem });
  pruneExpired(root, Date.now());
  const key = signingKey(root, { create: true });
  if (!key) hold('APPROVAL_STORE_INVALID', { recorded: false, detail: 'approval.key 가 32바이트(hex 64자)가 아니다' });
  const approvedAt = new Date();
  const repoId = repositoryId(repoIdentity(root));
  const effect = { classification: 'approval-required', type: spec.effectType };
  const body = {
    schemaVersion: SCHEMA_VERSION,
    approvalId: phaseApprovalId({
      checkpoint: null,
      effect: { ...effect, request: { targets } },
      immutableState: { approvedAt: approvedAt.toISOString(), repositoryId: repoId },
      namespace: 'issue-merge',
    }),
    repositoryId: repoId,
    effect,
    allowedOperations: spec.allows,
    targets,
    approvedBy: os.userInfo().username,
    approvalChannel,
    approvedAt: approvedAt.toISOString(),
    expiresAt: new Date(approvedAt.getTime() + APPROVAL_TTL_MS).toISOString(),
    policyVersion: POLICY_VERSION,
  };
  const record = { ...body, mac: sign(key, body) };
  return { record, file: writeRecord(root, record) };
}

/* ------------------------------------------------------------ 최신 상태 */

/** PR 의 지금 상태. 조회에 실패하면 null 이다. null 을 통과로 쓰지 않는다. */
export function readPr(root, number) {
  const r = run('gh', [
    'pr', 'view', String(number), '--json',
    'number,state,url,headRefName,headRefOid,baseRefName,baseRefOid,body,mergeCommit',
  ], { cwd: root });
  if (r.code !== 0) return null;
  try {
    const pr = JSON.parse(r.out);
    return typeof pr.headRefOid === 'string' && typeof pr.baseRefOid === 'string' ? pr : null;
  } catch {
    return null;
  }
}

const sha256 = (text) => createHash('sha256').update(String(text ?? '')).digest('hex');

/** 설계 19.8 의 CI 상태. 조회 실패(unavailable)와 check 없음(none)을 섞지 않는다. */
function ciState(summary, noCi) {
  if (summary === null) return 'unavailable';
  const gate = ciGate(summary, noCi);
  if (gate === 'pass') return 'success';
  if (gate === 'no-checks') return 'none';
  if (summary === 'fail') return 'failure';
  if (summary === 'pending') return 'pending';
  return 'unknown';
}

function readChecks(root, pr) {
  const { summary, runs } = gitHost.prCheckRuns(pr, { cwd: root });
  const ordered = runs && [...runs].sort((a, b) => `${a.name}\0${a.bucket}`.localeCompare(`${b.name}\0${b.bucket}`));
  return {
    ci: ciState(summary, readNoCi(root)),
    digest: ordered ? canonicalJsonSha256(ordered) : null,
    names: runs && [...new Set(runs.map((c) => c.name))].sort(),
  };
}

/** 새 base 로 다시 합쳐 본다. 'clean' | 'conflict' | null(계산하지 못함). 어떤 ref 도 움직이지 않는다. */
function preflightAgainst(root, pr) {
  const have = (sha) => git(['cat-file', '-e', `${sha}^{commit}`], { cwd: root }).code === 0;
  if (!have(pr.baseRefOid) || !have(pr.headRefOid)) {
    withLocks([{ scope: 'git-admin' }], () => git(['fetch', '--quiet', 'origin', pr.baseRefName, pr.headRefName], { cwd: root }), { cwd: root, operation: 'issue-merge guard' });
  }
  if (!have(pr.baseRefOid) || !have(pr.headRefOid)) return null;
  const r = git(['merge-tree', '--write-tree', '--no-messages', pr.baseRefOid, pr.headRefOid], { cwd: root });
  if (!/^[0-9a-f]{40,64}$/.test(r.out.split('\n')[0] || '')) return null;
  return r.code === 0 ? 'clean' : 'conflict';
}

// 승인 때(작업 트리 대 HEAD)와 merge 때(커밋 대 커밋) 같은 지문이 나오게 diff.mnemonicPrefix·noprefix 설정을 무시한다.
const DIFF_DIGEST_ARGS = ['--binary', '--src-prefix=a/', '--dst-prefix=b/'];

/** 충돌 해소 merge 커밋을 critic 이 보고 승인한 conflict-push 레코드가 있는지. 해소 diff 까지 같아야 한다. */
function criticReviewed(root, branch, commit) {
  const [head, mergeHead] = commit.parents;
  const diff = git(['diff', ...DIFF_DIGEST_ARGS, head, commit.sha], { cwd: root });
  if (diff.code !== 0) return false;
  const digest = sha256(diff.out);
  return Boolean(findApproval(root, 'conflict-push', (t) => (t.branch === branch && t.expectedHeadSha === head
    && t.expectedMergeHead === mergeHead && t.expectedDiffDigest === digest && t.critic === 'proceed') || 'other-content').target);
}

const REVIEW_HOLD = { stale: 'REVIEW_STALE', missing: 'REVIEW_MISSING', unknown: 'REVIEW_UNKNOWN', incomplete: 'REVIEW_INCOMPLETE' };

/**
 * PR head 커밋에 실린 review.json 이 그 head 의 코드에 유효한지(ADR-009, R-11). issue-review check 와 같은 판정이다.
 * 리뷰 뒤의 증거 커밋과 코드 충돌 없는 base merge 는 리뷰를 무효화하지 않는다. 충돌 해소는 critic 승인이 리뷰 재검증이다.
 * failed·skipped-with-reason 은 기존 정책대로 막지 않고 상태만 구분해 낸다.
 */
export function reviewGate(root, live, issue) {
  const head = live.headRefOid;
  if (git(['cat-file', '-e', `${head}^{commit}`], { cwd: root }).code !== 0) {
    withLocks([{ scope: 'git-admin' }], () => git(['fetch', '--quiet', 'origin', live.headRefName], { cwd: root }), { cwd: root, operation: 'issue-merge guard' });
  }
  if (git(['cat-file', '-e', `${head}^{commit}`], { cwd: root }).code !== 0) {
    return { holdCode: REVIEW_HOLD.unknown, review: { state: 'unknown', reason: 'head-unavailable' } };
  }
  const shown = git(['show', `${head}:.issue/${issue}/evidence/review.json`], { cwd: root });
  const verdict = reviewState(root, shown.code === 0 ? shown.out : null, {
    head,
    baseRef: live.baseRefOid,
    reviewedElsewhere: (commit) => commit.change === 'conflict-resolution' && criticReviewed(root, live.headRefName, commit),
  });
  const review = {
    state: verdict.state,
    reviewedSha: verdict.review?.reviewedSha ?? null,
    prHeadSha: head,
    ...(verdict.reason ? { reason: verdict.reason } : {}),
    ...(verdict.changes?.length ? { changes: verdict.changes, invalidates: verdict.revalidate } : {}),
    ...(verdict.criticReviewed?.length ? { criticReviewed: verdict.criticReviewed } : {}),
  };
  return { holdCode: REVIEW_HOLD[verdict.state] ?? null, review };
}

/**
 * 승인 대상과 지금 PR 을 비교해 phase 와 같은 guard 코드를 낸다(staleMergeCode 재사용).
 * 무엇을 다시 계산할지는 변경 유형별 표(REVALIDATE, 설계 11.4·17.3)가 정한다. head 변경은 호출부가 먼저 막는다.
 *   base 변경    merge-preflight 를 다시 계산. 깨끗하면 승인은 유지
 *   본문 변경    자동 종료 문구를 다시 검사
 *   checks 변경  CI 판정을 다시 계산. 승인 때 있던 check 가 하나라도 사라졌으면 STALE_CHECKS
 * 리뷰는 head 가 승인 때와 같아도 매번 본다. 승인 전에 기록된 레코드도 같은 기준을 거치게 하려는 것이다.
 */
export function mergeVerdict(root, target, live) {
  if (live.baseRefName !== target.baseBranch) return { code: 'STALE_BASE_BRANCH', facts: { baseBranch: live.baseRefName } };
  const checks = readChecks(root, target.pr);
  const changed = {
    base: live.baseRefOid !== target.expectedBaseSha,
    'pr-body': sha256(live.body) !== target.expectedPrBodyDigest,
    ci: checks.digest !== target.expectedChecksDigest,
  };
  const changes = Object.keys(changed).filter((change) => changed[change]);
  const revalidate = revalidateFor(changes);
  const facts = {
    ci: checks.ci,
    headChanged: live.headRefOid !== target.expectedHeadSha,
    baseChanged: changed.base,
    bodyChanged: changed['pr-body'],
    checksChanged: changed.ci,
    changes,
    revalidate,
    preflight: target.preflight,
  };
  let expectedBaseHead = target.expectedBaseSha;
  if (revalidate.includes('merge-preflight')) {
    facts.preflight = preflightAgainst(root, live);
    if (facts.preflight !== null) expectedBaseHead = live.baseRefOid;
  }
  const checksDropped = checks.names !== null && target.checkNames.some((name) => !checks.names.includes(name));
  const code = staleMergeCode({
    onto: live.baseRefOid,
    accumulatedOnto: live.baseRefOid,
    baseHead: live.baseRefOid,
    expectedBaseHead,
    headSha: live.headRefOid,
    expectedHeadSha: target.expectedHeadSha,
    bodySha256: sha256(live.body),
    expectedBodySha256: sha256(live.body),
    checksSha256: checks.digest,
    expectedChecksSha256: checksDropped ? target.expectedChecksDigest : checks.digest,
    preflightClean: facts.preflight === 'clean' || facts.preflight === 'resolved',
    criticVerdict: target.critic,
    triggerCount: triggerIssues(live.body).length,
    ci: checks.ci,
    mergeApproved: true,
  });
  if (code) return { code, facts };
  const { holdCode, review } = reviewGate(root, live, target.issue);
  return { code: holdCode, facts: { ...facts, review } };
}

/* ------------------------------------------------------------- 실행 경계 */

/**
 * lock 을 잡은 채 재검증하고 Journal 을 남기며 실행한다.
 * revalidate() 가 guard 코드를 내면 Journal 을 열지 않고 멈춘다. 아무것도 바꾸지 않았기 때문이다.
 * execute(op) 는 실행과 postcondition 확인을 하고 Journal 종료 상태를 돌려준다.
 */
export function guarded(root, { locks, journal, timeoutMs, prepare }, revalidate, execute) {
  let executing = false;
  try {
    return withLocks(locks, () => {
      const verdict = revalidate();
      if (verdict) return verdict;
      let op = beginOperation({ cwd: root, ...journal });
      op = transition(op, 'prepared', prepare?.());
      op = transition(op, 'running');
      executing = true;
      const { status, update = {}, result } = execute(op);
      transition(op, status, update);
      return { result };
    }, { cwd: root, operation: `issue-merge ${journal.operationType}`, timeoutMs });
  } catch (error) {
    // 실행 전에 lock·Journal 을 쓸 수 없으면 아무것도 바꾸지 않았으므로 다른 guard 처럼 멈춘다. 프로그래밍 오류는 그대로 던진다.
    if (executing || !['JournalError', 'LockError'].includes(error?.name) || !Object.hasOwn(HINT, error.code)) throw error;
    return { holdCode: error.code, facts: { detail: error.message } };
  }
}

/* ---------------------------------------------------------------- approve */

const BATCH_LINE = /^MERGE-BATCH pr=#(\d+) head=([0-9a-f]{7,64}) preflight=([a-z]+) ci=([a-z]+) critic=([a-z]+)$/;

/** issue-merge 6단계의 MERGE-BATCH 줄. 사용자가 본 표와 같은 값이 승인 근거다. */
function parseBatch(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('MERGE-BATCH '));
  const items = [];
  for (const line of lines) {
    if (/^MERGE-BATCH integration=\d+\/\d+$/.test(line)) continue;
    const m = BATCH_LINE.exec(line);
    if (!m) fail(`MERGE-BATCH 줄 형식이 아니다: ${line}`);
    items.push({ pr: Number(m[1]), head: m[2], preflight: m[3], ci: m[4], critic: m[5] });
  }
  if (!items.length) fail('MERGE-BATCH pr= 줄이 없다.');
  return items;
}

/** --flow 는 표를 볼 사람이 없으므로 merge 전 통합 검사가 N/N 통과라는 줄을 요구한다. herdr-orch handle.sh 의 자동 승인과 같은 조건이다. */
function requireIntegrationPass(text) {
  const found = [...text.matchAll(/^\s*MERGE-BATCH integration=(\d+)\/(\d+)\s*$/gm)];
  if (found.length !== 1 || Number(found[0][1]) !== Number(found[0][2]) || Number(found[0][2]) === 0) {
    fail('--flow 는 MERGE-BATCH integration=<통과>/<전체> 줄이 하나이고 전부 통과일 때만 기록한다. 통합 검사 결과를 보고하고 사용자에게 묻는다.');
  }
}

/** 승인 시점에 사용자가 본 값과 지금 상태가 같은지. 다르면 그 PR 은 기록하지 않는다. */
function mergeTarget(root, item) {
  const live = readPr(root, item.pr);
  if (!live) return { refused: 'PR_STATE_UNAVAILABLE' };
  if (!live.headRefOid.startsWith(item.head)) return { refused: 'STALE_HEAD' };
  if (!['clean', 'resolved'].includes(item.preflight)) return { refused: 'PREFLIGHT_NOT_CLEAN' };
  if (item.critic !== 'proceed') return { refused: 'CRITIC_BLOCK' };
  const issue = inferIssue(live.headRefName);
  if (!issue) return { refused: 'ISSUE_NOT_INFERRED' };
  // 사용자가 본 preflight 는 그때의 base 기준이다. 기록할 base 로 다시 합쳐 봐야 그 base 에 묶을 수 있다.
  const preflight = preflightAgainst(root, live);
  if (preflight === null) return { refused: 'STALE_BASE' };
  if (preflight !== 'clean') return { refused: 'PREFLIGHT_NOT_CLEAN' };
  const { holdCode, review } = reviewGate(root, live, Number(issue));
  if (holdCode) return { refused: holdCode, review };
  const checks = readChecks(root, item.pr);
  if (!['success', 'none'].includes(checks.ci)) return { refused: 'CI_NOT_SUCCESSFUL' };
  if (checks.ci !== item.ci) return { refused: 'STALE_CHECKS' };
  return {
    target: {
      pr: item.pr,
      issue: Number(issue),
      branch: live.headRefName,
      baseBranch: live.baseRefName,
      expectedHeadSha: live.headRefOid,
      expectedBaseSha: live.baseRefOid,
      expectedPrBodyDigest: sha256(live.body),
      expectedChecksDigest: checks.digest,
      checkNames: checks.names,
      ci: checks.ci,
      preflight: item.preflight,
      critic: item.critic,
    },
  };
}

/** 해소 push 가 묶이는 상태. 브랜치 HEAD, 진행 중인 merge 의 상대 커밋, 추적 파일의 해소 내용. */
export function conflictPushState(wt) {
  const head = git(['rev-parse', 'HEAD'], { cwd: wt });
  const mergeHead = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt });
  const diff = git(['diff', ...DIFF_DIGEST_ARGS, 'HEAD'], { cwd: wt });
  if (head.code !== 0 || diff.code !== 0) return null;
  return {
    worktree: fs.realpathSync(wt),
    branch: currentBranch(wt),
    expectedHeadSha: head.out,
    expectedMergeHead: mergeHead.code === 0 ? mergeHead.out : null,
    expectedDiffDigest: sha256(diff.out),
  };
}

function conflictPushTarget(args) {
  const wt = path.resolve(args.worktree);
  if (!fs.existsSync(wt)) return { refused: 'PATH_ROOT_INVALID' };
  if (args.critic !== 'proceed') return { refused: 'CRITIC_BLOCK' };
  // 승인도 해소를 이어받는 단계다. 워크트리 lock 을 쥐고, 이 워크트리에서 git diff 를 돌리기 전에 resolve --continue 와 같은 확인을 git 없이 한다(#573).
  return withResolverHandoff(wt, { operation: 'issue-merge approve conflict-push' }, (history) => {
    if (!history.ok) return { refused: 'RESOLVER_HANDOFF_REQUIRED', reason: history.reason };
    const failure = codexExpected(wt) ? codexGuard(wt).failure : null;
    if (failure) return { refused: failure.errorCode, reason: failure.error };
    const state = conflictPushState(wt);
    if (!state?.branch) return { refused: 'CONFLICT_PUSH_APPROVAL_REQUIRED' };
    return { target: { ...state, critic: args.critic } };
  });
}

/* ---------------------------------------------------------------- cleanup */

const TARGET_BLOCKERS = {
  PATH_SYMLINK: '경로가 심볼릭 링크임',
  NOT_A_WORKTREE: '이 저장소에 등록된 워크트리가 아님',
  MAIN_CHECKOUT: '주 체크아웃임',
  NESTED_WORKTREE: '다른 워크트리를 안에 품고 있음',
  OWNER_MISMATCH: '워크트리 경로의 이슈와 브랜치의 이슈가 다름',
};

/** SAMSARA 배치(sibling `<repo>-issue-<n>`, children `.issue/worktrees/<n>-…`)로 만든 경로가 가리키는 이슈. */
function layoutIssue(mainCheckout, worktreePath) {
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const main = real(mainCheckout);
  const parent = real(path.dirname(worktreePath));
  const name = path.basename(worktreePath);
  const repo = path.basename(main);
  if (parent === path.dirname(main) && name.startsWith(`${repo}-issue-`)) {
    return name.slice(repo.length + '-issue-'.length).match(/^(\d+)$/)?.[1] ?? null;
  }
  if (parent === path.join(main, '.issue', 'worktrees')) return name.match(/^(\d+)(?:-|$)/)?.[1] ?? null;
  return null;
}

/**
 * cleanup 이 지울 워크트리의 제거 계획. 승인 단계와 실행 단계가 같은 판정을 쓴다.
 * `invalid` 는 어떤 승인으로도 지울 수 없는 사유다. `stateDigest` 는 미커밋 변경의 내용(작업 트리 tree id)과 잠금 상태를 묶는다.
 * 워크트리의 gitignore 대상(.issue/ 사본 포함)은 기존 cleanup 처럼 함께 지운다. 증거는 커밋돼 있어야 깨끗한 상태다.
 */
export function cleanupPlan(root, worktree, branch, { expectedHeadSha, provider = nativeGitProvider } = {}) {
  const plan = provider.planRemove({
    repositoryRoot: root, worktreePath: worktree, expectedBranch: branch ?? undefined, expectedHeadSha, discardIssueData: true,
  });
  const mainCheckout = nativeGitProvider.list({ repositoryRoot: root })[0]?.path ?? root;
  const owner = plan.blockers.includes('NOT_A_WORKTREE') ? null : layoutIssue(mainCheckout, plan.worktreePath);
  if (owner && owner !== inferIssue(plan.branch)) plan.blockers.push('OWNER_MISMATCH');
  const invalid = plan.blockers.filter((code) => Object.hasOwn(TARGET_BLOCKERS, code));
  const stateDigest = invalid.length || !plan.contentTree ? null : canonicalJsonSha256({ tree: plan.contentTree, locked: plan.locked });
  return { plan, invalid, invalidReasons: invalid.map((code) => TARGET_BLOCKERS[code]), stateDigest };
}

/**
 * cleanup 이 워크트리를 지울 Provider. issue-start 와 같은 git.provider 설정으로 실행 전에 고른다(설계 14.8).
 * Provider 는 워크트리 제거만 한다. 브랜치 삭제(로컬 `git branch -d`·원격에 같은 커밋이 남을 때만 `-D`, 원격 lease 삭제)는 어느 Provider 든 cleanup 이 따로 한다.
 */
export function cleanupProvider(root) {
  const { value: mode, source } = resolveSetting('git.provider', { root });
  const selection = selectProvider({ mode, implicit: source === 'default', operation: 'remove' });
  return { selection, provider: selection.status === 'selected' ? providerFor(selection) : null };
}

function cleanupTarget(root, args) {
  const wt = path.resolve(args.worktree);
  if (!fs.existsSync(wt)) return { refused: 'PATH_ROOT_INVALID' };
  const { selection, provider } = cleanupProvider(root);
  if (!provider) return { refused: 'CLEANUP_PROVIDER_HOLD', reason: selection.reason };
  const branch = args.branch ?? currentBranch(wt);
  const { plan, invalid, invalidReasons, stateDigest } = cleanupPlan(root, wt, branch, { provider });
  if (invalid.length) return { refused: 'CLEANUP_TARGET_INVALID', blockers: invalidReasons };
  if (!branch || plan.branch !== branch || !plan.headSha || !stateDigest) return { refused: 'CLEANUP_APPROVAL_MISMATCH' };
  return { target: { worktree: fs.realpathSync(wt), branch, expectedHeadSha: plan.headSha, expectedStateDigest: stateDigest } };
}

const APPROVE_USAGE = `사용법: node issue-merge.mjs approve --operation pr-merge --batch-file <MERGE-BATCH 줄 파일> [--flow]
       node issue-merge.mjs approve --operation worktree-cleanup --worktree <path> [--branch <name>]
       node issue-merge.mjs approve --operation conflict-push --worktree <path> --critic proceed`;

function approveUsageError(reason) {
  console.error(`✗ ${redact(reason)}\n\n${APPROVE_USAGE}`);
  process.exit(2);
}

/** root 는 저장소 루트나 그것을 돌려주는 함수다. conflict-push 는 대상 워크트리의 확인을 통과한 뒤에만 git 으로 루트를 찾는다. */
export function cmdApprove(rootOrLookup, args) {
  const root = typeof rootOrLookup === 'function' ? null : rootOrLookup;
  const kind = args.operation;
  if (!APPROVALS[kind]) {
    approveUsageError(`--operation 은 ${Object.keys(APPROVALS).join(' | ')} 중 하나여야 한다: ${kind ?? '(없음)'}`);
  }
  if (args.flow && kind !== 'pr-merge') approveUsageError('--flow 는 approve --operation pr-merge 에만 쓴다');
  let checked;
  if (kind === 'pr-merge') {
    if (!args['batch-file']) approveUsageError('approve --operation pr-merge 에 --batch-file <MERGE-BATCH 줄이 담긴 파일> 이 필요하다');
    let text;
    try {
      text = fs.readFileSync(args['batch-file'], 'utf8');
    } catch (error) {
      fail(`--batch-file ${args['batch-file']} 를 읽지 못했다: ${readFailureReason(error)}. MERGE-BATCH 줄을 저장한 파일 경로를 확인한다.`);
    }
    if (args.flow) requireIntegrationPass(text);
    checked = parseBatch(text).map((item) => ({ pr: item.pr, ...mergeTarget(root ?? rootOrLookup(), item) }));
  } else {
    if (!args.worktree) approveUsageError(`approve --operation ${kind} 에 --worktree <경로> 가 필요하다`);
    const target = kind === 'conflict-push' ? conflictPushTarget(args) : cleanupTarget(root ?? rootOrLookup(), args);
    checked = [{ worktree: args.worktree, ...target }];
  }
  const channels = [];
  if (args.flow) {
    checked = checked.map((item) => {
      if (!item.target) return item;
      const flow = readFlowRecord(root ?? rootOrLookup(), item.target.issue);
      if (!flowReaches(flow?.until, 'merge')) return { pr: item.pr, refused: 'FLOW_NOT_APPROVED' };
      channels.push(`#${item.target.issue} until=${flow.until} (${flow.source}, ${flow.recordedAt})`);
      return item;
    });
  }
  const targets = checked.filter((c) => c.target).map((c) => c.target);
  const refused = checked.filter((c) => c.refused).map(({ target, ...rest }) => rest);
  const recorded = targets.length ? recordApproval(root ?? rootOrLookup(), kind, targets,
    args.flow ? `issue-merge approve --flow: ${channels.join(', ')}` : undefined) : null;
  console.log(JSON.stringify({
    recorded: Boolean(recorded),
    approvalId: recorded?.record.approvalId ?? null,
    expiresAt: recorded?.record.expiresAt ?? null,
    allowedOperations: APPROVALS[kind].allows,
    approvalChannel: recorded?.record.approvalChannel ?? null,
    targets,
    refused,
  }, null, 2));
  if (refused.length) process.exitCode = LEGAL_EXIT_CODES.held;
}
