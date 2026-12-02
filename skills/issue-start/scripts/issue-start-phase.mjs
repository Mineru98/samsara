import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import {
  PHASE_API_VERSION,
  canonicalJsonBytes,
  canonicalJsonSha256,
  exactKeys as contractExactKeys,
  isRecord,
  phaseApprovalId,
  readPhaseRequest,
  validatePhaseEnvelope,
} from './issue-phase-contract.mjs';
import { readFailureReason } from './issue-common.mjs';
import { redact } from './issue-redact.mjs';
import { findAttribution } from './issue-media.mjs';

export const ISSUE_START_PHASE_CONTRACT_ID = 'issue-start-phase-api-v1';
export const ISSUE_START_PHASES = Object.freeze([
  'issue-start.intake',
  'issue-start.fetch',
  'issue-start.classify',
  'issue-start.plan',
  'issue-start.worktree',
  'issue-start.before',
  'issue-start.implement',
  'issue-start.commit',
  'issue-start.after',
  'issue-start.publish-evidence',
  'issue-start.comment',
  'issue-start.sync-base',
  'issue-start.handback',
]);

class RequestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const reject = (code, message) => {
  throw new RequestError(code, message);
};

const exactKeys = (value, names, label) => contractExactKeys(value, names, label, { report: reject, notObjectCode: 'INVALID_REQUEST' });

const string = (value, label, nullable = false) => {
  if (nullable && value === null) return;
  if (typeof value !== 'string' || value.length === 0) {
    reject('INVALID_REQUEST', `${label} 는 빈 문자열이 아니어야 한다`);
  }
};

const absolute = (value, label, nullable = false) => {
  string(value, label, nullable);
  if (value !== null && (!path.isAbsolute(value) || path.resolve(value) !== value)) {
    reject('INVALID_REQUEST', `${label} 는 정규화된 절대 경로여야 한다: ${value}`);
  }
};

const isWithin = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative)
    && relative !== '..' && !relative.startsWith(`..${path.sep}`));
};

const rejectSymlinkAncestors = (target, label) => {
  const parsed = path.parse(target);
  let current = parsed.root;
  for (const part of target.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error?.code === 'ENOENT') break;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      reject('PATH_SYMLINK', `${label} 의 상위 경로에 심볼릭 링크가 있으면 안 된다`);
    }
  }
};

const verifiedDirectory = (target, label) => {
  rejectSymlinkAncestors(target, label);
  if (!existsSync(target) || !lstatSync(target).isDirectory()) {
    reject('PATH_ROOT_INVALID', `${label} 는 있는 폴더여야 한다`);
  }
  const real = realpathSync(target);
  if (real !== target) reject('PATH_SYMLINK', `${label} 는 심볼릭 링크 없이 풀려야 한다`);
  return real;
};

const containedPath = (root, target, label) => {
  if (!isWithin(root, target)) {
    reject('PATH_OUTSIDE_ROOT', `${label} 는 ${root} 안이어야 한다`);
  }
  rejectSymlinkAncestors(target, label);
};

const boolean = (value, label) => {
  if (typeof value !== 'boolean') reject('INVALID_REQUEST', `${label} 는 true 나 false 여야 한다`);
};

const validateState = (state) => {
  exactKeys(state, [
    'issue', 'baseCheckout', 'issueWorktree', 'branch', 'completedPhases',
    'beforeCaptured', 'implementationCommitted', 'evidenceCommitted', 'evidencePushed',
    'commentPublished', 'baseSynced',
  ], 'state');
  if (!Number.isSafeInteger(state.issue) || state.issue < 1 || state.issue > 999999) {
    reject('INVALID_REQUEST', 'state.issue 는 이슈 번호여야 한다');
  }
  absolute(state.baseCheckout, 'state.baseCheckout');
  absolute(state.issueWorktree, 'state.issueWorktree', true);
  string(state.branch, 'state.branch', true);
  if (!Array.isArray(state.completedPhases)
    || state.completedPhases.some((phase, index) => phase !== ISSUE_START_PHASES[index])) {
    reject('PHASE_SEQUENCE', 'state.completedPhases 는 단계 순서의 앞부분과 정확히 같아야 한다');
  }
  for (const name of [
    'beforeCaptured', 'implementationCommitted', 'evidenceCommitted', 'evidencePushed',
    'commentPublished', 'baseSynced',
  ]) boolean(state[name], `state.${name}`);
  if ((state.issueWorktree === null) !== (state.branch === null)) {
    reject('INVALID_REQUEST', 'state.issueWorktree 와 state.branch 는 함께 있어야 한다');
  }
};

const validateInput = (input) => {
  exactKeys(input, [
    'baseDirty', 'issueBody', 'classification', 'planPath', 'intendedWorktree',
    'intendedBranch', 'commitMessage', 'beforeArtifact', 'afterArtifact', 'commentFile',
    'baseBranch',
  ], 'input');
  boolean(input.baseDirty, 'input.baseDirty');
  string(input.issueBody, 'input.issueBody');
  if (input.classification !== null
    && !['frontend', 'backend', 'both', 'neither'].includes(input.classification)) {
    reject('INVALID_REQUEST', 'input.classification 이 잘못됐다');
  }
  absolute(input.planPath, 'input.planPath');
  absolute(input.intendedWorktree, 'input.intendedWorktree');
  string(input.intendedBranch, 'input.intendedBranch');
  string(input.commitMessage, 'input.commitMessage');
  absolute(input.beforeArtifact, 'input.beforeArtifact');
  absolute(input.afterArtifact, 'input.afterArtifact');
  absolute(input.commentFile, 'input.commentFile');
  string(input.baseBranch, 'input.baseBranch');
};

const validatePaths = (state, input) => {
  const baseCheckout = verifiedDirectory(state.baseCheckout, 'state.baseCheckout');
  const workspaceRoot = path.dirname(baseCheckout);
  rejectSymlinkAncestors(workspaceRoot, 'workspace root');
  containedPath(baseCheckout, input.planPath, 'input.planPath');
  containedPath(workspaceRoot, input.intendedWorktree, 'input.intendedWorktree');
  for (const name of ['beforeArtifact', 'afterArtifact', 'commentFile']) {
    containedPath(input.intendedWorktree, input[name], `input.${name}`);
    containedPath(workspaceRoot, input[name], `input.${name}`);
  }
  if (state.issueWorktree !== null) {
    containedPath(workspaceRoot, state.issueWorktree, 'state.issueWorktree');
    if (state.issueWorktree !== input.intendedWorktree) {
      reject('PATH_OUTSIDE_ROOT', 'state.issueWorktree 와 input.intendedWorktree 가 같아야 한다');
    }
  }
};

const validateEffectResult = (result) => {
  if (result === null) return;
  exactKeys(result, ['approvalId', 'status', 'receipt'], 'effectResult');
  string(result.approvalId, 'effectResult.approvalId', true);
  if (!['succeeded', 'failed', 'unknown'].includes(result.status)) {
    reject('INVALID_REQUEST', 'effectResult.status 가 잘못됐다');
  }
  string(result.receipt, 'effectResult.receipt');
};

const validateRequest = (request) => {
  exactKeys(request, [
    'apiVersion', 'contractId', 'phaseId', 'checkpoint', 'state', 'input', 'effectResult',
  ], 'request');
  if (request.apiVersion !== PHASE_API_VERSION) reject('API_VERSION', `지원하지 않는 apiVersion 이다: ${request.apiVersion}`);
  if (request.contractId !== ISSUE_START_PHASE_CONTRACT_ID) {
    reject('CONTRACT_ID', `지원하지 않는 contractId 다: ${request.contractId}`);
  }
  if (!ISSUE_START_PHASES.includes(request.phaseId)) reject('PHASE_ID', `모르는 issue-start phase 다: ${request.phaseId}`);
  validateState(request.state);
  validateInput(request.input);
  if (request.state.issueWorktree === request.state.baseCheckout) {
    reject('BASE_CHECKOUT_TARGET', '이슈 워크트리가 기준 체크아웃이면 안 된다');
  }
  validatePaths(request.state, request.input);
  validateEffectResult(request.effectResult);
  const expected = ISSUE_START_PHASES[request.state.completedPhases.length];
  if (request.phaseId !== expected) {
    reject('PHASE_SEQUENCE', `${expected ? `다음 단계는 ${expected} 다` : '남은 단계가 없다'}. 받은 값: ${request.phaseId}`);
  }
  exactKeys(request.checkpoint, ['id', 'owner', 'attempt'], 'checkpoint');
  const checkpointId = `${request.phaseId}:${request.state.completedPhases.length}`;
  if (request.checkpoint.id !== checkpointId) reject('STALE_CHECKPOINT', `checkpoint.id 는 ${checkpointId} 여야 한다: ${request.checkpoint.id}`);
  if (request.checkpoint.owner !== 'issue-start') {
    reject('CHECKPOINT_OWNER', `checkpoint.owner 는 issue-start 여야 한다: ${request.checkpoint.owner}`);
  }
  if (!Number.isSafeInteger(request.checkpoint.attempt) || request.checkpoint.attempt < 1) {
    reject('INVALID_REQUEST', 'checkpoint.attempt 는 1 이상의 정수여야 한다');
  }
  return request;
};

const command = (argv, cwd) => ({ argv, cwd });

const proposedEffect = (request, scriptPath) => {
  const { phaseId, state, input } = request;
  const issue = String(state.issue);
  const effects = {
    'issue-start.fetch': {
      classification: 'local-idempotent',
      type: 'tracker-fetch',
      request: command([process.execPath, scriptPath, 'fetch', issue], state.baseCheckout),
    },
    'issue-start.classify': {
      classification: 'local-idempotent',
      type: 'classification-review',
      request: {
        issue: state.issue,
        issueBody: input.issueBody,
        allowed: ['frontend', 'backend', 'both', 'neither'],
      },
    },
    'issue-start.plan': {
      classification: 'local-idempotent',
      type: 'write-reviewed-plan',
      request: {
        issue: state.issue,
        classification: input.classification,
        path: input.planPath,
        requireEvidencePlan: true,
      },
    },
    'issue-start.worktree': {
      classification: 'local-idempotent',
      type: 'create-issue-worktree',
      request: command([
        process.execPath, scriptPath, 'worktree', issue,
        '--branch', input.intendedBranch, '--path', input.intendedWorktree,
      ], state.baseCheckout),
    },
    'issue-start.before': {
      classification: 'local-idempotent',
      type: 'capture-before',
      request: {
        cwd: state.issueWorktree,
        artifact: input.beforeArtifact,
        requireClean: true,
        assertNoTrackedEdits: true,
      },
    },
    'issue-start.implement': {
      classification: 'local-idempotent',
      type: 'implementation-worker',
      request: {
        cwd: state.issueWorktree,
        planPath: input.planPath,
        permissions: { network: false, remoteGit: false, trackerWrite: false },
      },
    },
    'issue-start.commit': {
      classification: 'local-idempotent',
      type: 'implementation-commit',
      request: {
        cwd: state.issueWorktree,
        steps: [
          command([process.execPath, scriptPath, 'guard', '--issue', issue, '--message', input.commitMessage], state.issueWorktree),
          command(['git', 'add', '-A', '--', ':!.issue'], state.issueWorktree),
          {
            kind: 'git-commit',
            ...command(['git', 'commit', '-m', input.commitMessage], state.issueWorktree),
            exclude: ['.issue/**'],
          },
        ],
      },
    },
    'issue-start.after': {
      classification: 'local-idempotent',
      type: 'capture-after',
      request: {
        cwd: state.issueWorktree,
        artifact: input.afterArtifact,
        compareTo: input.beforeArtifact,
        requireBoundingBox: true,
      },
    },
    'issue-start.publish-evidence': {
      classification: 'approval-required',
      type: 'publish-evidence',
      request: {
        cwd: state.issueWorktree,
        order: 'implementation-commit-before-evidence-commit-before-push',
        steps: [
          {
            kind: 'evidence-commit',
            ...command([process.execPath, scriptPath, 'evidence-commit', issue], state.issueWorktree),
          },
          {
            kind: 'branch-push',
            ...command([process.execPath, scriptPath, 'branch-push'], state.issueWorktree),
          },
          {
            kind: 'evidence-mirror-push',
            ...command([
              process.execPath, scriptPath, 'evidence-mirror', issue, '--push',
            ], state.issueWorktree),
          },
        ],
      },
    },
    'issue-start.comment': {
      classification: 'approval-required',
      type: 'tracker-comment',
      request: command([
        'gh', 'issue', 'comment', issue, '--body-file', input.commentFile,
      ], state.issueWorktree),
    },
    'issue-start.sync-base': {
      classification: 'local-idempotent',
      type: 'sync-base-checkout',
      request: command([
        process.execPath, scriptPath, 'sync-base', '--base', input.baseBranch,
      ], state.issueWorktree),
    },
  };
  const effect = effects[phaseId];
  if (!effect) return null;
  const approvalId = effect.classification === 'approval-required'
    ? phaseApprovalId({
      checkpoint: request.checkpoint,
      effect,
      immutableState: {
        branch: state.branch,
        completedPhases: state.completedPhases,
        issue: state.issue,
        issueWorktree: state.issueWorktree,
        phaseId,
      },
      namespace: 'issue-start',
    })
    : null;
  return {
    approvalId,
    ...effect,
  };
};

const held = (request, reason, effect = null) => validatePhaseEnvelope({
  apiVersion: PHASE_API_VERSION,
  contractId: 'issue-phase-api-v1',
  phaseId: request.phaseId,
  checkpoint: request.checkpoint,
  ok: true,
  data: {
    reason,
    state: request.state,
    requestDigest: canonicalJsonSha256(request),
  },
  observedFacts: [{ kind: 'phase-held', value: { reason } }],
  proposedEffect: effect,
  handback: { disposition: 'held', resume: 'same', retry: 'reconcile' },
  error: null,
});

const completed = (request) => {
  const state = {
    ...request.state,
    completedPhases: [...request.state.completedPhases, request.phaseId],
  };
  if (request.phaseId === 'issue-start.worktree') {
    state.issueWorktree = request.input.intendedWorktree;
    state.branch = request.input.intendedBranch;
  } else if (request.phaseId === 'issue-start.before') {
    state.beforeCaptured = true;
  } else if (request.phaseId === 'issue-start.commit') {
    state.implementationCommitted = true;
  } else if (request.phaseId === 'issue-start.publish-evidence') {
    state.evidenceCommitted = true;
    state.evidencePushed = true;
  } else if (request.phaseId === 'issue-start.comment') {
    state.commentPublished = true;
  } else if (request.phaseId === 'issue-start.sync-base') {
    state.baseSynced = true;
  }
  return validatePhaseEnvelope({
    apiVersion: PHASE_API_VERSION,
    contractId: 'issue-phase-api-v1',
    phaseId: request.phaseId,
    checkpoint: {
      id: `${request.phaseId}:complete:${canonicalJsonSha256(state)}`,
      owner: 'issue-start',
      attempt: request.checkpoint.attempt,
    },
    ok: true,
    data: {
      completedPhase: request.phaseId,
      nextPhase: ISSUE_START_PHASES[state.completedPhases.length] ?? null,
      state,
    },
    observedFacts: [{ kind: 'phase-complete', value: { receipt: request.effectResult?.receipt ?? null } }],
    proposedEffect: null,
    handback: { disposition: 'complete', resume: 'next', retry: 'never' },
    error: null,
  });
};

const precondition = (request) => {
  if (request.input.baseDirty && request.phaseId !== 'issue-start.intake') return 'DIRTY_BASE';
  if (request.phaseId === 'issue-start.before'
    && (request.state.issueWorktree === null || request.state.branch === null)) {
    return 'ISSUE_WORKTREE_REQUIRED';
  }
  if (request.phaseId === 'issue-start.implement' && !request.state.beforeCaptured) {
    return 'BEFORE_REQUIRED';
  }
  if (['issue-start.commit', 'issue-start.after'].includes(request.phaseId)
    && !request.state.beforeCaptured) return 'BEFORE_REQUIRED';
  if (request.phaseId === 'issue-start.after' && !request.state.implementationCommitted) {
    return 'IMPLEMENTATION_COMMIT_REQUIRED';
  }
  if (request.phaseId === 'issue-start.publish-evidence'
    && !request.state.implementationCommitted) return 'IMPLEMENTATION_COMMIT_REQUIRED';
  if (request.phaseId === 'issue-start.comment' && !request.state.evidencePushed) {
    return 'EVIDENCE_PUSH_REQUIRED';
  }
  if (request.phaseId === 'issue-start.comment' && request.effectResult === null
    && existsSync(request.input.commentFile)) {
    if (!lstatSync(request.input.commentFile).isFile()) {
      reject('COMMENT_FILE_NOT_FILE', `input.commentFile 이 파일이 아니다: ${request.input.commentFile}`);
    }
    let comment;
    try {
      comment = readFileSync(request.input.commentFile, 'utf8');
    } catch (error) {
      reject('COMMENT_FILE_UNREADABLE', `input.commentFile 을 읽지 못했다 (${readFailureReason(error)}): ${request.input.commentFile}`);
    }
    if (findAttribution(comment).length > 0) return 'COMMENT_ATTRIBUTION';
  }
  if (request.phaseId === 'issue-start.sync-base' && !request.state.commentPublished) {
    return 'COMMENT_REQUIRED';
  }
  if (request.phaseId === 'issue-start.handback' && !request.state.baseSynced) {
    return 'BASE_SYNC_REQUIRED';
  }
  return null;
};

const executeTransition = (request, scriptPath) => {
  const blocked = precondition(request);
  if (blocked) return { exitCode: 3, envelope: held(request, blocked) };
  const effect = proposedEffect(request, scriptPath);
  if (effect === null) return { exitCode: 0, envelope: completed(request) };
  if (request.effectResult === null) {
    return { exitCode: 3, envelope: held(request, 'EFFECT_APPROVAL_OR_EXECUTION_REQUIRED', effect) };
  }
  if (request.effectResult.approvalId !== effect.approvalId) {
    reject('EFFECT_HANDSHAKE', 'effectResult.approvalId 가 제안한 effect 와 맞지 않는다');
  }
  if (request.effectResult.status !== 'succeeded') {
    return { exitCode: 3, envelope: held(request, 'EFFECT_RECONCILIATION_REQUIRED') };
  }
  return { exitCode: 0, envelope: completed(request) };
};

const PHASE_USAGE = '사용법: node issue-start.mjs phase --request <JSON 파일의 절대 경로>';

export function runIssueStartPhase(argv, scriptPath) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${PHASE_USAGE}\n`);
    return 0;
  }
  try {
    if (argv.length !== 2 || argv[0] !== '--request') {
      const given = argv.length ? ` (받은 인자: ${redact(argv.join(' '))})` : '';
      reject('PHASE_USAGE', `phase 에는 --request <JSON 파일의 절대 경로> 하나만 준다${given}`);
    }
    const requestPath = argv[1];
    if (!path.isAbsolute(requestPath)) reject('REQUEST_PATH_ABSOLUTE', `--request 는 절대 경로여야 한다: ${requestPath}`);
    const request = validateRequest(readPhaseRequest(requestPath));
    const result = executeTransition(request, path.resolve(scriptPath));
    process.stdout.write(canonicalJsonBytes(result.envelope));
    return result.exitCode;
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR';
    const message = error instanceof Error ? error.message : '알 수 없는 phase 오류';
    const usage = code === 'PHASE_USAGE' ? `\n${PHASE_USAGE}\n` : '';
    process.stderr.write(`✗ ${code}: ${message}\n${usage}`);
    return error instanceof RequestError || code !== 'INTERNAL_ERROR' ? 2 : 1;
  }
}
