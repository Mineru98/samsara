#!/usr/bin/env node
/**
 * issue-merge.mjs — 여러 워크트리를 한 번에 통합할 때 쓰는 보조 스크립트.
 *
 * 서브커맨드
 *   inventory              모든 워크트리 + 연결 이슈 + PR + 증거 상태를 JSON 으로
 *   base-tree              base 전용 임시 워크트리를 만든다 (사용자 작업 트리를 건드리지 않기 위해)
 *   plan-dir <n> [<n>...]  .issue/merge/<번호들>/ 을 만들고 경로를 출력
 *   preflight --branch <b> merge 를 실제로 하지 않고 충돌 파일을 확정한다
 *   resolve --worktree <p> 작업 브랜치 쪽에서 충돌을 해소할 판을 깐다
 *   approve --operation <k> 사용자가 승인한 merge·cleanup 대상을 승인 레코드로 기록 (issue-merge-guard.mjs)
 *   merge --pr <n>         PR merge 래퍼. 실패 사유를 구조화해 출력
 *   close --issue <n> [--comment-file <f>] [--integration passed|failed]  이슈를 닫는다. failed 는 닫지 않고 복구 대기로 기록
 *   unblocked --issue <n>  닫은 이슈를 선행으로 둔 열린 이슈와 착수 가능 여부
 *   deps <n> [<n>...]      선행 이슈 의존 그래프: 순환·missing·조회 실패·막힘·위상 정렬. --facts 는 이미 조회한 결과로 같은 판정
 *   candidates --base <b>  herdr-orch merge 후보 MERGE / HOLD / EXCLUDE 판정 (issue-merge-candidates.mjs)
 *   schedule --base <b>    판정과 진행 상태를 저장소·base 별로 영속화하는 scheduler (issue-merge-scheduler.mjs)
 *   cleanup                통합이 끝난 워크트리와 base-tree 를 정리
 *   cleanup-merged [<n>...]  merge 된 워크트리를 merge 한 주체와 상관없이 한 번에 정리 (issue-merge-sweep.mjs)
 *   sync-base              메인 체크아웃의 기본 브랜치를 안전할 때만 최신화 (issue-merge-wrapup.mjs)
 *   close-parents <n>...   닫은 이슈의 Parent 를 조건이 맞으면 위로 올라가며 닫는다
 *   external-merged [<n>...]  merge 후 남은 이슈 확인. --close 와 --repair-status 는 각각 확인받은 짝만 처리한다
 *   resolver <runner|ladder|run>  충돌 해소 서브에이전트의 실행 계열·모델 사다리·실행 (issue-merge-resolver.mjs)
 *
 * 이 스크립트는 판단하지 않는다. 사실 수집과 단일 동작 실행만 한다.
 * 다만 merge·close·cleanup 은 실행 직전에 승인 레코드와 phase 와 같은 guard 를 다시 확인한다(ADR-008).
 * merge 여부·순서·이슈 해결 판정은 SKILL.md 의 흐름과 서브에이전트가 정한다.
 * 충돌도 같다 — 어디가 충돌인지는 여기서 알아내고, 어떻게 합칠지는 서브에이전트가 정한다.
 *
 * 이슈 백엔드는 ~/.issue/settings.json 의 provider 설정이 정한다 (github 기본 | jira).
 * PR 은 코드 호스트(GitHub) 의 것이라 트래커와 무관하게 gitHost 를 쓴다.
 *
 * 요구사항: git, Node 18+, (github 면 gh 로그인 / jira 면 baseUrl·projectKey·토큰)
 */
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  git, run, fail, parseArgs, repoRoot, currentBranch, detectBase, resolveSetting, continueError,
  inferIssue, listWorktrees, evidenceSummary, evidenceRel, setTerminalTitle, unblockedSuccessors, WORKSPACE_DIR,
  dependencyGraph, analyzeDependencies, parseIssueNumber, issueWorkFiles, unknownOptionReason, removeTemporaryWorktree,
} from './issue-common.mjs';
import { createTracker, gitHost, reportStatusFailure, setTrackerStatus, validRelations } from './issue-tracker.mjs';
import { cmdPhase, triggerIssues } from './issue-merge-phase.mjs';
import { readFlowRecord, reportSettingsError, SettingsError, writeFlowRecord } from './issue-settings.mjs';
import { codexGuard, nestedRepo, trackedPaths } from './issue-merge-codex-guard.mjs';
import { cmdResolver, codexExpected, handoffAction, recordResolverPass, resolverHandoff, withResolverHandoff } from './issue-merge-resolver.mjs';
import { clearMergeConflictEvidence, recordMergeConflictEvidence } from './merge-conflict-evidence.mjs';
import { ciGate, cmdCi, readNoCi } from './issue-merge-ci.mjs';
import { gateAction } from './issue-ontology.mjs';
import { findAttribution } from './issue-media.mjs';
import {
  cleanupPlan, cleanupProvider, cmdApprove, conflictPushState, findApproval, guarded, hold, mergeVerdict, readPr,
} from './issue-merge-guard.mjs';
import { closeHerdrWorkspace } from './herdr-worktree.mjs';
import { isWithin, PROVIDER_NATIVE } from './worktree-provider.mjs';
import {
  REWRITE_REVALIDATE, classifyCommits, historyRelation, pushTracked, revalidateFor,
} from './issue-history.mjs';
import { CandidatesError, cmdCandidates } from './issue-merge-candidates.mjs';
import { cmdSchedule, hasCloseStatus, integrationFailure, SchedulerError } from './issue-merge-scheduler.mjs';
import { cmdCleanupMerged, missingWorktree, PR_UNREAD, REMOTE_MOVED, REMOTE_UNREAD, removeRegistration, SUBMODULES } from './issue-merge-sweep.mjs';
import { cmdCloseParents, cmdExternalMerged, cmdSyncBase, parseConfirmed } from './issue-merge-wrapup.mjs';
import { checkpoint, JournalError, listOperations, transition } from './issue-journal.mjs';
import { GIT_ADMIN_TIMEOUT_MS, LockError, withLocks } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';
import { pendingOperations, reconcileWorktreeCleanup, settleOperation } from './issue-recovery.mjs';

const USAGE = `사용법: node issue-merge.mjs <inventory|base-tree|plan-dir|preflight|resolve|resolver|ci|approve|merge|close|unblocked|deps|candidates|schedule|status|cleanup|cleanup-merged|sync-base|close-parents|external-merged|phase> [options]

  inventory                    워크트리·이슈·PR·증거 상태를 JSON 으로
  base-tree [--remove]         base 전용 임시 워크트리 생성/정리
  plan-dir <n> [<n>...]        .issue/merge/<번호들>/ 생성
  preflight --branch <b> [--onto <commit>]
  resolve --worktree <path> [--continue [--push] | --abort]          --push 는 승인 레코드 필요
  ci [--set none|present]       이 저장소의 CI 유무 설정 (check 0개 판정)
  resolver runner [--set codex|claude]
  resolver ladder [--runner codex|claude]
  resolver run --worktree <path> --step <n> --prompt-file <f> --out <f> [--runner codex|claude] [--dry-run]
  approve --operation pr-merge --batch-file <MERGE-BATCH 줄 파일> [--flow]
  approve --operation worktree-cleanup --worktree <path> [--branch <name>]
  approve --operation conflict-push --worktree <path> --critic proceed
  merge --pr <n> --head <검사한 head sha> [--method squash|merge|rebase]   승인 레코드 필요
  close --issue <n> [--comment-file <f>] [--integration passed|failed]   merge 승인 레코드 필요. failed 는 닫지 않고 recovery-required 로 기록
  unblocked --issue <n>
  deps <n> [<n>...] [--facts <file>]   의존 그래프. 순환·missing·조회 실패면 exit 2
                               --facts: 트래커 대신 { "<번호>": issueLookup 결과 } 파일로 판정(watchdog 이 이미 조회한 값). 파일에 없는 번호는 조회 실패
  candidates --base <b> [--live <N>...] [--owned <N>...] [--merging]     merge 후보 판정. gh 조회 실패면 exit 2
  schedule --base <b> [--live <N>...] [--owned <N>...] [--merging] [--claim [--review-id <id>]]
  schedule hold --base <b> --pr <n> (--reason <text> | --clear)
  schedule mark --base <b> --pr <n> --status <preflight|resolving|reviewing|awaiting-approval>
  schedule release --base <b> (--pr <n> | --owned <N>...)               merge 없이 끝난 merge tab 의 항목을 되돌림
  status <n> <open|plan|in-process|review|close>
  cleanup --worktree <path> [--branch <name>] [--force] [--dry-run]       auto 가 아니면 승인 레코드 필요. --force 는 승인 레코드가 있을 때만
          [--head <sha>]  dry-run 이 판정한 HEAD 일 때만 지운다. 제거는 git.provider 의 Provider, 브랜치 삭제는 cleanup 이 한다
          [--recover]                                                       중단된 정리에서 워크트리만 지워졌으면 브랜치 정리를 이어서 한다
  cleanup-merged [<n>...] [--dry-run]   PR 이 MERGED 인 워크트리, 폴더가 없는 등록, 남은 base-tree 를 cleanup 과 같은 판정으로 한 번에 정리.
                               번호를 주면 그 이슈만. 결과 표는 stderr, 실패가 있으면 끝까지 돈 뒤 exit 1
  sync-base                    메인 체크아웃의 기본 브랜치를 최신화. 미커밋 변경이나 다른 브랜치면 바꾸지 않고 사유를 낸다
  close-parents <닫은 n>... [--dry-run]   하위 이슈가 모두 닫혔고 남은 완료 기준이 없는 Parent 를 위로 올라가며 닫는다
  external-merged [<n>...]     merge 후 열린 이슈와 이미 닫혔지만 진행 라벨이 다른 이슈 목록
  external-merged --close <이슈 URL> <PR URL>...   확인받은 열린 이슈만 status:close 로 전환하고 닫는다
  external-merged --repair-status <이슈 URL> <PR URL>...   확인받은 완료 이슈의 진행 라벨만 고친다
  phase --request <절대 경로 JSON>     자동 오케스트레이터용 단계 API

  --base <branch>   기준 브랜치 고정`;

function usageError(reason) {
  console.error(`✗ ${redact(reason)}\n\n${USAGE}`);
  process.exit(2);
}

/** Git 공용 디렉터리(워크트리 등록, fetch 가 훑는 ref)를 바꾸는 구간. 네트워크 push 는 넣지 않는다(#320). */
function gitAdmin(root, operation, fn) {
  return withLocks([{ scope: 'git-admin' }], fn, { cwd: root, operation });
}

function baseTreePath(root) {
  return path.join(root, WORKSPACE_DIR, 'merge', 'base');
}

/* -------------------------------------------------------------- inventory */

function cmdInventory(args) {
  const root = repoRoot();
  const base = detectBase(root, 'origin', args.base);
  const tracker = createTracker(root);
  const trackerCheck = tracker.auth();
  const ghCheck = gitHost.auth();
  const trackerAuth = trackerCheck.ok;
  const ghAuth = ghCheck.ok;
  for (const [name, check] of [[tracker.provider, trackerCheck], ['gh', ghCheck]]) {
    if (check.error === 'TIMEOUT' || check.error === 'QUERY_FAILED') {
      console.error(`! ${name} 확인 실패(${check.error}): 인증 없음이 아니라 조회에 실패했다. 네트워크와 ${name} 상태를 확인한 뒤 다시 실행한다.`);
    }
  }
  const noCi = readNoCi(root);

  const worktrees = listWorktrees(root);
  const helperDirs = worktrees.map((w) => path.join(w.path, WORKSPACE_DIR, 'merge'));
  const seen = worktrees
    // base 워크트리(주 체크아웃)와 이 스크립트가 어느 체크아웃의 .issue/merge 아래 만든 보조 트리는 통합 대상이 아니다.
    .filter((w) => w.branch !== base && !helperDirs.some((dir) => isWithin(dir, w.path)))
    .map((w) => {
      const item = { path: w.path, branch: w.branch, detached: w.detached, ahead: null, changedFiles: [] };

      // 이름 있는 브랜치는 저장소 루트에서 조회한다. 워크트리 디렉터리가 이미 사라진
      // prunable 상태여도 브랜치 ref 는 남아 있어 값을 얻을 수 있다.
      const [range, diffRange, opts] = w.branch
        ? [`origin/${base}..${w.branch}`, `origin/${base}...${w.branch}`, { cwd: root }]
        : [`origin/${base}..HEAD`, `origin/${base}...HEAD`, { cwd: w.path }];
      if (w.branch || existsSync(w.path)) {
        const c = git(['rev-list', '--count', range], opts);
        item.ahead = c.code === 0 ? Number(c.out) : null;
        const d = git(['diff', '--name-only', diffRange], opts);
        if (d.code === 0) item.changedFiles = d.out.split('\n').filter(Boolean);
      }
      return item;
    });

  // 기본 브랜치보다 앞선 커밋이 없으면 합칠 것이 없다. 후보에서 자동으로 뺀다.
  // 조용히 버리지 않고 excluded 로 남겨 호출부가 무엇을 걸렀는지 보고할 수 있게 한다.
  // ahead 가 null 인 것은 조회 실패라 "0 개"와 다르다. 모르는 것을 제외하지 않는다.
  const excluded = seen
    .filter((w) => w.ahead === 0)
    .map((w) => ({
      path: w.path,
      branch: w.branch,
      reason: `기본 브랜치(${base})보다 앞선 커밋이 없음 — 합칠 변경이 없다`,
    }));
  const excludedPaths = new Set(excluded.map((w) => w.path));

  const items = seen
    .filter((w) => !excludedPaths.has(w.path))
    .map((w) => {
      const issue = w.branch ? inferIssue(w.branch) : null;
      const key = issue ?? null;
      const evidence = key ? evidenceSummary(root, key) : null;

      const item = {
        path: w.path,
        branch: w.branch,
        detached: w.detached,
        issue,
        // issue-start 가 기록한 진행 범위(--until). null 이면 단계마다 묻는다.
        flow: issue ? readFlowRecord(root, issue) : null,
        issueState: null,
        issueTitle: null,
        issueUrl: null,
        issueError: null,
        pr: null,
        prError: null,
        checks: null,
        ciGate: null,
        evidence: {
          dir: key ? evidenceRel(root, key) : null,
          before: evidence?.before ?? 0,
          after: evidence?.after ?? 0,
          report: evidence?.hasComment ?? false,
        },
        // "해결됐다"는 판정은 서브에이전트가 이슈 완료 기준과 대조해서 내린다.
        // 여기서는 판정에 필요한 재료만 모은다.
        ahead: w.ahead,
        changedFiles: w.changedFiles,
      };

      if (trackerAuth && issue) {
        const found = tracker.issueLookup(issue);
        const j = found.issue;
        if (j) {
          item.issueState = j.state;
          item.issueTitle = j.title;
          item.issueUrl = j.url;
          item.issueKey = j.key;
        } else if (found.missing) item.issueError = 'NOT_FOUND';
        else if (found.notIssue) item.issueError = 'NOT_ISSUE';
        else item.issueError = /TIMEOUT|timed out/i.test(found.error ?? '') ? 'TIMEOUT' : 'QUERY_FAILED';
      }

      // PR 은 코드 호스트 소관이다. 트래커가 Jira 여도 여기는 GitHub 을 본다.
      if (ghAuth && w.branch) {
        const found = gitHost.prLookup(w.branch);
        item.pr = found.pr;
        item.prError = found.error;
        if (item.pr) {
          item.checks = gitHost.prChecks(item.pr.number);
          item.ciGate = ciGate(item.checks, noCi);
        }
      }

      return item;
    });

  // 같은 파일을 건드리는 워크트리끼리 표시한다. 실제 충돌은 merge 로만 알 수 있다.
  for (const a of items) {
    a.overlapsWith = items
      .filter((b) => b !== a && b.changedFiles.some((f) => a.changedFiles.includes(f)))
      .map((b) => b.branch)
      .filter(Boolean);
  }

  console.log(JSON.stringify({
    repoRoot: root,
    baseBranch: base,
    noCi,
    currentBranch: currentBranch(),
    provider: tracker.provider,
    trackerAuth,
    trackerError: trackerCheck.error ?? null,
    ghAuth,
    ghError: ghCheck.error ?? null,
    count: items.length,
    worktrees: items,
    excludedCount: excluded.length,
    excluded,
  }, null, 2));
}

/* -------------------------------------------------------------- base-tree */

/**
 * base 전용 임시 워크트리.
 *
 * "변경 이력을 가져가지 않고 base 로 checkout" 을 사용자의 작업 트리에서 하면
 * 진행 중인 다른 워크트리 작업이 위험해진다. 그래서 별도 트리를 만들어 그 안에서만 움직인다.
 */
function cmdBaseTree(args) {
  const root = repoRoot();
  const target = baseTreePath(root);

  if (args.remove) {
    const error = gitAdmin(root, 'issue-merge base-tree', () => removeTemporaryWorktree(root, target));
    if (error) fail(`base-tree 제거 실패: ${redact(error)}`);
    console.log(JSON.stringify({ removed: true, path: target }, null, 2));
    return;
  }

  const base = detectBase(root, 'origin', args.base);
  let refreshed = false;
  const r = gitAdmin(root, 'issue-merge base-tree', () => {
    git(['fetch', 'origin', base, '--prune'], { cwd: root });
    // 이미 있으면 최신 base 로 맞추기만 한다. 동시에 돈 base-tree 가 lock 을 기다리는 사이 만들었을 수 있어 lock 안에서 본다.
    refreshed = existsSync(target);
    if (refreshed) return git(['checkout', '--detach', `origin/${base}`], { cwd: target });
    mkdirSync(path.dirname(target), { recursive: true });
    return git(['worktree', 'add', '--detach', target, `origin/${base}`], { cwd: root });
  });
  if (refreshed) {
    if (r.code !== 0) fail(`base 워크트리 갱신 실패: ${r.err}`);
    console.log(JSON.stringify({ path: target, created: false, base, refreshed: true }, null, 2));
    return;
  }
  if (r.code !== 0) fail(`base 워크트리 생성 실패: ${r.err}`);
  console.log(JSON.stringify({
    path: target, created: true, base,
    note: '통합 작업은 이 경로에서 수행한다. 끝나면 base-tree --remove 로 정리한다.',
  }, null, 2));
}

/* --------------------------------------------------------------- plan-dir */

function cmdPlanDir(raws) {
  const root = repoRoot();
  if (!raws.length) usageError('이슈 번호가 하나 이상 필요하다 (예: plan-dir 16 21 53 64)');
  const numbers = raws.map(parseIssueNumber);
  const bad = raws.filter((_, i) => !numbers[i]);
  if (bad.length) usageError(`plan-dir 는 1 이상의 이슈 번호만 받는다: ${bad.join(' ')}`);
  setTerminalTitle(`merge ${numbers.map((number) => `#${number}`).join(' ')}`);
  const name = [...numbers].sort((a, b) => a - b).join('-');
  const dir = path.join(root, WORKSPACE_DIR, 'merge', name);
  mkdirSync(dir, { recursive: true });
  console.log(JSON.stringify({
    dir,
    rel: path.relative(root, dir).split(path.sep).join('/'),
    planFile: path.join(dir, 'plan.md'),
    reviewFile: path.join(dir, 'review.md'),
    issues: numbers,
    note: '.issue/merge/** 는 무시되는 경로다. 계획 문서는 커밋되지 않는다.',
  }, null, 2));
}

/* -------------------------------------------------------------- preflight */

// 도구가 다시 만들어 주는 파일들. 충돌해도 헌크를 손으로 합칠 대상이 아니다.
const GENERATED = [
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|npm-shrinkwrap\.json)$/,
  /(^|\/)(Cargo\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/,
  /(^|\/)(dist|build|out|coverage|\.next|\.nuxt|__snapshots__)\//,
];

/** 경로 모양만 본다. 파일 내용으로 판단하지 않는다. */
function conflictKind(p) {
  return GENERATED.some((re) => re.test(p)) ? 'generated' : 'content';
}

/**
 * merge 를 실제로 하지 않고 충돌 파일을 확정한다.
 *
 * `git merge-tree --write-tree` 는 워킹트리와 인덱스를 전혀 건드리지 않고 합친 결과 트리를
 * 만들어 본다. 그래서 base 브랜치도, 사용자의 작업 트리도 안전하다.
 *
 * `--onto` 로 앞선 preflight 가 출력한 `commit` 을 넘기면 계획한 순서대로 누적해 볼 수 있다.
 * "앞의 merge 가 뒤의 기준선을 바꾼다"를 merge 전에 잡아내는 유일한 방법이다.
 * 넘기는 것은 **커밋**이다 — merge-tree 는 공통 조상을 찾아야 하므로 tree 만으로는 합칠 수 없다.
 * 그래서 깨끗하게 합쳐졌을 때만 결과 트리를 커밋으로 감싸 `commit` 으로 내보낸다.
 * 충돌이 난 회차는 체인이 끊긴다 — 해소가 먼저다.
 */
function cmdPreflight(args) {
  const root = repoRoot();
  if (!args.branch) usageError('preflight 에 --branch <브랜치> 가 필요하다');
  const base = detectBase(root, 'origin', args.base);
  const onto = args.onto || `origin/${base}`;

  gitAdmin(root, 'issue-merge preflight', () => git(['fetch', 'origin', base, '--prune'], { cwd: root }));

  const oid = {};
  for (const [name, ref] of [['onto', onto], ['branch', args.branch]]) {
    const v = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root });
    if (v.code !== 0) fail(`커밋으로 해석할 수 없다: ${ref} (--onto 에는 앞선 preflight 의 commit 값을 넘긴다)`);
    oid[name] = v.out;
  }
  const cumulative = oid.onto !== git(['rev-parse', `origin/${base}`], { cwd: root }).out;

  const r = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', oid.onto, oid.branch], { cwd: root });
  const [first, ...paths] = r.out.split('\n');
  const treeOk = /^[0-9a-f]{40,64}$/.test(first || '');

  // exit 0 = 깨끗함, 1 = 충돌. 다만 인자를 합칠 수 없을 때도 1 이 나오므로
  // 트리 줄이 안 나왔으면 충돌이 아니라 실패다. 0건을 "충돌 없음"으로 착각하면 안 된다.
  if (!treeOk) {
    const fb = preflightViaWorktree(root, oid.onto, oid.branch);
    console.log(JSON.stringify({
      branch: args.branch, onto, ...fb, commit: null, via: 'worktree',
      mergeTreeError: redact(r.err || r.out || null),
      report: conflictReport(root, oid, { ...fb, via: 'worktree' }, cumulative),
    }, null, 2));
    if (!fb.clean) process.exitCode = 1;
    return;
  }

  const conflicts = paths.filter(Boolean).map((p) => ({ path: p, kind: conflictKind(p) }));
  const clean = r.code === 0;
  const report = conflictReport(root, oid, { clean, conflicts, via: 'merge-tree' }, cumulative);

  // 다음 회차가 이어 볼 수 있도록 결과 트리를 커밋으로 감싼다. 어떤 ref 도 움직이지 않는다.
  let chain = null;
  if (clean) {
    const c = git([
      '-c', 'user.name=issue-merge', '-c', 'user.email=issue-merge@local',
      'commit-tree', first, '-p', oid.onto, '-p', oid.branch,
      '-m', `preflight: ${args.branch} onto ${onto}`,
    ], { cwd: root });
    chain = c.code === 0 ? c.out : null;
  }

  console.log(JSON.stringify({
    branch: args.branch,
    onto,
    clean,
    tree: first,
    commit: chain,
    conflicts,
    conflictCount: conflicts.length,
    via: 'merge-tree',
    report,
    note: clean
      ? 'commit 값을 다음 preflight 의 --onto 로 넘기면 계획 순서대로 누적 확인이 된다.'
      : '충돌이 남아 있어 누적 체인을 이을 수 없다. resolve 로 먼저 해소한다.',
  }, null, 2));
  if (!clean) process.exitCode = 1;
}

/**
 * merge-tree 를 쓸 수 없을 때의 폴백.
 * 버리는 detached 워크트리에서 시험 merge 하고 즉시 되돌린다. base-tree 는 건드리지 않는다.
 * 시험 경로가 하나라서 만들기부터 지우기까지 git-admin lock 안에서 한다. 동시에 돈 preflight 가 서로의 시험 워크트리를 지우지 않는다.
 */
function preflightViaWorktree(root, onto, branch) {
  const probe = path.join(root, WORKSPACE_DIR, 'merge', '.preflight');
  const outcome = gitAdmin(root, 'issue-merge preflight', () => {
    const cleanupError = removeTemporaryWorktree(root, probe);
    if (cleanupError) return { error: cleanupError };

    mkdirSync(path.dirname(probe), { recursive: true });
    const add = git(['worktree', 'add', '--detach', probe, onto], { cwd: root });
    if (add.code !== 0) return { error: add.err };

    try {
      const m = git(['merge', '--no-commit', '--no-ff', branch], { cwd: probe });
      const conflicts = m.code === 0 ? [] : git(['diff', '--name-only', '--diff-filter=U'], { cwd: probe })
        .out.split('\n').filter(Boolean).map((p) => ({ path: p, kind: conflictKind(p) }));
      git(['merge', '--abort'], { cwd: probe });
      return { clean: m.code === 0, tree: null, conflicts, conflictCount: conflicts.length };
    } finally {
      const error = removeTemporaryWorktree(root, probe);
      if (error) console.error(`! 시험 워크트리 제거 실패: ${redact(error)}`);
    }
  });
  if (outcome.error !== undefined) fail(`시험 워크트리 준비 실패: ${outcome.error}`);
  return outcome;
}

// 뒤로 갈수록 위험하다. 보고 전체의 classification 은 항목 중 가장 뒤에 있는 값이다.
const CLASSIFICATIONS = ['none-detected', 'unknown', 'potential', 'confirmed'];

function finding(level, classification, fields) {
  return {
    level, path: null, conflictType: null, classification, confidence: null,
    source: 'not-analyzed', supportingEvidence: [], requiredTests: [], ...fields,
  };
}

/**
 * 설계 18.3 의 네 단계를 항목으로 낸다. 스크립트가 사실로 확정할 수 있는 것은 파일 겹침과 Git 충돌뿐이다.
 * 의미적 위험과 검증은 분석하지 않았으므로 unknown 이다. merge 가 깨끗해도 none-detected 로 올리지 않는다.
 * 겹침은 충돌이 아니므로 potential 까지만 간다. confirmed 는 merge-tree 가 낸 충돌에만 붙는다.
 */
function conflictReport(root, oid, { clean, conflicts, via }, cumulative) {
  const mb = git(['merge-base', oid.onto, oid.branch], { cwd: root });
  const baseSha = mb.code === 0 ? mb.out : null;
  const changed = (tip) => {
    if (!baseSha) return null;
    const d = git(['diff', '--name-only', '--no-renames', baseSha, tip], { cwd: root });
    return d.code === 0 ? d.out.split('\n').filter(Boolean) : null;
  };
  const changedFiles = changed(oid.branch);
  const ontoFiles = changed(oid.onto);
  const overlappingFiles = changedFiles && ontoFiles ? changedFiles.filter((p) => ontoFiles.includes(p)) : null;
  const tool = via === 'merge-tree' ? 'git merge-tree' : '시험 워크트리 git merge --no-commit';
  const simulation = `${tool} ${oid.onto} ${oid.branch}${cumulative ? ' (누적 시뮬레이션)' : ''}`;
  const conflicted = new Set(conflicts.map((c) => c.path));

  const findings = conflicts.map((c) => finding('git-conflict', 'confirmed', {
    path: c.path, conflictType: c.kind, confidence: 'high', source: 'git',
    supportingEvidence: [`${simulation}: 충돌`],
  }));
  if (clean) {
    findings.push(finding('git-conflict', 'none-detected', { source: 'git', supportingEvidence: [`${simulation}: 깨끗함`] }));
  } else if (conflicts.length === 0) {
    // 충돌 파일 없이 실패한 merge 는 비교 자체를 못 한 것이다. 깨끗하다고 보고하면 거짓 안심이 된다.
    findings.push(finding('git-conflict', 'unknown', { supportingEvidence: [`${simulation}: 충돌 파일 없이 실패함`] }));
  }
  if (!overlappingFiles) {
    const why = baseSha ? `${baseSha} 기준 git diff 가 실패함` : '공통 조상을 찾지 못함';
    findings.push(finding('file-overlap', 'unknown', { supportingEvidence: [`${why}. 변경 파일을 비교하지 못함`] }));
  } else {
    const overlapOnly = overlappingFiles.filter((p) => !conflicted.has(p));
    for (const p of overlapOnly) {
      findings.push(finding('file-overlap', 'potential', {
        path: p, conflictType: conflictKind(p) === 'generated' ? 'generated' : 'overlap', confidence: 'low', source: 'git',
        supportingEvidence: [`양쪽이 ${baseSha} 이후 이 파일을 바꿨고 ${simulation} 는 이 파일에서 충돌하지 않음`],
      }));
    }
    if (overlappingFiles.length === 0) {
      findings.push(finding('file-overlap', 'none-detected', { source: 'git', supportingEvidence: [`${baseSha} 이후 양쪽이 함께 바꾼 파일 없음`] }));
    }
  }
  findings.push(
    finding('semantic', 'unknown', { supportingEvidence: ['preflight 는 의미 분석을 하지 않는다'] }),
    finding('verification', 'unknown', { supportingEvidence: ['preflight 는 정적 분석·빌드·테스트를 돌리지 않는다'] }),
  );

  const rank = Math.max(...findings.map((f) => CLASSIFICATIONS.indexOf(f.classification)));
  return {
    baseSha, ontoSha: oid.onto, headSha: oid.branch, cumulative,
    changedFiles, overlappingFiles, findings, classification: CLASSIFICATIONS[rank],
  };
}

/* ---------------------------------------------------------------- resolve */

const MAX_SCAN = 1024 * 1024;

// 한쪽에만 있는 경로(삭제·이름 변경·디렉터리/파일)는 마커가 없다. 남길지 지울지는 사람이 정하므로 마커 수로 판정하지 않는다.
const DECISION_KINDS = new Set(['deleted-by-us', 'deleted-by-them', 'both-deleted', 'added-by-us', 'added-by-them']);

/** index stage 조합으로 종류를 정한다. 1 = 공통 조상, 2 = 이 브랜치(HEAD), 3 = 들어오는 쪽. */
function unmergedKind(p, stages) {
  const [base, ours, theirs] = ['1', '2', '3'].map((s) => stages.has(s));
  if (ours && theirs) {
    if (conflictKind(p) === 'generated') return 'generated';
    return base ? 'content' : 'both-added';
  }
  if (ours) return base ? 'deleted-by-them' : 'added-by-us';
  if (theirs) return base ? 'deleted-by-us' : 'added-by-them';
  return 'both-deleted';
}

function unmergedEntries(wt) {
  const stages = new Map();
  for (const rec of git(['ls-files', '-u', '-z'], { cwd: wt }).out.split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t');
    const [meta, p] = [rec.slice(0, tab), rec.slice(tab + 1)];
    if (!stages.has(p)) stages.set(p, new Set());
    stages.get(p).add(meta.split(' ')[2]);
  }
  return [...stages].map(([p, s]) => ({ path: p, kind: unmergedKind(p, s) }));
}

/** 충돌 마커가 남은 파일과 각 마커의 줄 번호. 1MB 초과 파일은 내용을 읽지 않는다. */
function scanMarkers(wt, entries) {
  return entries.map((e) => {
    const full = path.join(wt, e.path);
    if (!existsSync(full)) return { ...e, hunks: [], unreadable: '파일이 없음' };
    if (statSync(full).size > MAX_SCAN) return { ...e, hunks: [], unreadable: '1MB 초과 — 직접 열어 확인' };
    const lines = readFileSync(full, 'utf8').split('\n');
    const hunks = lines.reduce((acc, l, i) => (l.startsWith('<<<<<<<') ? [...acc, i + 1] : acc), []);
    return { ...e, hunks };
  });
}

/**
 * git 이 이 경로에 찍는 충돌 마커 줄. 길이는 conflict-marker-size 속성(기본 7)과 정확히 같다.
 * zdiff3 의 공통 조상 구간(|||||||)도 포함한다.
 */
function markerLine(wt, file) {
  const size = Number(/: conflict-marker-size: (\d+)$/m.exec(git(['check-attr', 'conflict-marker-size', '--', file], { cwd: wt }).out)?.[1]) || 7;
  return new RegExp(`^(?:<{${size}}|\\|{${size}}|>{${size}})(?:[ \\r]|$)|^={${size}}\\r?$`);
}

/**
 * rev 에서 이 파일에 해당하는 경로. 이름이 바뀐 충돌이면 반대쪽이 옮겨 온 원래 경로다. 찾지 못하면 null.
 */
function pathIn(wt, rev, file) {
  const has = (p) => git(['cat-file', '-e', `${rev}:${p}`], { cwd: wt }).code === 0;
  if (has(file)) return file;
  const base = git(['merge-base', 'HEAD', 'MERGE_HEAD'], { cwd: wt }).out;
  for (const side of ['HEAD', 'MERGE_HEAD']) {
    const fields = git(['diff', '-M', '--name-status', '-z', base, side], { cwd: wt }).out.split('\0');
    for (let i = 0; i < fields.length; i += /^[RC]/.test(fields[i]) ? 3 : 2) {
      if (/^R/.test(fields[i]) && fields[i + 2] === file && has(fields[i + 1])) return fields[i + 1];
    }
  }
  return null;
}

/**
 * 작업 트리 파일에서 rev 쪽 같은 파일에 없던(새로 생긴) 줄. 작업 트리 쪽 줄 번호 → 내용. diff 가 실패하면 null.
 * 이름이 바뀐 경로도 비교하게 blob 끼리 비교하고, 사용자 설정(-diff 속성, diff.interHunkContext 등)이
 * 헌크 모양을 바꾸지 않게 옵션을 고정한다. rev 에 그 파일이 없으면 비교할 수 없어 빈 결과다.
 */
function addedLines(wt, rev, file, work) {
  const src = pathIn(wt, rev, file);
  if (!src) return new Map();
  const r = git(['diff', '-U0', '--inter-hunk-context=0', '--text', '--no-color', '--no-ext-diff', '--no-textconv', `${rev}:${src}`, work], { cwd: wt });
  if (r.code !== 0) return null;
  const added = new Map();
  let next = 0;
  for (const line of r.out.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) next = Number(hunk[1]);
    else if (next && line.startsWith('+')) added.set(next++, line.slice(1));
  }
  return added;
}

/**
 * 해소 결과에 남은 충돌 마커의 줄 번호. 두 규칙 중 하나라도 걸리면 남은 것으로 본다.
 * 위치: 양쪽 어디에도 없던 줄(HEAD·MERGE_HEAD 양쪽 diff 가 같은 줄을 새 줄로 본다) 가운데 마커 모양인 것.
 * 개수: 결과의 마커 모양 줄이 양쪽 원본이 가질 수 있는 수보다 많다. 한쪽 원본 전체, 또는 양쪽이 더한 것(공통 조상분은 한 번)을
 *   넘으면 걸린다. diff 정렬이 갈려 위치 규칙이 놓친 경우를 막는다.
 * 문서 예시처럼 한쪽에서 온 마커 모양 줄은 어느 규칙에도 걸리지 않는다. 판정할 수 없으면 unreadable 이다.
 */
function leftoverMarkers(wt, file) {
  const marker = markerLine(wt, file);
  const work = git(['hash-object', '-w', '--', file], { cwd: wt });
  const ours = work.code === 0 && addedLines(wt, 'HEAD', file, work.out);
  const theirs = work.code === 0 && addedLines(wt, 'MERGE_HEAD', file, work.out);
  if (!ours || !theirs) return { markers: [], unreadable: 'git diff 실패 — 직접 열어 확인' };
  const placed = [...ours].filter(([n, text]) => theirs.has(n) && marker.test(text)).map(([n]) => n);
  if (placed.length) return { markers: placed };
  const lines = (text) => text.split('\n').reduce((acc, l, i) => (marker.test(l) ? [...acc, i + 1] : acc), []);
  const count = (rev) => {
    const src = rev && pathIn(wt, rev, file);
    return src ? lines(git(['show', `${rev}:${src}`], { cwd: wt }).out).length : 0;
  };
  const result = lines(readFileSync(path.join(wt, file), 'utf8'));
  const [head, merge] = [count('HEAD'), count('MERGE_HEAD')];
  const base = count(git(['merge-base', 'HEAD', 'MERGE_HEAD'], { cwd: wt }).out);
  return { markers: result.length > Math.max(head, merge, head + merge - base) ? result : [] };
}

/**
 * 이번 merge 에서 git 이 충돌로 기록한 경로(MERGE_MSG 의 Conflicts 목록) 가운데 git add 로 unmerged 에서 빠진 것.
 * add 한 뒤에도 해소 결과에 마커가 남았는지 다시 보게 한다. 충돌 없이 합쳐진 경로와 해소하며 지운 경로는 보지 않는다.
 */
function stagedConflicts(wt, unmerged) {
  const file = path.resolve(wt, git(['rev-parse', '--git-path', 'MERGE_MSG'], { cwd: wt }).out);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  // 주석 문자열은 core.commentChar·core.commentString 을 따른다(기본 #).
  const start = lines.findIndex((l) => /^\S+ Conflicts:$/.test(l));
  if (start < 0) return [];
  const mark = lines[start].slice(0, lines[start].indexOf(' '));
  const listed = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(mark)) break;
    if (line.startsWith(`${mark}\t`)) listed.push(line.slice(mark.length + 1));
  }
  const skip = new Set(unmerged.map((e) => e.path));
  return listed
    .filter((p) => !skip.has(p) && existsSync(path.join(wt, p)) && statSync(path.join(wt, p)).isFile())
    .map((p) => ({ path: p, kind: 'content' }));
}

/**
 * merge 를 커밋한 뒤 critic 요구로 고친 추적 파일에서 HEAD 에 없던 마커 줄. 보정 커밋에 마커가 실리지 않게 한다.
 * 진행 중인 merge 가 있으면 위의 충돌 경로 검사가 맡는다.
 */
function revisionMarkers(wt) {
  if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt }).code === 0) return [];
  return git(['diff', '--no-renames', '--name-only', '-z', 'HEAD'], { cwd: wt }).out.split('\0').filter(Boolean)
    .filter((p) => existsSync(path.join(wt, p)) && statSync(path.join(wt, p)).isFile())
    .map((p) => {
      const marker = markerLine(wt, p);
      // 보정에서 새로 add 한 파일은 HEAD 에 비교할 내용이 없어 모든 줄이 새 줄이다.
      if (git(['cat-file', '-e', `HEAD:${p}`], { cwd: wt }).code !== 0) {
        const lines = readFileSync(path.join(wt, p), 'utf8').split('\n');
        return { path: p, kind: 'content', markers: lines.reduce((acc, l, i) => (marker.test(l) ? [...acc, i + 1] : acc), []) };
      }
      const work = git(['hash-object', '-w', '--', p], { cwd: wt });
      const added = work.code === 0 && addedLines(wt, 'HEAD', p, work.out);
      if (!added) return { path: p, kind: 'content', markers: [], unreadable: 'git diff 실패 — 직접 열어 확인' };
      return { path: p, kind: 'content', markers: [...added].filter(([, text]) => marker.test(text)).map(([n]) => n) };
    })
    .filter((f) => f.unreadable || f.markers.length);
}

/** 들어오는 쪽에서 이 파일을 건드린 커밋. resolver 가 반대편 의도를 요약이 아니라 커밋으로 읽게 한다. */
function withIncoming(wt, files) {
  return files.map((f) => ({
    ...f,
    incoming: git(['--literal-pathspecs', 'log', '--format=%h %s', 'HEAD..MERGE_HEAD', '--', f.path], { cwd: wt }).out.split('\n').filter(Boolean),
  }));
}

/**
 * 충돌을 작업 브랜치 쪽에서 해소할 판을 깐다.
 *
 * base 를 작업 브랜치로 끌어와 merge 하므로, 해소 결과는 그 브랜치의 커밋이 된다.
 * base 브랜치도 base-tree 도 바뀌지 않고, 해소된 브랜치는 이후 gh pr merge 로 깨끗이 들어간다.
 *
 * 이 명령은 충돌 지점만 알려주고 멈춘다. 헌크를 어떻게 합칠지는 서브에이전트가 정한다.
 */
function cmdResolve(args) {
  if (!args.worktree) usageError('resolve 에 --worktree <경로> 가 필요하다');
  const wt = path.resolve(args.worktree);
  if (!existsSync(wt)) fail(`워크트리를 찾을 수 없다: ${wt}`);
  // resolver 가 다녀간 워크트리일 수 있다. 시작·진행 보고·--continue·--abort 모두 워크트리 lock 을 쥐고 첫 git 호출 전에 기록을 본다.
  // lock 은 이 명령이 끝날 때까지 쥔다. 그 사이 같은 워크트리에서 resolver 나 다른 resolve 가 돌지 못한다.
  withResolverHandoff(wt, { operation: 'issue-merge resolve', pushing: Boolean(args.continue && args.push) }, (history, held) => resolveLocked(args, wt, history, held));
}

function resolveLocked(args, wt, history, held) {
  const refusedByHistory = handoffError(args.continue, history);
  if (refusedByHistory) fail(refusedByHistory);
  if (codexExpected(wt)) {
    const refused = hostGitError(wt);
    if (refused) fail(refused);
  }
  const root = repoRoot();
  if (wt === baseTreePath(root)) fail('base 워크트리에서는 해소하지 않는다. 작업 브랜치의 워크트리를 지정한다.');

  const branch = currentBranch(wt);
  // detached 면 push 대상이 없다. 해소해도 PR 에 반영되지 않으므로 시작하지 않는다.
  if (!branch) fail(`detached 상태의 워크트리다: ${wt} — 브랜치를 체크아웃한 뒤 다시 실행한다.`);
  // 워크트리 lock 을 쥔 채로는 앞 순서인 설정 lock 을 잡을 수 없다. 판별한 base 는 inventory·preflight 가 기록한다.
  const base = detectBase(root, 'origin', args.base, { persist: false });

  if (args.abort) {
    const r = git(['merge', '--abort'], { cwd: wt });
    if (r.code === 0) {
      try { clearMergeConflictEvidence(wt); } catch { console.error('! 병합 충돌 증거를 정리하지 못했다.'); }
    }
    console.log(JSON.stringify({ aborted: r.code === 0, worktree: wt, branch, reason: r.code === 0 ? null : redact(r.err) }, null, 2));
    if (r.code !== 0) process.exitCode = 1;
    return;
  }

  // 사용자 정보가 없으면 git merge 는 충돌을 보기도 전에, commit 은 해소를 담지 못하고 멈춘다. 원인을 먼저 알린다.
  const ident = git(['var', 'GIT_COMMITTER_IDENT'], { cwd: wt });
  if (ident.code !== 0) {
    fail(`git 사용자 정보(user.name·user.email)가 없어 merge 커밋을 만들 수 없다. git config user.name·user.email 을 설정한 뒤 다시 실행한다: ${(ident.err || ident.out).split('\n')[0]}`);
  }

  if (args.continue) {
    const refused = hostGitError(wt);
    if (refused) fail(refused);
    const entries = unmergedEntries(wt);
    const left = [...entries, ...stagedConflicts(wt, entries)]
      .map((e) => {
        if (DECISION_KINDS.has(e.kind)) return e;
        if (!existsSync(path.join(wt, e.path))) return { ...e, unreadable: '파일이 없음' };
        return { ...e, ...leftoverMarkers(wt, e.path) };
      })
      .filter((f) => DECISION_KINDS.has(f.kind) || f.unreadable || f.markers.length)
      .concat(revisionMarkers(wt));
    if (left.length) {
      console.log(JSON.stringify({
        committed: false, worktree: wt, branch,
        reason: '해소되지 않은 충돌이 남아 있다. 마커를 전부 지우고, 한쪽에만 있는 경로(deleted-by-*, added-by-*, both-deleted)는 승인받은 뒤 git add(남김) 또는 git rm(지움)으로 정한 다음 다시 실행한다.',
        remaining: left,
      }, null, 2));
      process.exit(1);
    }
    if (args.push) {
      continuePush(root, wt, branch, held);
      return;
    }
    const error = commitResolution(wt);
    if (error) fail(error);
    console.log(JSON.stringify({
      committed: true, worktree: wt, branch, pushed: null, autoProceed: autoProceed(),
      note: '아직 push 하지 않았다. critic PASS 이거나 승인받은 뒤 approve --operation conflict-push 로 기록하고 --continue --push 로 올린다.',
    }, null, 2));
    return;
  }

  // 진행 중인 merge 가 이미 있으면 그 상태를 그대로 보고한다. 덮어쓰지 않는다.
  const inProgress = existsSync(path.join(git(['rev-parse', '--absolute-git-dir'], { cwd: wt }).out, 'MERGE_HEAD'));
  if (inProgress) {
    const files = withIncoming(wt, scanMarkers(wt, unmergedEntries(wt)));
    console.log(JSON.stringify({
      worktree: wt, branch, base, started: false, alreadyInProgress: true,
      clean: files.length === 0, conflicts: files, conflictCount: files.length,
    }, null, 2));
    return;
  }

  // 추적하지 않는 파일은 merge 를 막지 않는다. 앞선 해소의 검사 산출물이 남아 있어도 다시 시작할 수 있다.
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], { cwd: wt }).out;
  if (dirty) {
    console.log(JSON.stringify({
      worktree: wt, branch, started: false,
      reason: '저장 안 된 변경이 있다. 먼저 커밋하거나 치운 뒤 다시 실행한다.',
      dirty: dirty.split('\n').filter(Boolean),
    }, null, 2));
    process.exit(1);
  }

  try { clearMergeConflictEvidence(wt); } catch { fail('이전 병합 충돌 증거를 정리하지 못했다.'); }
  gitAdmin(wt, 'issue-merge resolve', () => git(['fetch', 'origin', base, '--prune'], { cwd: wt }));
  // zdiff3 는 마커에 공통 조상을 함께 찍는다. 조상이 없으면 어느 쪽이 무엇을 바꿨는지 알 수 없다.
  const m = git(['-c', 'merge.conflictStyle=zdiff3', 'merge', '--no-edit', '--no-rerere-autoupdate', `origin/${base}`], { cwd: wt });
  if (m.code === 0) {
    console.log(JSON.stringify({
      worktree: wt, branch, base, started: true, clean: true,
      conflicts: [], conflictCount: 0,
      note: '충돌 없이 최신 base 를 받았다. 해소할 것이 없다.',
    }, null, 2));
    return;
  }

  const files = withIncoming(wt, scanMarkers(wt, unmergedEntries(wt)));
  if (!files.length) {
    git(['merge', '--abort'], { cwd: wt });
    fail(`merge 가 실패했지만 충돌 파일이 없다. 되돌렸다: ${m.err || m.out}`);
  }
  try { recordMergeConflictEvidence(wt); } catch { fail('최초 병합 충돌 증거를 기록하지 못했다. 병합은 진행 중이다.'); }
  console.log(JSON.stringify({
    worktree: wt, branch, base, started: true, clean: false,
    conflicts: files, conflictCount: files.length,
    note: 'merge 를 진행 중 상태로 멈춰 두었다. 해소 후 --continue, 되돌리려면 --abort.',
  }, null, 2));
  process.exitCode = 1;
}

/** --continue 로 merge 를 커밋한 뒤 critic 요구로 고친 내용을 담는 보정 커밋의 메시지. */
const REVISION_MESSAGE = 'fix(merge): critic 지적에 따라 충돌 해소 보정';

/**
 * resolver 실행 기록(Journal)으로 이 워크트리에서 호스트 git 을 이어서 돌려도 되는지 본다(#573). 안 되면 오류 문장. git 을 부르지 않는다.
 * 사후 보호 확인이 통과로 남지 않은 실행이 있었으면 resolve 의 어떤 형태도 진행하지 않는다. 해소를 이어받는 명령(--continue,
 * --continue --push, 보정 커밋)은 최근 실행이 통과로 기록됐고 지금 HEAD·진행 중인 merge 가 그 기록과 같을 때만 진행한다.
 * 실행 계열과 무관하다. 워크트리 lock 을 잡지 못했으면(다른 실행 중) 기록을 보지 않고 멈춘다.
 */
function handoffError(continuing, history) {
  if (history.busy) return `같은 워크트리의 다른 실행이 끝났는지 확인하지 못해 진행하지 않았다: ${history.reason}. ${handoffAction(history)}`;
  if (history.blocked) return `resolver 의 사후 보호 확인이 통과로 기록되지 않아 진행하지 않았다: ${history.reason}. ${handoffAction(history)}`;
  if (continuing && !history.ok) {
    return `통과로 기록된 resolver 실행을 확인하지 못해 진행하지 않았다: ${history.reason}. 진행 중인 merge 는 resolve --abort 로 되돌리고 resolve 와 resolver run 으로 다시 시작한다.`;
  }
  return null;
}

/**
 * resolver 뒤에 이 워크트리에서 호스트 git 을 돌려도 되는지 지금 상태로 한 번 더 본다(#573). 안 되면 오류 문장.
 * 실행 기록 확인(handoffError)과 별개의 이중 방어다. resolver 가 codex 로 정해지는 환경이면 모델 호출 전과
 * 같은 점검(codexGuard)을 처음부터 다시 하고, git 없이 보는 단계에서 막히면 git 을 한 번도 부르지 않는다.
 * 그 밖의 환경에서는 추적 경로 자리의 중첩 저장소만 본다. git add -u 가 그것을 gitlink 로 기록하면 이후 git 이 그 저장소의
 * 설정을 실행한다. 추적 경로와 무관한 저장소(무시된 node_modules 등)는 막지 않는다.
 */
function hostGitError(wt) {
  const handoff = '이 워크트리에서 git 명령을 돌리지 말고 사람에게 넘긴다.';
  if (codexExpected(wt)) {
    const { failure } = codexGuard(wt);
    return failure ? `호스트 git 보호 점검을 통과하지 못해 진행하지 않았다(${failure.errorCode}): ${failure.error} ${handoff}` : null;
  }
  let nested;
  try {
    nested = nestedRepo(wt, trackedPaths(wt));
  } catch (error) {
    nested = `확인할 수 없음 (${error.code || error.message})`;
  }
  return nested ? `추적 경로 자리에 중첩 git 저장소가 있어 커밋하지 않았다: ${nested}. ${handoff}` : null;
}

/** 추적 중인 파일만 담는다. 의미 충돌 수정·재생성한 생성물은 들어가고, 검사가 남긴 새 파일은 빠진다. */
function commitResolution(wt) {
  const history = resolverHandoff(wt);
  const refused = handoffError(true, history) ?? hostGitError(wt);
  if (refused) return refused;
  // --continue 로 merge 를 이미 커밋했고 그 뒤 바뀐 추적 파일이 없으면 커밋할 것이 없다. 실패가 아니다.
  // git 출력 문구는 untracked 유무와 언어 설정에 따라 바뀌므로 상태로 판정한다.
  const merging = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: wt }).code === 0;
  if (!merging) {
    if (git(['diff', '--quiet', 'HEAD'], { cwd: wt }).code === 0) return null;
    // merge 를 이미 커밋한 뒤 critic 요구로 고친 내용만 보정 커밋으로 남긴다. HEAD 가 해소 merge 커밋이나
    // 그 위의 보정 커밋이 아니면 해소와 무관한 변경이므로 건드리지 않는다.
    const afterMerge = git(['rev-parse', '-q', '--verify', 'HEAD^2'], { cwd: wt }).code === 0
      || git(['log', '-1', '--format=%s'], { cwd: wt }).out === REVISION_MESSAGE;
    if (!afterMerge) return '진행 중인 merge 도, 해소한 merge 커밋도 없다. 이 변경은 충돌 해소와 무관하므로 커밋하지 않았다. 직접 커밋하거나 치운 뒤 다시 실행한다.';
  }
  const add = git(['add', '-u'], { cwd: wt });
  if (add.code !== 0) return `git add 실패: ${add.err}`;
  // merge 커밋은 고치지 않는다. 보정은 MERGE_MSG 가 없어 --no-edit 로는 메시지가 비므로 정해진 메시지를 쓴다.
  const c = git(['commit', ...(merging ? ['--no-edit'] : ['-m', REVISION_MESSAGE])], { cwd: wt });
  if (c.code === 0 && merging) {
    try { clearMergeConflictEvidence(wt); } catch { console.error('! 병합 충돌 증거를 정리하지 못했다.'); }
  }
  if (c.code !== 0) return `커밋 실패: ${c.err || c.out}`;
  // 확인한 통과 기록 위에서 호스트가 HEAD 를 옮겼다. 뒤따르는 --continue --push·보정 커밋이 이 상태를 기록에서 찾게 한다.
  try {
    recordResolverPass(wt, history.runner);
  } catch (error) {
    console.error(`! 커밋한 상태를 Journal 에 기록하지 못했다(${redact(error.message)}). 다음 --continue 는 resolver 를 다시 돌린 뒤에만 진행된다.`);
  }
  return null;
}

/**
 * critic 이 본 해소 내용 그대로일 때만 커밋하고 push 한다. push 는 force 가 아니라서 원격이 앞서 있으면 거부된다.
 * issue·worktree lock 은 cmdResolve 가 첫 git 호출 전에 잡아 held 로 넘긴다. 여기서 다시 잡지 않는다.
 */
function continuePush(root, wt, branch, held) {
  const matches = (state) => (t) => {
    if (t.worktree !== state?.worktree) return 'other-worktree';
    if (t.branch !== branch) return 'other-branch';
    if (t.expectedHeadSha !== state.expectedHeadSha || t.expectedMergeHead !== state.expectedMergeHead) return 'other-head';
    return t.expectedDiffDigest === state.expectedDiffDigest || 'other-content';
  };
  const approval = findApproval(root, 'conflict-push', matches(conflictPushState(wt)));
  if (!approval.target) hold('CONFLICT_PUSH_APPROVAL_REQUIRED', { committed: false, pushed: false, worktree: wt, branch, rejected: approval.rejected });
  const issue = inferIssue(branch);
  if (issue !== held.issue) fail(`lock 을 잡을 때 읽은 브랜치의 이슈(${held.issue ?? '없음'})와 지금 브랜치 ${branch} 의 이슈가 달라 push 하지 않았다. 다시 실행한다.`);
  const outcome = guarded(root, {
    locks: [],
    journal: { operationType: 'conflict-push', idempotencyKey: `conflict-push:${approval.target.expectedDiffDigest}`, issueId: issue, branch, worktreePath: approval.target.worktree },
  }, () => (matches(conflictPushState(wt))(approval.target) === true ? null : { holdCode: 'CONFLICT_PUSH_APPROVAL_REQUIRED' }), () => {
    const error = commitResolution(wt);
    if (error) return { status: 'failed', update: { errorCode: 'COMMIT_FAILED', errorSummary: error }, result: { error } };
    const head = git(['rev-parse', 'HEAD'], { cwd: wt }).out;
    const p = pushTracked(wt, 'origin', { ref: `refs/heads/${branch}`, src: 'HEAD' });
    const remote = git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: wt }).out.split(/\s/)[0] || null;
    if (p.code === 0 && remote === head) return { status: 'completed', update: { headAfter: head }, result: { pushed: true, trackingError: p.trackingError } };
    if (p.code !== 0 && remote !== head) return { status: 'failed', update: { errorCode: 'PUSH_FAILED', errorSummary: p.err || p.out }, result: { pushed: false, reason: p.err || p.out } };
    return { status: 'recovery-required', update: { errorCode: 'PUSH_NOT_OBSERVED', observedState: { remote, head } }, result: { pushed: p.code === 0, reason: p.err || p.out || null } };
  });
  if (outcome.holdCode) hold(outcome.holdCode, { committed: false, pushed: false, worktree: wt, branch, approvalId: approval.record.approvalId, ...redact(outcome.facts) });
  if (outcome.result.error) fail(outcome.result.error);
  console.log(JSON.stringify({
    committed: true, worktree: wt, branch, pushed: outcome.result.pushed, autoProceed: autoProceed(),
    approvalId: approval.record.approvalId, reason: redact(outcome.result.reason ?? null), note: null,
    ...(outcome.result.trackingError ? { trackingError: outcome.result.trackingError } : {}),
  }, null, 2));
  if (!outcome.result.pushed) process.exit(1);
}

/* ------------------------------------------------------------------ merge */

/** gh 출력에서 실패 원인을 갈라낸다. 호출부가 다시 조사하지 않게 한다. */
function mergeFailureCause(text) {
  const t = text.toLowerCase();
  if (t.startsWith('timeout_uncertain')) return 'uncertain';
  // gh 의 "Head branch was modified. Review and try..." 는 review 를 포함하므로 approval 보다 먼저 본다.
  if (/head branch was modified|match-head-commit|expected head|head (sha|commit|ref).*(changed|modified|mismatch)/.test(t)) return 'head-changed';
  if (/not mergeable|merge conflict|conflicts? with the base|dirty/.test(t)) return 'conflict';
  if (/required status check|checks? (are )?fail|failing check|not successful/.test(t)) return 'checks';
  if (/review|approv|protected branch|not authorized|permission/.test(t)) return 'approval';
  if (/closed|already merged|no pull requests? found|not found/.test(t)) return 'state';
  return 'unknown';
}

const MERGE_HINT = {
  'head-changed': '검사한 뒤 PR head 가 바뀌었다. merge 하지 않았다. 새 head 로 preflight·CI·critic 을 다시 돌리고 이 PR 승인을 다시 받는다. gh pr merge 를 직접 호출하지 않는다.',
  uncertain: 'gh pr merge 가 시간 안에 응답하지 않아 결과가 불확실하다. 자동으로 다시 시도하지 않았다. gh pr view <번호> 로 merge 여부를 먼저 확인한 뒤 다시 실행한다.',
  conflict: 'preflight --branch <브랜치> 로 충돌 파일을 확정하고 resolve 로 해소한다.',
  checks: 'gh pr checks <번호> 로 실패한 체크를 확인한다. CI 가 실패한 PR 은 merge 하지 않는다.',
  approval: '리뷰 승인이나 브랜치 보호 규칙을 확인한다. 스크립트가 우회하지 않는다.',
  state: 'gh pr view <번호> 로 PR 상태를 확인한다. 이미 닫혔거나 merge 됐을 수 있다.',
  unknown: 'gh pr checks 와 gh pr view 로 확인한다.',
};

function prDetails(root, number, { allowUnavailable = false } = {}) {
  const result = run('gh', ['pr', 'view', String(number), '--json', 'state,mergeCommit,headRefName,headRefOid,baseRefName,baseRefOid,title,body,commits,closingIssuesReferences'], { cwd: root });
  if (result.code !== 0) {
    if (allowUnavailable) return null;
    fail('PR head branch 조회 실패: ' + (result.err || result.out
      || `gh pr view 가 출력 없이 exit ${result.code} 로 끝났다. gh 가 설치돼 PATH 에 있는지와 gh auth status 를 확인한다.`));
  }
  let data;
  try {
    data = JSON.parse(result.out);
  } catch {
    if (allowUnavailable) return null;
    fail('PR head branch 응답이 JSON이 아니다.');
  }
  if (!data?.headRefName) fail('PR head branch가 비어 있어 merge하지 않는다.');
  if (typeof data.title !== 'string' || typeof data.body !== 'string' || !Array.isArray(data.commits)
    || !Array.isArray(data.closingIssuesReferences)) {
    if (allowUnavailable) return null;
    fail('PR 제목, 본문, 커밋 메시지 또는 연결 이슈를 확인할 수 없어 merge하지 않는다.');
  }
  return data;
}

const GH_PR_VIEW_COMMIT_LIMIT = 100;

function prCommitMessages(root, pr) {
  if (pr.commits.length < GH_PR_VIEW_COMMIT_LIMIT) {
    return pr.commits.map(({ messageHeadline, messageBody }) => `${messageHeadline}\n\n${messageBody}`);
  }
  const commitOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
  if (!commitOid.test(pr.baseRefOid) || !commitOid.test(pr.headRefOid)) {
    fail('PR의 전체 커밋 메시지를 확인할 수 없어 merge하지 않는다.');
  }
  const messages = git(['log', '--format=%B%x00', `${pr.baseRefOid}..${pr.headRefOid}`], { cwd: root });
  if (messages.code !== 0) {
    fail('PR의 전체 커밋 메시지를 읽을 수 없다. 기본 브랜치와 PR 브랜치를 fetch한 뒤 다시 실행한다.');
  }
  return messages.out.split('\0');
}

function reportMergeFailure(pr, method, reason, head) {
  const cause = mergeFailureCause(reason);
  console.log(JSON.stringify({
    merged: false, pr: Number(pr), method,
    cause, reason: redact(reason), hint: MERGE_HINT[cause], ...head,
  }, null, 2));
  process.exit(1);
}

/**
 * 검사·승인한 head 와 지금 PR head 의 관계(#212). rewrite 면 다시 검증할 상태를 함께 낸다.
 * 커밋이 뒤에 붙었으면 그 커밋의 변경 유형(changes)과 그 유형이 무효화한 검증(invalidates)을 낸다(#213).
 */
function headHistory(root, branch, expectedHead, currentHead, baseRef) {
  let history = historyRelation(root, expectedHead, currentHead);
  if (history === 'unknown') {
    gitAdmin(root, 'issue-merge merge', () => git(['fetch', '--quiet', 'origin', `refs/heads/${branch}`], { cwd: root }));
    history = historyRelation(root, expectedHead, currentHead);
  }
  if (history !== 'appended') return { history, revalidate: [...REWRITE_REVALIDATE] };
  const commits = classifyCommits(root, expectedHead, currentHead, { baseRef });
  if (!commits) return { history };
  const changes = [...new Set(commits.map((c) => c.change))];
  return { history, changes, invalidates: revalidateFor(changes) };
}

/**
 * 방식별로 GitHub 이 닫기 문구를 읽는 곳(설계 19.10). squash·merge 메시지의 제목과 본문은 저장소 설정에 따라
 * PR 제목·본문·커밋 메시지에서 만들어지고, 세 방식 모두 PR 본문과 기본 브랜치에 들어간 커밋 메시지를 읽는다.
 * rebase 는 커밋만 옮기므로 PR 제목이 기본 브랜치에 남지 않는다.
 */
const AUTO_CLOSE_SOURCES = {
  squash: ['title', 'body', 'commits'],
  merge: ['title', 'body', 'commits'],
  rebase: ['body', 'commits'],
};

/**
 * merge 하면 닫힐 이슈와 그 출처. 수동 연결(Development)은 문구 없이도 닫히므로 GitHub 이 준 목록을 그대로 쓴다.
 * merge queue 가 없다고 확인되지 않으면 queue 설정이 방식을 바꿀 수 있으므로 모든 출처를 본다.
 */
function autoCloseTriggers(method, pr, commitMessages, mergeQueue) {
  const texts = { title: [pr.title], body: [pr.body], commits: commitMessages };
  const sources = mergeQueue === 'none' ? AUTO_CLOSE_SOURCES[method] : ['title', 'body', 'commits'];
  const found = sources.flatMap((source) => texts[source]
    .flatMap((text) => triggerIssues(text).map((issue) => ({ source, issue }))));
  return [...found, ...pr.closingIssuesReferences.map((ref) => ({ source: 'linked', issue: ref.number }))];
}

const COMMIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OBSERVE_DELAY_MS = 1000;

/**
 * merge 를 요청한 뒤 원격 PR 의 실제 결과(T60). merge commit 까지 조회돼야 merged 다.
 * kind  merged | open | closed | unobserved(조회 실패, 또는 MERGED 인데 merge commit 이 없음)
 */
function observeMerge(root, number, retries) {
  for (let attempt = 0; ; attempt += 1) {
    const pr = readPr(root, number);
    if (pr?.state === 'MERGED' && COMMIT_OID.test(pr.mergeCommit?.oid ?? '')) return { kind: 'merged', pr, mergeCommit: pr.mergeCommit.oid };
    if (attempt >= retries) {
      const kind = pr?.state === 'OPEN' ? 'open' : pr?.state === 'CLOSED' ? 'closed' : 'unobserved';
      return { kind, pr };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, OBSERVE_DELAY_MS);
  }
}

/**
 * merge commit 이 실제로 올라간 base 와 이슈 상태. 실패한 조회는 null 이다.
 * baseAtMerge 는 squash·merge 면 첫 부모, rebase 면 옮긴 커밋 수만큼 거슬러 간 커밋이다.
 * 검증한 base 와 다르면 그 사이 base 가 움직였다는 뜻이다(baseRaced). merge 는 이미 일어났으므로 되돌리지 않는다.
 */
function mergeFacts(root, { method, mergeCommit, verifiedBase, baseBranch, head, issue }) {
  try {
    gitAdmin(root, 'issue-merge observe', () => git(['fetch', '--quiet', 'origin', `refs/heads/${baseBranch}`], { cwd: root }));
  } catch (error) {
    if (!(error instanceof LockError)) throw error;
    // 원격 merge 는 이미 확인됐다. lock 을 잡지 못하면 아래 조회는 로컬 객체만 사용한다.
  }
  let depth = 1;
  if (method === 'rebase') {
    const count = verifiedBase ? git(['rev-list', '--count', '--no-merges', `${verifiedBase}..${head}`], { cwd: root }) : null;
    depth = count?.code === 0 ? Number(count.out) : null;
  }
  const parent = depth ? git(['rev-parse', '--verify', '-q', `${mergeCommit}~${depth}`], { cwd: root }) : null;
  const baseAtMerge = parent?.code === 0 && COMMIT_OID.test(parent.out) ? parent.out : null;
  const issueState = createTracker(root).issueView(issue)?.state ?? null;
  return {
    verifiedBase,
    baseAtMerge,
    baseRaced: baseAtMerge && verifiedBase ? baseAtMerge !== verifiedBase : null,
    issueState,
    issueAutoClosed: issueState ? issueState === 'CLOSED' : null,
  };
}

/**
 * 같은 작업의 끝나지 않은 앞 기록(죽은 프로세스의 running, 미관측·queue·통합 검증 실패의 recovery-required)을 이번 실행이 확인한 결과로 닫는다.
 * 통합 검증 실패 기록도 이번 close 가 해소했으므로 completed 로 닫는다. errorCode 는 그대로 남아 실패 이력이 된다.
 */
function settleEarlier(root, op, update, what) {
  for (const { record } of listOperations(root)) {
    if (!record || record.operationId === op.operationId || record.idempotencyKey !== op.idempotencyKey) continue;
    if (!['running', 'interrupted', 'recovery-required'].includes(record.status)) continue;
    try {
      transition(record, 'completed', { ...update, recoveryAction: `${op.operationId} 가 ${what} 확인` });
    } catch (error) {
      // 조회한 뒤 scheduler 가 먼저 닫았다. 디스크의 기록이 정본이고, 이번 실행의 기록은 그대로 끝내야 한다.
      if (!(error instanceof JournalError) || error.code !== 'JOURNAL_INVALID_TRANSITION') throw error;
    }
  }
}

const NOT_OBSERVED_HINT = 'merge 요청 뒤 PR 이 merge commit 과 함께 MERGED 로 조회되지 않았다. 완료로 보지 않는다. 같은 명령을 다시 실행하면 원격이 merge 됐을 때 merge 를 다시 부르지 않고 확인만 한다. gh pr merge 를 직접 호출하지 않는다.';
const AUTO_CLOSED_HINT = '통합 검증 전에 이슈가 닫혔다. verify-and-close.md 5절 "이미 자동으로 닫혀 있다면" 대로 처리한다.';

function cmdMerge(args) {
  if (!args.pr) usageError('merge 에 --pr <번호> 가 필요하다');
  const prNumber = args.pr.match(/^#?([1-9]\d{0,9})$/)?.[1] ?? usageError(`PR 번호가 아니다: ${args.pr}`);
  // 검사·승인한 head 로만 merge 한다. 그 사이 push 된 커밋이 승인 없이 들어가지 않게 한다.
  if (!args.head || typeof args.head !== 'string') usageError('merge 에 --head <검사한 head sha> 가 필요하다');
  const root = repoRoot();
  const method = args.method || 'squash';
  if (!['squash', 'merge', 'rebase'].includes(method)) {
    usageError(`알 수 없는 merge 방식: ${method} (가능: squash, merge, rebase)`);
  }

  // 증거 URL 이 브랜치에 의존할 수 있으므로 --delete-branch 를 붙이지 않는다.
  const pr = prDetails(root, prNumber);
  const issue = inferIssue(pr.headRefName);
  if (!issue) fail('PR head branch에서 연결 이슈 번호를 추론할 수 없어 merge하지 않는다.');
  const observed = {
    gitRepo: git(['rev-parse', '--show-toplevel'], { cwd: root }).code === 0,
    trackerAuth: createTracker(root).auth().ok,
    issueExists: Boolean(issue),
    evidenceComplete: evidenceSummary(root, issue).complete,
  };
  const guard = gateAction({
    action: 'merge',
    observed,
  });
  if (!guard.ok) fail('merge 온톨로지 guard 실패: ' + guard.error);

  const heads = { expectedHead: args.head, currentHead: pr.headRefOid ?? null };
  if (pr.headRefOid && pr.headRefOid !== args.head) {
    reportMergeFailure(prNumber, method, 'Head branch was modified: PR head 가 검사한 head 와 다르다.', {
      ...heads, holdCode: 'STALE_HEAD', ...headHistory(root, pr.headRefName, args.head, pr.headRefOid, pr.baseRefOid),
    });
  }
  const commitMessages = prCommitMessages(root, pr);
  const sources = [pr.title, pr.body, ...commitMessages];
  if (sources.some((source) => findAttribution(source).length > 0)) {
    fail('PR 제목, 본문 또는 커밋 메시지에 attribution 줄이 있다. 해당 줄을 정리한 뒤 merge를 다시 검증한다.');
  }

  const number = Number(prNumber);
  let governance;

  const approval = findApproval(root, 'pr-merge', (t) => {
    if (t.pr !== number) return 'other-pr';
    return t.expectedHeadSha === args.head || 'other-head';
  });
  if (!approval.target) hold('MERGE_APPROVAL_REQUIRED', { merged: false, pr: number, method, rejected: approval.rejected });

  // 재검증이 정한 실행 방식. 이미 MERGED 면 merge 를 다시 부르지 않고 확인만 한다(T55).
  const plan = { reconcile: false, verifiedBase: null };
  let review = null;
  const outcome = guarded(root, {
    locks: [{ scope: 'issue', id: issue }],
    journal: { operationType: 'pr-merge', idempotencyKey: `pr-merge:${number}:${args.head}`, issueId: issue, branch: pr.headRefName },
  }, () => {
    const live = prDetails(root, number, { allowUnavailable: true });
    if (!live) return { holdCode: 'PR_STATE_UNAVAILABLE' };
    if (live.headRefOid !== args.head) return { headChanged: live.headRefOid };
    if (live.baseRefName !== approval.target.baseBranch) return { holdCode: 'STALE_BASE_BRANCH', facts: { baseBranch: live.baseRefName } };
    if (!['OPEN', 'MERGED'].includes(live.state)) return { holdCode: 'PR_NOT_OPEN', facts: { prState: live.state } };
    governance = gitHost.mergeGovernance(live.baseRefName, { cwd: root });
    if (live.state === 'MERGED') {
      plan.reconcile = true;
      return null;
    }
    const liveMessages = prCommitMessages(root, live);
    if ([live.title, live.body, ...liveMessages].some((source) => findAttribution(source).length > 0)) {
      fail('PR 제목, 본문 또는 커밋 메시지에 attribution 줄이 있다. 해당 줄을 정리한 뒤 merge를 다시 검증한다.');
    }
    const triggers = autoCloseTriggers(method, live, liveMessages, governance.mergeQueue);
    if (triggers.length) return { holdCode: 'AUTO_CLOSE_TRIGGER_REMAINS', facts: { triggerSources: triggers } };
    // 열린 PR 의 baseRefOid 는 base 끝을 따라가지 않는다. 원격 ref 로 최신 base 를 읽어 다시 합쳐 본다. 못 읽으면 검증하지 못한 것이다.
    const remote = git(['ls-remote', 'origin', `refs/heads/${approval.target.baseBranch}`], { cwd: root });
    const remoteBase = remote.code === 0 ? remote.out.split(/\s+/, 1)[0] : null;
    if (!COMMIT_OID.test(remoteBase)) return { holdCode: 'STALE_BASE', facts: { remoteBase: null, reason: redact(remote.err) || '원격 base ref 를 읽지 못함' } };
    const current = { ...live, baseRefOid: remoteBase };
    const { code, facts } = mergeVerdict(root, approval.target, current);
    review = facts.review ?? null;
    if (code) return { holdCode: code, facts: { ...facts, verifiedBase: current.baseRefOid } };
    plan.verifiedBase = current.baseRefOid;
    return null;
  }, (op) => {
    const r = plan.reconcile ? { ok: true, out: '', err: '' } : gitHost.prMerge(prNumber, method, { matchHead: args.head });
    const seen = observeMerge(root, number, r.ok && !plan.reconcile ? 2 : 0);
    // gh 는 터미널이 아니면 queue 안내를 찍지 않고, queue 저장소에서는 실패 전에도 queue 경고를 찍는다.
    // 그래서 gh 가 성공했을 때만 보고, PR 을 직접 조회한 값이 있으면 그것을 따른다.
    const inQueue = seen.kind === 'open' && r.ok
      ? (governance.mergeQueue === 'none' ? null : gitHost.prInMergeQueue(number, { cwd: root }))
      : false;
    const queued = inQueue === true || (inQueue === null && /merge queue|queued to merge/i.test(`${r.out}\n${r.err}`));
    const base = { state: seen.pr?.state ?? null, mergeCommit: seen.mergeCommit ?? null, governance };
    if (seen.kind === 'merged') {
      const facts = mergeFacts(root, { method, mergeCommit: seen.mergeCommit, verifiedBase: plan.verifiedBase, baseBranch: pr.baseRefName, head: args.head, issue });
      const update = { headAfter: seen.mergeCommit, observedState: { ...base, ...facts } };
      settleEarlier(root, op, update, '원격 merge 를');
      return { status: 'completed', update, result: { r, seen, queued, facts } };
    }
    if (queued) return { status: 'recovery-required', update: { errorCode: 'MERGE_QUEUED', errorSummary: r.out || r.err || null, observedState: base, recoveryAction: 'merge queue 가 끝난 뒤 같은 merge 명령을 다시 실행' }, result: { r, seen, queued } };
    // gh 가 실패했고 PR 이 merge 되지 않은 것을 확인했을 때만 외부 변경 없는 실패다.
    if (!r.ok && ['open', 'closed'].includes(seen.kind)) return { status: 'failed', update: { errorCode: r.uncertain ? 'MERGE_UNCERTAIN' : 'MERGE_FAILED', errorSummary: r.err || r.out, observedState: base }, result: { r, seen, queued } };
    return { status: 'recovery-required', update: { errorCode: 'MERGE_NOT_OBSERVED', errorSummary: r.err || r.out || null, observedState: base, recoveryAction: '같은 merge 명령을 다시 실행해 원격 상태를 확인' }, result: { r, seen, queued } };
  });

  if (outcome.headChanged) {
    reportMergeFailure(prNumber, method, 'Head branch was modified: PR head 가 승인한 head 와 다르다.', {
      ...heads, currentHead: outcome.headChanged, holdCode: 'STALE_HEAD',
      ...headHistory(root, pr.headRefName, args.head, outcome.headChanged, pr.baseRefOid),
    });
  }
  if (outcome.holdCode) hold(outcome.holdCode, { merged: false, pr: number, method, approvalId: approval.record.approvalId, ...redact(outcome.facts) });
  const { r, seen, queued, facts } = outcome.result;
  const common = { pr: number, method, head: args.head, approvalId: approval.record.approvalId, review };
  if (seen.kind === 'merged') {
    console.log(JSON.stringify({
      merged: true, ...common, mergeObserved: true, mergeCommit: seen.mergeCommit, reconciled: plan.reconcile,
      ...facts, hint: facts.issueAutoClosed ? AUTO_CLOSED_HINT : null, governance,
    }, null, 2));
    return;
  }
  if (queued) hold('MERGE_QUEUED', { merged: false, ...common, mergeObserved: false, prState: seen.pr?.state ?? null, governance });
  if (!r.ok && ['open', 'closed'].includes(seen.kind)) reportMergeFailure(prNumber, method, r.err || r.out, heads);
  console.log(JSON.stringify({
    merged: false, ...common, mergeObserved: false, recoveryRequired: true, cause: 'not-observed',
    prState: seen.pr?.state ?? null, mergeCommit: seen.pr?.mergeCommit?.oid ?? null, reason: redact(r.err || r.out || null),
    hint: NOT_OBSERVED_HINT, governance,
  }, null, 2));
  process.exit(1);
}

/* ------------------------------------------------------------------ close */

/** 승인한 PR 의 이번 회차 통합 검증 실패 기록. scheduler 와 같은 함수로 판정한다. */
function integrationFailureHere(root, pr, issue) {
  return integrationFailure(listOperations(root).filter((x) => x.record).map((x) => x.record), pr, String(issue));
}

function cmdClose(args) {
  if (!args.issue) usageError('close 에 --issue <번호> 가 필요하다');
  const commentFile = args['comment-file'];
  if (commentFile && findAttribution(readFileSync(commentFile, 'utf8')).length) {
    fail('close 코멘트에 attribution 줄이 있다. 해당 줄을 제거한 뒤 다시 실행한다.');
  }
  const root = repoRoot();
  const issue = parseIssueNumber(args.issue);
  if (!issue) usageError(`이슈 번호가 아니다: ${args.issue}`);
  const integration = args.integration;
  if (integration !== undefined && !['passed', 'failed'].includes(integration)) usageError(`--integration 은 passed 또는 failed 다: ${integration}`);
  if (integration === 'failed' && commentFile) usageError('--integration failed 는 이슈를 건드리지 않으므로 --comment-file 과 함께 쓰지 않는다. 실패 코멘트는 따로 남긴다');
  const approval = findApproval(root, 'issue-close', (t) => t.issue === issue || 'other-issue');
  if (!approval.target) hold('CLOSE_APPROVAL_REQUIRED', { closed: false, issue, rejected: approval.rejected });

  const provider = createTracker(root);
  const github = provider.provider === 'github';
  const checkStatus = github && !args['no-status'];
  // 라벨 전환 내부 조회까지 포함해 이번 실행에서 한 번이라도 닫힘을 봤는지 보존한다.
  let sawClosed = false;
  let running;
  let commentSha256;
  const markClosed = (view) => {
    if (view?.state !== 'CLOSED' || sawClosed) return;
    sawClosed = true;
    if (running) checkpoint(running, { observedState: { sawClosed, ...(commentSha256 ? { commentSha256 } : {}) } });
  };
  const tracker = github ? {
    ...provider,
    issueView(number) {
      const view = provider.issueView(number);
      markClosed(view);
      return view;
    },
    issueLookup(...params) {
      const result = provider.issueLookup(...params);
      markClosed(result.issue);
      return result;
    },
  } : provider;
  let current;
  let status;
  let repairOnly = false;
  let commented = false;
  let checkComments = false;
  let postedHashes = [];
  let roundStart = null;
  const outcome = guarded(root, {
    locks: [{ scope: 'issue', id: issue }],
    journal: { operationType: 'issue-close', idempotencyKey: `issue-close:${issue}`, issueId: String(issue), branch: approval.target.branch },
  }, () => {
    const live = readPr(root, approval.target.pr);
    if (!live) return { holdCode: 'PR_STATE_UNAVAILABLE' };
    if (live.state !== 'MERGED' || !COMMIT_OID.test(live.mergeCommit?.oid ?? '')) {
      return { holdCode: 'MERGE_NOT_OBSERVED', facts: { pr: approval.target.pr, prState: live.state, mergeCommit: live.mergeCommit?.oid ?? null } };
    }
    if (live.headRefOid !== approval.target.expectedHeadSha) return { holdCode: 'STALE_HEAD', facts: { pr: approval.target.pr } };
    if (integration === 'failed') {
      // 이번 merge 의 Journal 기록이 없으면 실패 기록을 이번 회차에 묶을 수 없어 어느 쪽도 그 기록을 보지 못한다.
      if (!listOperations(root).some((x) => x.record?.idempotencyKey?.startsWith(`pr-merge:${approval.target.pr}:`))) {
        return { holdCode: 'MERGE_RECORD_MISSING', facts: { pr: approval.target.pr } };
      }
      return null;
    }
    const failedBefore = Boolean(integrationFailureHere(root, approval.target.pr, issue));
    if (!integration && failedBefore) return { holdCode: 'INTEGRATION_NOT_VERIFIED', facts: { pr: approval.target.pr } };
    // 회차는 승인한 PR 의 첫 merge 기록부터다. 이슈를 다시 열고 새 PR 을 merge 한 회차라면 지난 회차의 기록은 보지 않는다.
    // issue-merge 밖에서 merge 해 그 기록이 없으면 승인한 브랜치로 가른다.
    const ops = listOperations(root).map((x) => x.record).filter(Boolean);
    const anchor = ops.find((op) => op.idempotencyKey?.startsWith(`pr-merge:${approval.target.pr}:`));
    const round = ops.filter((op) => op.idempotencyKey === `issue-close:${issue}`
      && (anchor ? op.startedAt >= anchor.startedAt : op.branch === approval.target.branch));
    // 같은 레코드로 다시 부르면 라벨·코멘트·close 를 되풀이하지 않는다. 남이 먼저 닫은 이슈에는 라벨·코멘트를 남긴다.
    // 실패 기록 뒤의 passed 는 이미 닫힌 이슈라도 completed 기록을 새로 남겨야 복구가 끝난다.
    const previousClose = round.findLast((op) => op.status === 'completed');
    const done = !failedBefore && previousClose;
    // 읽지 못한 기록이 통합 검증 실패였을 수 있다. 모르는 기록을 통과로 보지 않는다.
    const unreadable = listOperations(root).filter((x) => x.error).map((x) => x.file);
    if (!integration && unreadable.length) return { holdCode: 'JOURNAL_UNREADABLE', facts: { pr: approval.target.pr, unreadable } };
    if (github || done) current = tracker.issueView(args.issue);
    // 라벨 복구가 남았어도 닫힘을 관측한 뒤 다시 연 이슈에는 새 승인이 필요하다.
    const approvedAt = Date.parse(approval.record.approvedAt);
    const closedRecovery = round.filter((op) => op.observedState?.state === 'CLOSED'
      || op.observedState?.initialState === 'CLOSED' || op.observedState?.sawClosed === true);
    const staleApproval = round.some((op) => op.status === 'completed' && !(approvedAt > Date.parse(op.completedAt)))
      || closedRecovery.some((op) => !(approvedAt > Date.parse(op.updatedAt)));
    if (github && current?.state === 'OPEN' && staleApproval) {
      return { holdCode: 'CLOSE_APPROVAL_REQUIRED', facts: { pr: approval.target.pr, issueState: 'OPEN', reason: '종료 후 다시 열린 이슈는 재승인이 필요하다' } };
    }
    if (done && (!github || staleApproval) && current?.state === 'CLOSED' && (!checkStatus || hasCloseStatus(current))) {
      settleEarlier(root, done, { observedState: { state: 'CLOSED' } }, '이슈 close 를');
      return { alreadyClosed: true };
    }
    // 통합 실패나 종료 조회 실패도 같은 회차의 코멘트 게시 기록은 무효화하지 않는다.
    checkComments = round.some((op) => op.errorCode !== 'INTEGRATION_FAILED');
    postedHashes = round.map((op) => op.observedState?.commentSha256).filter(Boolean);
    repairOnly = github && current?.state === 'CLOSED' && Boolean(previousClose || postedHashes.length
      || closedRecovery.some((op) => op.errorCode === 'STATUS_NOT_OBSERVED'));
    const start = anchor?.startedAt ?? round[0]?.startedAt;
    roundStart = start ? Date.parse(start) : null;
    return null;
  }, (op) => {
    if (integration === 'failed') {
      const state = tracker.issueView(args.issue)?.state ?? null;
      return {
        status: 'recovery-required',
        update: { observedState: { state }, errorCode: 'INTEGRATION_FAILED', recoveryAction: `통합 검증을 다시 통과시킨 뒤 close --issue ${issue} --integration passed` },
        result: { integrationFailed: true, issueState: state },
      };
    }
    running = op;
    if (sawClosed) checkpoint(op, { observedState: { sawClosed } });
    const recover = (view, errorCode, reason) => {
      const state = view?.state ?? null;
      const observedState = { state, ...(commentSha256 ? { commentSha256 } : {}) };
      if (current?.state === 'CLOSED') observedState.initialState = 'CLOSED';
      if (sawClosed) observedState.sawClosed = true;
      const reopened = sawClosed && state === 'OPEN';
      const recoveryAction = reopened ? '다시 열린 이슈의 종료를 재승인받는다' : '같은 close 명령을 다시 실행해 이슈 상태와 라벨을 확인';
      return {
        status: 'recovery-required',
        update: { observedState, errorCode, errorSummary: reason, recoveryAction },
        result: { state, reason, recoveryRequired: true, reopened },
      };
    };
    const trackerFailure = (errorCode, message, err) => {
      const error = `${message}: ${redact(err)}`;
      if (github) return recover(tracker.issueView(args.issue), errorCode, error);
      return { status: errorCode === 'STATUS_FAILED' ? 'failed' : 'recovery-required', update: { errorCode, errorSummary: err }, result: { error } };
    };
    if (github && !['OPEN', 'CLOSED'].includes(current?.state)) return recover(current, 'CLOSE_NOT_OBSERVED', '이슈 상태를 확인하지 못했다');
    if (!args['no-status']) {
      let statusTracker = tracker;
      if (github) {
        // 재오픈 검사와 라벨 계산에 같은 조회 결과를 사용한다.
        const live = tracker.issueView(args.issue);
        if (!['OPEN', 'CLOSED'].includes(live?.state)) return recover(live, 'CLOSE_NOT_OBSERVED', '라벨 전환 직전 이슈 상태를 확인하지 못했다');
        if (sawClosed && live.state === 'OPEN') return recover(live, 'CLOSE_APPROVAL_REQUIRED', '라벨 전환 전에 이슈가 다시 열렸다');
        statusTracker = { ...tracker, issueView: () => live };
      }
      status = setTrackerStatus(statusTracker, args.issue, 'close', { quiet: true });
      if (!status.ok) return trackerFailure('STATUS_FAILED', 'status:close 전환 실패', status.err);
    }
    // 죽은 직전 실행이 같은 코멘트를 이미 달았으면 다시 달지 않는다. 그 실행이 Journal 에 남긴 기록을 먼저 보고,
    // 코멘트와 기록 사이에 죽었을 때를 위해 원격 코멘트도 본다.
    // 트래커가 본문을 저장하며 줄바꿈·공백을 바꿀 수 있어(Jira ADF) 공백을 접어 비교한다.
    const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
    const body = commentFile && squash(readFileSync(commentFile, 'utf8'));
    const requestedHash = commentFile && createHash('sha256').update(body).digest('hex');
    // 지난 회차에 단 같은 본문은 이번 회차 코멘트가 아니다. 작성 시각을 모르는 코멘트는 회차를 가를 수 없어 비교에 넣는다.
    const thisRound = (c) => roundStart === null || !(Date.parse(c.createdAt) < roundStart);
    const posted = Boolean(requestedHash) && (postedHashes.includes(requestedHash)
      || (checkComments && Boolean(body) && ((current ?? tracker.issueView(args.issue))?.comments ?? []).some((c) => thisRound(c) && squash(c.body) === body)));
    if (requestedHash && !posted && !repairOnly && !(github && postedHashes.length)) {
      if (github) {
        const live = tracker.issueView(args.issue);
        if (!['OPEN', 'CLOSED'].includes(live?.state)) return recover(live, 'CLOSE_NOT_OBSERVED', '코멘트 직전 이슈 상태를 확인하지 못했다');
        if (sawClosed && live.state === 'OPEN') return recover(live, 'CLOSE_APPROVAL_REQUIRED', '코멘트 전에 이슈가 다시 열렸다');
      }
      const c = tracker.issueComment(args.issue, commentFile);
      if (!c.ok) return trackerFailure('COMMENT_FAILED', '이슈 코멘트 실패', c.err);
      commented = true;
    }
    if (posted || commented) commentSha256 = requestedHash;
    if (commentSha256) checkpoint(op, { observedState: { commentSha256, ...(sawClosed ? { sawClosed } : {}) } });
    // 이미 완료 상태인 이슈는 닫는 전이가 없는 트래커(Jira)가 있어 close 를 다시 부르지 않는다.
    const before = tracker.issueView(args.issue);
    if (github && !['OPEN', 'CLOSED'].includes(before?.state)) return recover(before, 'CLOSE_NOT_OBSERVED', '닫기 직전 이슈 상태를 확인하지 못했다');
    if (sawClosed && before?.state === 'OPEN') {
      return recover(before, 'CLOSE_APPROVAL_REQUIRED', '종료 처리 중 다시 열린 이슈는 재승인이 필요하다');
    }
    if (!repairOnly && before?.state !== 'CLOSED') {
      const r = tracker.issueClose(args.issue);
      if (!r.ok) return trackerFailure('CLOSE_FAILED', '이슈 close 실패', r.err);
    }
    const final = repairOnly ? before : tracker.issueView(args.issue);
    const state = final?.state ?? null;
    if (sawClosed && state === 'OPEN') return recover(final, 'CLOSE_APPROVAL_REQUIRED', '종료 처리 중 다시 열린 이슈는 재승인이 필요하다');
    if (github && state !== 'CLOSED') return recover(final, 'CLOSE_NOT_OBSERVED', `이슈가 CLOSED 로 확인되지 않았다: ${state ?? '조회 실패'}`);
    if (checkStatus && !hasCloseStatus(final)) return recover(final, 'STATUS_NOT_OBSERVED', '닫힌 이슈의 유일한 진행 라벨이 status:close 가 아니다');
    const observedState = { state, ...(commentSha256 ? { commentSha256 } : {}) };
    if (state !== 'CLOSED') return { status: 'recovery-required', update: { observedState }, result: { state, commentAlreadyPosted: posted } };
    if (github && args['no-status']) observedState.statusSkipped = true;
    // 이슈 lock 을 쥔 지금, 앞서 죽은 close 기록은 실행자가 없다. 이번 close 가 닫은 것으로 함께 닫아야 doctor 가 복구를 요구하지 않는다.
    settleEarlier(root, op, { observedState: { state } }, '이슈 close 를');
    return { status: 'completed', update: { observedState }, result: { state, commentAlreadyPosted: posted } };
  });
  if (outcome.holdCode) hold(outcome.holdCode, { closed: false, issue, approvalId: approval.record.approvalId, ...redact(outcome.facts) });
  if (outcome.result?.reopened) hold('CLOSE_APPROVAL_REQUIRED', {
    closed: false, closeObserved: false, recoveryRequired: true, issue, issueState: outcome.result.state,
    approvalId: approval.record.approvalId, reason: outcome.result.reason, commented,
  });
  if (outcome.result?.error) fail(outcome.result.error);
  if (outcome.result?.integrationFailed) {
    console.log(JSON.stringify({
      closed: false, issue, integrationFailed: true, recoveryRequired: true, issueState: outcome.result.issueState,
      approvalId: approval.record.approvalId,
    }, null, 2));
    return;
  }
  const closeObserved = outcome.alreadyClosed || outcome.result.state === 'CLOSED';
  // 진행 범위는 이번 착수의 승인이다. 이슈를 다시 열어 만든 PR 까지 승인하지 않게 닫힘을 확인하면 끝낸다.
  if (closeObserved) writeFlowRecord(root, issue, { until: null });
  const recovery = outcome.result?.recoveryRequired;
  if (recovery) process.exitCode = 1;
  console.log(JSON.stringify({
    closed: !recovery,
    ...(recovery ? { recoveryRequired: true, reason: outcome.result.reason, issueState: outcome.result.state } : {}),
    ...(checkStatus && !recovery ? { status: 'status:close', statusChanged: status?.changed ?? false } : {}),
    provider: tracker.provider,
    issue: Number(args.issue),
    issueKey: tracker.displayKey(args.issue),
    commented,
    ...(outcome.result?.commentAlreadyPosted ? { commentAlreadyPosted: true } : {}),
    approvalId: approval.record.approvalId,
    closeObserved,
    ...(outcome.alreadyClosed ? { alreadyClosed: true } : {}),
  }, null, 2));
}

/* -------------------------------------------------------------- unblocked */

function cmdUnblocked(args) {
  const raw = args.issue ?? args._[0];
  if (!raw) usageError('unblocked 에 --issue <번호> 가 필요하다');
  const number = parseIssueNumber(raw);
  if (!number) usageError(`이슈 번호가 아니다: ${raw}`);
  const result = unblockedSuccessors(createTracker(repoRoot()), number);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(2);
}

/* ------------------------------------------------------------------- deps */

function cmdDeps(args) {
  const roots = args._.map(parseIssueNumber);
  if (!roots.length || roots.some((n) => !n)) usageError(`deps <번호> [<번호>...] 가 필요하다. 받은 값: ${args._.join(' ') || '(없음)'}`);
  const graph = dependencyGraph(args.facts ? factsLookup(args.facts) : createTracker(repoRoot()), roots);
  const result = analyzeDependencies(graph, roots);
  console.log(JSON.stringify({ roots, ...result }, null, 2));
  if (result.cycles.length || result.missing.length || result.notIssue.length || result.unknown.length) process.exit(2);
}

/**
 * watchdog 처럼 이슈를 이미 조회한 호출자가 같은 판정을 받게, 그 결과를 트래커의 issueLookup·issueRelations 자리에 넣는다.
 * facts[n] = { issue | missing | notIssue | error, relations?: { relations } | { error } }.
 * relations 가 없는 번호는 관계 없이 본문 선행만 본다. 관계를 확인해야 하는 번호는 호출자가 반드시 넣는다.
 */
function factsLookup(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    fail(error.code === 'ENOENT' ? `--facts 파일이 없다: ${file} (ENOENT)` : `--facts 파일을 읽지 못했다: ${file} (${error.code ?? '읽기 오류'})`);
  }
  let facts;
  try {
    facts = JSON.parse(text);
  } catch {
    fail(`--facts 파일이 JSON 이 아니다: ${file}`);
  }
  const entry = (n) => facts?.[n];
  return {
    provider: 'facts',
    issueLookup: (n) => {
      const { relations, ...found } = entry(n) ?? { error: '--facts 에 없는 번호' };
      return found;
    },
    // facts 에 없는 번호는 관계를 알 수 없다(error). 있는데 relations 가 없으면 관계 없이 본문만 본다.
    issueRelations: (n) => {
      if (!entry(n)) return { error: '--facts 에 없는 번호' };
      const rel = entry(n).relations;
      if (!rel) return { unsupported: true, provider: 'facts' };
      if (rel.relations && !validRelations(rel.relations)) return { error: '--facts 의 relations 모양이 틀렸다' };
      return rel;
    },
  };
}

/* ---------------------------------------------------------------- cleanup */

/**
 * 설정 `merge.autoProceed`. 저장소·사용자 설정 중 한 곳이라도 false 면 끈다.
 * 설정을 읽지 못하면(SettingsError, 권한·EISDIR 같은 파일 오류) 승인 정책의 안전한 쪽(false)으로 본다. commit·push 뒤에도 불리므로 멈추지 않는다.
 */
function autoProceed() {
  try {
    return resolveSetting('merge.autoProceed', { root: repoRoot() }).value;
  } catch (error) {
    if (!(error instanceof SettingsError) && !error?.syscall) throw error;
    console.error(`! ${continueError(error).message} — merge.autoProceed 를 false 로 보고 매번 묻는다.`);
    return false;
  }
}

/** head 가 commit 을 담고 있는지. 로컬에 없는 객체면 확인할 수 없어 false 다. */
function containsCommit(root, head, commit) {
  return git(['merge-base', '--is-ancestor', commit, head], { cwd: root }).code === 0;
}

/**
 * URL 안의 커밋 SHA 중 원격에서는 이 작업 브랜치에만 있는 커밋이 있는지. squash merge 뒤 그 브랜치를 지우면 이런 URL 은 깨진다.
 * 다른 원격 브랜치가 담고 있는지는 로컬 추적 ref 가 아니라 `ls-remote` 로 받은 지금의 원격 head 로 판정한다.
 * 로컬에 없는 head 는 담고 있다고 볼 근거가 없어 세지 않는다. 로컬에 없는 SHA 는 이 저장소의 커밋으로 볼 근거가 없어 넘긴다.
 */
function branchOnlyCommitUrl(root, branch, texts) {
  const shas = new Set();
  for (const url of texts.flatMap((t) => (t ?? '').match(/https?:\/\/[^\s)<>"']+/g) ?? [])) {
    for (const part of url.split(/[/?#&=.]/)) if (/^[0-9a-f]{7,64}$/.test(part)) shas.add(part);
  }
  const commits = [...shas]
    .map((sha) => git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd: root }))
    .filter((r) => r.code === 0)
    .map((r) => r.out);
  if (!commits.length) return false;
  const heads = git(['ls-remote', '--heads', 'origin'], { cwd: root });
  if (heads.code !== 0) return true;
  const others = heads.out.split('\n').filter(Boolean).map((line) => line.split(/\s+/))
    .filter(([, ref]) => ref !== `refs/heads/${branch}`)
    .map(([sha]) => sha);
  return commits.some((commit) => !others.some((head) => containsCommit(root, head, commit)));
}

/**
 * 원격 작업 브랜치를 지워도 되는지. 지울 원격이 없으면 remoteHead 가 null 이고 blockers 는 비어 있다.
 * 증거는 기본 브랜치·evidence/issue-*·user-attachments 에 있어야 하므로 브랜치를 가리키는 URL 이 하나라도 있으면 남긴다.
 * 브랜치 이름 URL 과 이 브랜치에만 있는 커밋의 SHA URL 을 PR 본문·PR 코멘트·이슈 본문·이슈 코멘트에서 찾는다.
 */
function remoteBranchFacts(root, branch, load) {
  if (!branch) return { remoteHead: null, blockers: [] };
  if (branch.startsWith('evidence/issue-')) return { remoteHead: null, blockers: ['evidence/issue-* 브랜치는 지우지 않음'] };
  if (git(['remote', 'get-url', 'origin'], { cwd: root }).code !== 0) return { remoteHead: null, blockers: [] };
  const ls = git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: root });
  if (ls.code !== 0) return { remoteHead: null, blockers: [REMOTE_UNREAD] };
  const remoteHead = ls.out.split(/\s/)[0] || null;
  if (!remoteHead) return { remoteHead, blockers: [] };
  const { pr, view } = load();
  if (pr?.state !== 'MERGED') return { remoteHead, blockers: ['PR 이 merge 되지 않음'] };
  const r = run('gh', ['pr', 'view', String(pr.number), '--json', 'headRefOid,body,comments'], { cwd: root });
  let merged = null;
  try { merged = r.code === 0 ? JSON.parse(r.out) : null; } catch { merged = null; }
  if (!merged || !view) return { remoteHead, blockers: [PR_UNREAD] };
  const escaped = [branch, encodeURIComponent(branch)]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%2F/g, '%2[Ff]')).join('|');
  const ref = new RegExp(`(?:/|=|\\.\\.\\.)(?:${escaped})(?![\\w-]|\\.[\\w-])`);
  const texts = [merged.body, ...(merged.comments ?? []).map((c) => c.body), view.body, ...(view.comments ?? []).map((c) => c.body)];
  return {
    remoteHead,
    blockers: [
      texts.some((t) => ref.test(t ?? '')) && '증거 URL 이 원격 브랜치를 참조함',
      branchOnlyCommitUrl(root, branch, texts) && '증거 URL 이 원격 브랜치에만 있는 커밋을 참조함',
      merged.headRefOid !== remoteHead && REMOTE_MOVED,
    ].filter(Boolean),
  };
}

/** merge 된 PR 의 head 가 commit 을 담고 있는지. PR 이 MERGED 가 아니거나 조회하지 못하면 false 다. */
function mergedPrContains(root, pr, commit) {
  if (pr?.state !== 'MERGED') return false;
  const r = run('gh', ['pr', 'view', String(pr.number), '--json', 'headRefOid'], { cwd: root });
  let merged = null;
  try { merged = r.code === 0 ? JSON.parse(r.out).headRefOid : null; } catch { merged = null; }
  return Boolean(merged) && containsCommit(root, merged, commit);
}

/**
 * 워크트리 HEAD 에 push 하지 않은 커밋이 있으면 그 사유.
 * 원격 작업 브랜치, 원격 base, merge 된 PR head 중 하나가 HEAD 를 담고 있으면 push 된 것이다. origin 이 없는 저장소는 로컬 base 로 본다.
 */
function unpushedReason(root, headSha, remoteHead, pr) {
  if (!headSha) return null;
  const base = detectBase(root, 'origin', undefined, { persist: false });
  const hasOrigin = git(['remote', 'get-url', 'origin'], { cwd: root }).code === 0;
  const heads = [remoteHead, hasOrigin ? `refs/remotes/origin/${base}` : `refs/heads/${base}`].filter(Boolean);
  if (heads.some((head) => containsCommit(root, head, headSha))) return null;
  if (mergedPrContains(root, pr, headSha)) return null;
  return remoteHead ? '워크트리 HEAD 가 원격 브랜치 HEAD 와 다름' : 'push 했는지 확인되지 않은 커밋 있음';
}

/**
 * 정리 판정. `askReasons` 는 로컬(워크트리·로컬 브랜치·herdr workspace)을 지우지 않고 물어야 할 사유이고 `auto` 는 이것만 본다.
 * `remoteKeepReasons` 는 원격 작업 브랜치를 남길 사유다. 원격 삭제만 막고 로컬 정리는 막지 않는다.
 * `missing` 은 폴더가 사라진 워크트리의 등록 정보다. 폴더에서 읽을 값은 등록에서 읽고 나머지 판정은 같다.
 */
function cleanupFacts(root, wt, branch, { provider, expectedHeadSha, missing = null } = {}) {
  const issue = branch ? inferIssue(branch) : null;
  const tracker = createTracker(root);
  const view = issue && tracker.auth().ok ? tracker.issueView(issue) : null;
  const pr = branch && gitHost.auth().ok ? gitHost.prForBranch(branch) : null;
  const status = missing ? { code: missing.staged ? 0 : 1, out: (missing.staged ?? []).join('\n') } : git(['status', '--porcelain', '-uall'], { cwd: wt });
  const lines = status.code === 0 ? status.out.split('\n').filter(Boolean) : null;
  // issue-end 가 남긴 pr-body.md 같은 작업 파일은 워크트리와 함께 지운다(candidates 와 같은 규칙).
  const workFiles = lines ? issueWorkFiles(lines) : [];
  const dirty = lines && lines.filter((line) => !workFiles.includes(line.slice(3)));
  const head = missing ? { code: 0, out: missing.head } : git(['rev-parse', 'HEAD'], { cwd: wt });
  const headSha = head.code === 0 ? head.out.trim() : null;
  const current = !missing && isWithin(realpathSync(wt), realpathSync(process.cwd()));
  const proceed = autoProceed();
  const { plan, invalidReasons } = missing
    ? { plan: { provider: PROVIDER_NATIVE, locked: missing.locked, blockers: [], ignoredFiles: [] }, invalidReasons: [] }
    : cleanupPlan(root, wt, branch, { provider });
  const remote = remoteBranchFacts(root, branch, () => ({ pr, view }));
  const askReasons = [
    !proceed && 'merge.autoProceed 가 false',
    !view && '이슈 상태를 확인하지 못함',
    view && view.state !== 'CLOSED' && '이슈가 열려 있음',
    pr?.state !== 'MERGED' && 'PR 이 merge 되지 않음',
    dirty === null && (missing?.submodules ? SUBMODULES : '작업 트리 상태를 읽지 못함'),
    !headSha && '작업 트리 HEAD 를 읽지 못함',
    dirty?.length && '미커밋 변경 있음',
    current && '현재 작업 중인 워크트리',
    // 판정은 branch 인자로 이슈·PR 을 고른다. 워크트리가 그 브랜치가 아니면 남의 판정을 빌리게 된다.
    branch && (missing ? missing.branch : currentBranch(wt)) !== branch && '워크트리 브랜치가 --branch 와 다름',
    plan.locked && '잠긴 워크트리',
    expectedHeadSha && headSha !== expectedHeadSha && '워크트리 HEAD 가 --head 와 다름',
    ...invalidReasons,
    unpushedReason(root, headSha, remote.remoteHead, pr),
  ].filter(Boolean);
  return {
    dryRun: true, ...(missing ? { missing: true } : {}), provider: plan.provider, worktree: wt, branch: branch ?? null, issue,
    issueState: view?.state ?? null, prState: pr?.state ?? null, dirty, workFiles,
    headSha, remoteHead: remote.remoteHead,
    autoProceed: proceed, auto: askReasons.length === 0, askReasons, remoteKeepReasons: remote.blockers,
    blockers: plan.blockers, ignoredFiles: plan.ignoredFiles,
  };
}

/**
 * 워크트리를 지운다. 대상은 Provider 계획이 확인한 등록 워크트리이고, 사용자 경로 문자열에 바로 git 을 부르지 않는다.
 * 대상이 무효면 승인과 무관하게 멈춘다. `--force` 는 승인 레코드가 있을 때만 받고, 승인 때와 같은 미커밋 상태만 버린다.
 * `--head` 는 dry-run 이 판정한 HEAD 다. 주면 승인 여부와 무관하게 그 HEAD 일 때만 지운다.
 */
function cmdCleanup(args) {
  const root = repoRoot();
  if (!args.worktree) usageError('cleanup 에 --worktree <경로> 가 필요하다');
  const wt = path.resolve(args.worktree);
  const { selection, provider } = cleanupProvider(root);
  if (!provider) {
    hold('CLEANUP_PROVIDER_HOLD', {
      worktreeRemoved: false, worktree: wt, branch: args.branch ?? null, providerMode: selection.mode, errorCode: selection.errorCode, reason: redact(selection.reason),
    });
  }
  // auto(미설정 포함)가 실행 전에 native 로 대체했으면 그 사유를 결과에 남긴다(#438). 대체가 없으면 키를 넣지 않는다.
  const fallback = selection.fellBack ? { providerFallback: { errorCode: selection.errorCode, reason: redact(selection.reason) } } : {};
  const missing = missingWorktree(root, wt);
  if (args.dryRun) {
    if (!existsSync(wt) && !missing) fail(`워크트리를 찾을 수 없다: ${wt}`);
    const branch = args.branch ?? (missing ? missing.branch : currentBranch(wt));
    console.log(JSON.stringify({ ...cleanupFacts(root, wt, branch, { provider, expectedHeadSha: args.head, missing }), ...fallback }, null, 2));
    return;
  }

  const branch = args.branch ?? (existsSync(wt) ? currentBranch(wt) : missing?.branch ?? null);
  // 지워진 뒤에도 지우기 전과 같은 값이어야 중단된 정리 기록을 찾는다.
  const parent = path.dirname(wt);
  const real = existsSync(wt) ? realpathSync(wt) : path.join(existsSync(parent) ? realpathSync(parent) : parent, path.basename(wt));
  const issue = branch ? inferIssue(branch) : null;
  const approval = findApproval(root, 'worktree-cleanup', (t) => {
    if (t.worktree !== real) return 'other-worktree';
    return t.branch === branch || 'other-branch';
  });
  let planned = null;
  let expectedHeadSha = null;
  let resumed = [];
  // 승인이 없으면 dry-run 과 같은 판정을 지금 다시 해서 auto 일 때만 묻지 않고 지운다(merge.autoProceed).
  const outcome = guarded(root, {
    locks: [...(issue ? [{ scope: 'issue', id: issue }] : []), { scope: 'worktree', id: wt }],
    journal: { operationType: 'worktree-cleanup', idempotencyKey: `worktree-cleanup:${real}`, issueId: issue, branch, worktreePath: real, provider: selection.provider },
    timeoutMs: GIT_ADMIN_TIMEOUT_MS,
    prepare: () => ({ expectedHeadSha }),
  }, () => {
    const recovery = reconcileCleanup(root, real, branch, args.recover);
    if (recovery.held.length) return { holdCode: 'CLEANUP_RECOVERY_REQUIRED', facts: { recovery: recovery.held } };
    resumed = recovery.resumed;
    const target = approval.target;
    if (resumed.length) {
      const heads = new Set([args.head, target?.expectedHeadSha, ...resumed.map((record) => record.expectedHeadSha)].filter(Boolean));
      if (heads.size > 1) return { holdCode: 'CLEANUP_APPROVAL_MISMATCH' };
      expectedHeadSha = heads.values().next().value ?? null;
      if (branch && !expectedHeadSha) {
        return { holdCode: 'CLEANUP_RECOVERY_REQUIRED', facts: { reason: '정리 기록에 HEAD 가 없다. 확인한 HEAD 를 --head 로 넘긴다.' } };
      }
      const reason = cleanupBranchMismatch(root, branch, expectedHeadSha);
      return reason ? { holdCode: 'CLEANUP_RECOVERY_REQUIRED', facts: { reason } } : null;
    }
    if (missing) {
      const facts = cleanupFacts(root, wt, branch, { provider, expectedHeadSha: args.head, missing });
      if (facts.askReasons.length) return { holdCode: 'CLEANUP_APPROVAL_REQUIRED', facts: { askReasons: facts.askReasons } };
      expectedHeadSha = facts.headSha;
      return null;
    }
    const check = cleanupPlan(root, wt, branch, { expectedHeadSha: target?.expectedHeadSha ?? args.head, provider });
    if (check.invalid.length) return { holdCode: 'CLEANUP_TARGET_INVALID', facts: { blockers: check.invalidReasons } };
    if (target) {
      const same = check.plan.branch === target.branch && !check.plan.blockers.includes('HEAD_MISMATCH')
        && (!args.head || args.head === target.expectedHeadSha) && check.stateDigest === target.expectedStateDigest;
      if (!same) return { holdCode: 'CLEANUP_APPROVAL_MISMATCH' };
      if ((check.plan.dirty || check.plan.locked) && check.plan.provider !== PROVIDER_NATIVE) {
        return { holdCode: 'CLEANUP_FORCE_UNSUPPORTED', facts: { blockers: check.plan.blockers } };
      }
      if ((check.plan.dirty || check.plan.locked) && !args.force) {
        return { holdCode: 'CLEANUP_FORCE_REQUIRED', facts: { blockers: check.plan.blockers } };
      }
    } else {
      const facts = cleanupFacts(root, wt, branch, { provider, expectedHeadSha: args.head });
      const askReasons = [...facts.askReasons, ...(args.force ? ['--force 는 승인 레코드가 있어야 함'] : [])];
      if (askReasons.length) return { holdCode: 'CLEANUP_APPROVAL_REQUIRED', facts: { askReasons } };
    }
    planned = check.plan;
    expectedHeadSha = planned.headSha;
    return null;
  }, () => {
    const result = missing && !resumed.length ? removeMissing(root, missing, branch) : resumed.length
      ? {
          provider: resumed[0].provider ?? selection.provider, worktreeRemoved: true, reason: null, remainingFiles: [],
          verified: true, recoveryRequired: false, errorCode: null, herdrWorkspace: closeHerdrWorkspace(root, real),
          ...deleteBranches(root, branch, evidenceRefs(root, issue), { expectedHeadSha }),
        }
      : removeWorktree(root, provider, planned, branch, Boolean(approval.target && args.force));
    if (result.holdCode) {
      return {
        status: 'recovery-required', update: { errorCode: result.holdCode, errorSummary: result.reason },
        result: { holdCode: result.holdCode, facts: { reason: result.reason, worktreeRemoved: result.worktreeRemoved } },
      };
    }
    if (resumed.length) {
      for (const record of resumed) transition(record, 'completed', { errorCode: 'RECOVERED', recoveryAction: 'delete-branches' });
      return { status: 'completed', update: { recoveryAction: 'delete-branches' }, result };
    }
    if (!result.worktreeRemoved && !result.recoveryRequired) {
      return { status: 'failed', update: { errorCode: 'WORKTREE_REMOVE_FAILED', errorSummary: result.reason }, result };
    }
    return { status: result.verified ? 'completed' : 'recovery-required', update: { observedState: { worktreeExists: existsSync(wt) } }, result };
  });
  const stopped = outcome.holdCode ? outcome : outcome.result;
  if (stopped.holdCode) {
    hold(stopped.holdCode, {
      worktreeRemoved: false, worktree: wt, branch: branch ?? null,
      approvalId: approval.record?.approvalId ?? null, rejected: approval.rejected, ...redact(stopped.facts),
    });
  }
  const { reason, remoteBranchReason } = outcome.result;
  console.log(JSON.stringify({
    ...outcome.result, reason: redact(reason), remoteBranchReason: redact(remoteBranchReason), approvalId: approval.record?.approvalId ?? null, ...fallback,
  }, null, 2));
}

/** 증거가 의존하는 ref 중 지금 있는 것. 로컬 `evidence/issue-<n>` 과 원격의 같은 브랜치, 그리고 넘겨받은 원격 브랜치. */
function evidenceRefs(root, issue, remoteBranches = []) {
  const found = [];
  const evidence = issue ? `evidence/issue-${issue}` : null;
  if (evidence && git(['show-ref', '--verify', '--quiet', `refs/heads/${evidence}`], { cwd: root }).code === 0) found.push(`local:${evidence}`);
  const names = [...(evidence ? [evidence] : []), ...remoteBranches];
  if (!names.length || git(['remote', 'get-url', 'origin'], { cwd: root }).code !== 0) return found;
  const ls = git(['ls-remote', 'origin', ...names.map((name) => `refs/heads/${name}`)], { cwd: root });
  if (ls.code !== 0) return null;
  for (const line of ls.out.split('\n').filter(Boolean)) found.push(`origin:${line.split(/\s+/)[1].replace(/^refs\/heads\//, '')}`);
  return found;
}

/**
 * 이 워크트리의 끝나지 않은 정리 기록을 실제 상태로 분류하고 Journal 을 정리한다(#263).
 * cleanup 의 lock 안에서 부르므로 기록을 쓰던 프로세스는 이미 끝났다.
 * 워크트리만 지워지고 끝난 기록은 recover 일 때만 브랜치 정리를 이어서 할 기록(resumed)으로 돌려준다.
 */
function reconcileCleanup(root, worktreePath, branch, recover) {
  const held = [];
  const resumed = [];
  for (const record of pendingOperations(root, { operationType: 'worktree-cleanup' }).pending) {
    if (record.worktreePath !== worktreePath) continue;
    const result = reconcileWorktreeCleanup(root, record);
    if (result.classification === 'partially-executed' && record.branch !== branch) {
      result.hold = true;
      result.reasons.push(`기록의 브랜치(${record.branch})와 이번 요청(${branch})이 다르다`);
    }
    if (result.hold || (result.requiresApproval && !recover)) {
      held.push({ operationId: record.operationId, classification: result.classification, reasons: result.reasons });
      settleOperation(record, result);
    } else if (result.classification === 'partially-executed') resumed.push(record);
    else settleOperation(record, result);
  }
  return { held, resumed };
}

/**
 * Provider 로 워크트리를 지우고(브랜치는 보존), 브랜치 삭제는 그 뒤 별도 단계로 한다.
 * 제거 뒤 증거 ref 를 다시 확인해 evidencePreserved 로 돌려준다. 원격을 읽지 못하면 확인하지 못한 것이라 false 다.
 */
function removeWorktree(root, provider, plan, branch, force) {
  const issue = branch ? inferIssue(branch) : null;
  const evidenceBefore = evidenceRefs(root, issue);
  const removal = provider.remove({ ...plan, preserveBranch: true }, { force });
  const removed = removal.verified && removal.worktreeRemoved;
  return {
    provider: removal.provider,
    worktreeRemoved: removed,
    reason: removed ? null : removal.detail ?? removal.errorCode,
    ...deleteBranches(root, branch, evidenceBefore, { removed, expectedHeadSha: plan.headSha }),
    remainingFiles: removal.remainingFiles,
    verified: removal.verified,
    recoveryRequired: removal.recoveryRequired,
    errorCode: removal.errorCode,
    herdrWorkspace: removal.herdrWorkspace ?? null,
  };
}

/** 폴더가 없는 워크트리의 등록을 지우고 브랜치를 정리한다. 결과 형식은 removeWorktree 와 같다. */
function removeMissing(root, entry, branch) {
  const evidenceBefore = evidenceRefs(root, branch ? inferIssue(branch) : null);
  const { reason, herdrWorkspace } = removeRegistration(root, entry.path);
  const removed = !reason;
  return {
    provider: PROVIDER_NATIVE,
    worktreeRemoved: removed,
    reason,
    ...deleteBranches(root, branch, evidenceBefore, { removed, expectedHeadSha: entry.head }),
    remainingFiles: [],
    verified: removed,
    recoveryRequired: false,
    errorCode: removed ? null : 'REMOVE_FAILED',
    herdrWorkspace,
  };
}

function cleanupBranchMismatch(root, branch, expectedHeadSha) {
  if (!branch) return null;
  const ref = `refs/heads/${branch}`;
  const listed = git(['for-each-ref', '--format=%(objectname) %(refname)', '--', ref], { cwd: root });
  if (listed.code !== 0 || listed.err) return `로컬 브랜치 HEAD 를 확인하지 못했다: ${listed.err || listed.out}`;
  const current = listed.out.split('\n').find((line) => line.endsWith(` ${ref}`))?.split(' ')[0];
  return current && current !== expectedHeadSha ? '로컬 브랜치 HEAD 가 정리 대상 HEAD 와 다르다.' : null;
}

/**
 * 워크트리를 지운 뒤의 단계. 원격 브랜치는 remoteBranchFacts 가 막지 않을 때만 지운다.
 * 로컬 브랜치는 merge 된 것(-d)과, 남겨 둘 원격 브랜치나 merge 된 PR head 가 같은 커밋을 담고 있는 것(-D)만 지운다.
 * 워크트리를 지우지 못했으면(removed: false) 브랜치는 건드리지 않고 증거 ref 만 다시 확인한다.
 */
function deleteBranches(root, branch, evidenceBefore, { removed = true, expectedHeadSha }) {
  const issue = branch ? inferIssue(branch) : null;
  const remote = removed && branch
    ? remoteBranchFacts(root, branch, () => ({
      pr: gitHost.prForBranch(branch, { cwd: root }),
      view: issue ? createTracker(root).issueView(issue) : null,
    }))
    : null;
  let branchDeleted = false;
  let branchReason = null;
  if (removed && branch?.startsWith('evidence/issue-')) branchReason = 'evidence/issue-* 브랜치는 지우지 않음';
  else if (removed && branch) {
    const drop = (flag) => gitAdmin(root, 'issue-merge cleanup', () => {
      const reason = cleanupBranchMismatch(root, branch, expectedHeadSha);
      if (reason) return { reason };
      const deleted = git(['branch', flag, '--', branch], { cwd: root });
      return { refused: deleted.code === 0 ? null : (deleted.err || deleted.out).split('\n')[0].replace(/\.$/, '') };
    });
    let local = drop('-d');
    if (local.refused && ((remote.remoteHead && remote.blockers.length && containsCommit(root, remote.remoteHead, expectedHeadSha))
      || mergedPrContains(root, gitHost.prForBranch(branch, { cwd: root }), expectedHeadSha))) local = drop('-D');
    if (local.reason) return { holdCode: 'CLEANUP_RECOVERY_REQUIRED', reason: local.reason };
    // 중단 뒤 --recover 면 브랜치가 이미 없을 수 있다. 결과는 명령 성패가 아니라 지금 브랜치가 있는지로 정한다.
    branchDeleted = git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root }).code !== 0;
    if (!branchDeleted) branchReason = `로컬 브랜치를 남김: ${local.refused}. squash·rebase merge 면 내용이 base 에 있는지 확인한 뒤 git branch -D 로 지운다`;
  }
  let remoteBranchDeleted = false;
  let trackingError;
  let remoteBranchReason = removed ? null : '워크트리를 지우지 못해 원격 브랜치를 남김';
  const keptForEvidence = [];
  if (remote) {
    if (remote.remoteHead && remote.blockers.some((reason) => reason.startsWith('증거 URL'))) keptForEvidence.push(branch);
    if (!remote.remoteHead && !remote.blockers.length) {
      remoteBranchReason = '원격 브랜치가 없음';
    } else if (remote.blockers.length) {
      remoteBranchReason = remote.blockers.join(', ');
    } else {
      const push = pushTracked(root, 'origin', { ref: `refs/heads/${branch}`, src: null, lease: remote.remoteHead });
      remoteBranchDeleted = push.code === 0;
      remoteBranchReason = remoteBranchDeleted ? null : `원격 삭제 실패: ${push.err || push.out}`;
      if (push.trackingError) trackingError = push.trackingError;
    }
  }
  const expected = evidenceBefore && [...evidenceBefore, ...keptForEvidence.map((name) => `origin:${name}`)];
  const evidenceAfter = evidenceRefs(root, issue, keptForEvidence);
  return {
    branchDeleted,
    ...(branchReason ? { reason: branchReason } : {}),
    remoteBranchDeleted,
    remoteBranchReason,
    ...(trackingError ? { trackingError } : {}),
    evidencePreserved: Boolean(expected && evidenceAfter && expected.every((ref) => evidenceAfter.includes(ref))),
    note: 'evidence/issue-* 브랜치와 증거 URL 이 참조하는 원격 브랜치는 지우지 않는다.',
  };
}

/* ------------------------------------------------------------------ entry */

const [, , sub, ...rest] = process.argv;

// 도움말 요청은 어떤 서브커맨드보다 먼저 처리한다. parseArgs 를 거치면 값 옵션으로 먹혀 사라진다.
if ([sub, ...rest].includes('--help') || [sub, ...rest].includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const COMMANDS = ['phase', 'inventory', 'base-tree', 'plan-dir', 'preflight', 'resolve', 'resolver', 'ci', 'approve', 'merge',
  'close', 'unblocked', 'deps', 'candidates', 'schedule', 'status', 'cleanup', 'cleanup-merged',
  'sync-base', 'close-parents', 'external-merged'];
if (!COMMANDS.includes(sub)) {
  console.error(`✗ ${sub ? `알 수 없는 명령: ${redact(sub)}` : '명령이 필요하다'}\n\n${USAGE}`);
  process.exit(2);
}

const args = parseArgs(rest, ['json', 'dry-run', 'remove', 'force', 'no-status', 'continue', 'abort', 'push', 'recover', 'flow', 'close', 'repair-status']);

// 서브커맨드는 받는 옵션만 허용한다. 오타 옵션이 조용히 무시된 채 실행되지 않게 한다.
const ALLOWED_OPTIONS = {
  inventory: ['base'],
  'base-tree': ['base', 'remove'],
  'plan-dir': [],
  preflight: ['branch', 'onto', 'base'],
  unblocked: ['issue'],
  deps: ['facts'],
  approve: ['operation', 'batch-file', 'worktree', 'branch', 'critic', 'flow'],
  merge: ['pr', 'head', 'method'],
  close: ['issue', 'comment-file', 'no-status', 'integration'],
  cleanup: ['worktree', 'branch', 'head', 'force', 'dry-run', 'recover'],
  'cleanup-merged': ['dry-run'],
  'sync-base': [],
  'close-parents': ['dry-run'],
  'external-merged': ['close', 'repair-status'],
  resolve: ['worktree', 'base', 'continue', 'abort', 'push'],
  resolver: ['set', 'runner', 'worktree', 'step', 'prompt-file', 'out', 'checks-file', 'dry-run'],
  ci: ['set'],
  status: ['issue', 'repo', 'dry-run'],
};
if (ALLOWED_OPTIONS[sub]) {
  const unknown = unknownOptionReason(sub, Object.keys(args).filter((k) => k !== '_' && k !== 'dryRun'), ALLOWED_OPTIONS[sub]);
  if (unknown) {
    console.error(`✗ ${redact(unknown)}\n\n${USAGE}`);
    process.exit(2);
  }
  const empty = Object.keys(args).filter((k) => args[k] === undefined);
  if (empty.length) {
    console.error(`✗ ${sub} 옵션에 값이 필요하다: ${empty.map((k) => `--${k}`).join(', ')}\n\n${USAGE}`);
    process.exit(2);
  }
}

reportSettingsError(() => {
  switch (sub) {
    case 'phase': cmdPhase(args); break;
    case 'inventory': cmdInventory(args); break;
    case 'base-tree': cmdBaseTree(args); break;
    case 'plan-dir': cmdPlanDir(args._); break;
    case 'preflight': cmdPreflight(args); break;
    case 'resolve': cmdResolve(args); break;
    case 'resolver': cmdResolver(args); break;
    case 'ci': cmdCi(args); break;
    case 'approve': cmdApprove(repoRoot, args); break;
    case 'merge': cmdMerge(args); break;
    case 'close': cmdClose(args); break;
    case 'unblocked': cmdUnblocked(args); break;
    case 'deps': cmdDeps(args); break;
    case 'candidates':
    case 'schedule':
      try {
        (sub === 'candidates' ? cmdCandidates : cmdSchedule)(repoRoot(), rest);
      } catch (error) {
        if (![CandidatesError, SchedulerError, JournalError, LockError].some((type) => error instanceof type)) throw error;
        console.error(error.code === 'USAGE' ? `✗ ${redact(error.detail)}\n\n${USAGE}` : `✗ ${redact(error.message)}`);
        process.exit(2);
      }
      break;
    case 'status': {
      const result = setTrackerStatus(createTracker(repoRoot(), { repo: args.repo }), args._[0] ?? args.issue, args._[1], { dryRun: args.dryRun });
      if (!result.status) usageError(`상태 전환 실패: ${result.err}`);
      if (!result.ok) reportStatusFailure(result);
      break;
    }
    case 'cleanup': cmdCleanup(args); break;
    case 'cleanup-merged': {
      const bad = args._.filter((n) => !parseIssueNumber(n));
      if (bad.length) usageError(`cleanup-merged 는 1 이상의 이슈 번호만 받는다: ${bad.join(' ')}`);
      cmdCleanupMerged(repoRoot(), args, { script: fileURLToPath(import.meta.url), autoProceed: autoProceed() });
      break;
    }
    case 'sync-base': cmdSyncBase(repoRoot()); break;
    case 'close-parents': {
      const numbers = args._.map(parseIssueNumber);
      if (!numbers.length || numbers.some((n) => !n)) usageError(`close-parents 에 닫은 이슈 번호가 필요하다: ${args._.join(' ') || '(없음)'}`);
      cmdCloseParents(repoRoot(), numbers, { dryRun: args.dryRun });
      break;
    }
    case 'external-merged': {
      const repairStatus = args['repair-status'];
      if (args.close && repairStatus) usageError('external-merged --close 와 --repair-status 는 함께 쓸 수 없다');
      if (args.close || repairStatus) {
        const pairs = parseConfirmed(args._);
        if (!pairs) usageError(`external-merged ${repairStatus ? '--repair-status' : '--close'} 는 목록에 나온 <이슈 URL> <PR URL> 짝이 필요하다: ${args._.join(' ') || '(없음)'}`);
        cmdExternalMerged(repoRoot(), { pairs, repairStatus });
        break;
      }
      const issues = args._.map(parseIssueNumber);
      if (issues.some((n) => !n)) usageError(`external-merged 는 이슈 번호만 받는다: ${args._.join(' ')}`);
      cmdExternalMerged(repoRoot(), { issues: issues.length ? issues.map(String) : null });
      break;
    }
  }
});
