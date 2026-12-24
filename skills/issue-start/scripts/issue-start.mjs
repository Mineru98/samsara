#!/usr/bin/env node
/**
 * issue-start.mjs — GitHub 이슈 착수 자동화 (저장소 비종속).
 *
 * 서브커맨드
 *   fetch <n>            이슈 본문/코멘트/라벨/첨부 이미지를 .issue/<n>/ 로 수집 (착수 게이트를 먼저 통과해야 한다)
 *   gate <n>             착수 게이트 판정 (본문 선행 ∪ Blocked by · Parent · sub-issue). ready 가 아니면 exit 2
 *   flow <n>             묻지 않고 진행할 단계(--until 또는 저장소 설정 flow.until)를 이슈별로 기록
 *   worktree <n>         이슈 번호 + 영문 slug 로 브랜치와 워크트리 생성
 *   guard                무확인 커밋 전 안전장치 3종 검사
 *   commit-check [<n>]   staged 변경의 이슈 범위 대조와 secret 검사 (보고 전용)
 *   evidence-init <n>    증거 디렉터리 생성 + .gitignore 블록 보장
 *   evidence-commit <n>  증거 파일을 강제 add 하고 커밋
 *   evidence-mirror <n>  기본 브랜치에 증거만 커밋 (코멘트 이미지가 렌더링되게)
 *   evidence-urls <n>    코멘트에 붙일 raw 이미지 URL 출력
 *   branch-push          작업 브랜치 push. 원격 history 를 다시 써야 하면 push 하지 않고 held(exit 3)
 *   base                 기준 브랜치 확인 · --set 으로 저장소 고정 · --default 로 사용자 기본값 고정
 *   migrate              .issue-start / .issue-evidence 를 .issue 로 이관
 *   sync-base            증거 미러 뒤 주 체크아웃의 기본 브랜치를 최신화
 *   environment <n>      승인된 환경 준비(cache·hook) 실행 · 승인 · before 차단 확인 · 정리
 *   operations|worktrees|locks|queue|agents|doctor|overview   읽기 전용 상태 조회 (issue-observe.mjs, references/observe.md)
 *   progress <n>...|--version <X.Y.Z>   완료율 한 줄과 이슈별 단계·PR·담당 tab·막힌 이유 표. 읽기 전용 (issue-progress.mjs)
 *   agent-launch <name> -- <cmd...>   herdr agent 를 띄우는 명령을 그 이름의 lock 아래에서 실행 (issue-agent-launch.mjs)
 *
 * 사용:
 *   node issue-start.mjs fetch 59
 *   node issue-start.mjs worktree 59 --slug fab-tab-active-state
 *   node issue-start.mjs evidence-mirror 59 --push
 *
 * 규칙:
 *   - 워크트리 경로는 ~/.issue/settings.json 의 worktree.layout 이 결정한다.
 *     미결정이면 WORKTREE_LAYOUT_UNSET=1 을 출력하고 exit 2 로 빠진다 (사용자에게 물어야 함).
 *   - 기본 브랜치는 origin/HEAD 로 자동 판별(없으면 main → master)
 *   - 이미 존재하는 브랜치/워크트리는 재사용(멱등)
 *   - 이 이슈의 끝나지 않은 워크트리 생성 기록이 있으면 실제 상태로 재조정한다. 이어서 실행하려면
 *     --recover 승인이 필요하고, 남이 바꾼 상태나 확정할 수 없는 상태면 RECOVERY_HOLD=1 · exit 7 로 멈춘다.
 *   - 워크트리를 만드는 도구는 설정 git.provider(native | worktrunk | auto, 미설정이면 auto)가 실행 전에 정한다.
 *     worktrunk 인데 쓸 수 없으면 PROVIDER_HOLD=<사유> · exit 8 로 멈춘다. native 가 아니면 PROVIDER=<선택> 을 출력한다.
 *     미설정인데 Worktrunk 가 아예 없으면 native 와 같이 아무것도 출력하지 않는다.
 *   - git.worktrunk.autoSetup 이 켜져 있으면 워크트리·메타데이터 준비 뒤 승인된 환경 준비를 끝까지 기다린다.
 *     실패하면 ENVIRONMENT_HOLD=<코드> · exit 9 로 멈추고, before 증거와 무확인 커밋이 막힌다. 기본은 꺼져 있다.
 *
 * 이슈 백엔드는 ~/.issue/settings.json 의 provider 설정이 정한다 (github 기본 | jira).
 * 트래커 호출은 전부 issue-tracker.mjs 를 거친다. 이 파일은 gh 를 직접 부르지 않는다.
 *
 * 요구사항: git, curl, Node 18+, (github 면 gh 로그인 / jira 면 baseUrl·projectKey·토큰)
 */
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, renameSync, readdirSync, copyFileSync,
  realpathSync, lstatSync, readlinkSync, symlinkSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  git, fail, findRepoRoot, unknownOptionReason, repoRoot, currentBranch, isLinkedWorktree, detectRemote, detectBase,
  remoteBranchExists, isIgnored, isIgnoredWithBlock, hasIgnoreBlock,
  slugify, prefixFromLabels, parseIssueNumber, inferIssue,
  issueDir, evidenceDir, evidenceRel, listEvidence, stageEvidence, ensureIgnoreBlock,
  mirrorEvidence, mainCheckout, resolveWorktreePath, getWorktreeLayout, syncBaseCheckout, worktreeDisplayPath,
  setTerminalTitle, readProjectSettings, writeProjectSettings,
  readIssueSettings, getDefaultBaseBranch, setDefaultBaseBranch, projectSettingsPath, resolveSetting, SETTINGS_PATH, WORKSPACE_DIR, LEGACY_WORKSPACE_DIR, LEGACY_EVIDENCE_DIR, WORKTREE_LAYOUTS, STATUS_ORDER,
} from './issue-common.mjs';
import {
  createTracker, evidenceUrls, gateTarget, gitHost, reportStatusFailure, setTrackerStatus,
} from './issue-tracker.mjs';
import { publishDocumentation } from './issue-docs.mjs';
import {
  collectImageReferences, downloadImageReference, findAttribution, validateEvidenceReport,
} from './issue-media.mjs';
import { runIssueStartPhase } from './issue-start-phase.mjs';
import { evaluateGate, gateRecordPath, reasonCodes, reportGate, targetGate, writeGateRecord } from './issue-relations.mjs';
import { GATE_REASON_CODES, GATE_RECORD_VERSION, isDuplicateStartReason, parseGateRecord, validateGateRecord } from './issue-gate-contract.mjs';
import { gateAction } from './issue-ontology.mjs';
import { affectedPaths, runCommitCheckCli, scanMirror, SCANNERS } from './commit-check.mjs';
import { providerFor, selectProvider } from './worktree-provider.mjs';
import {
  approveCache, approveHook, beforeEvidenceGate, environmentSettings, hookLabel, readApprovals, readEnvironment, readProjectHooks,
  MAX_HOOK_TIMEOUT_MS, revokeCache, revokeHook, setupEnvironment, teardownEnvironment,
} from './worktree-environment.mjs';
import { beginOperation, transition } from './issue-journal.mjs';
import { GIT_ADMIN_TIMEOUT_MS, withLocks } from './issue-lock.mjs';
import { runBranchPushCli } from './issue-history.mjs';
import {
  observeWorktreeCreate, pendingOperations, reconcileSettingsUpdate, reconcileWorktreeCreate, settleOperation,
} from './issue-recovery.mjs';
import { reportSettingsError, resolveFlowUntil, writeFlowRecord } from './issue-settings.mjs';
import { COMMANDS as OBSERVE_COMMANDS, runObserveCli } from './issue-observe.mjs';
import { runProgressCli } from './issue-progress.mjs';
import { runAgentLaunchCli } from './issue-agent-launch.mjs';
import { redact } from './issue-redact.mjs';
import { openHerdrWorktree } from './herdr-worktree.mjs';

export { affectedPaths, openHerdrWorktree };

function usage(exitCode = 2, reason = '') {
  const write = exitCode === 0 ? console.log : console.error;
  if (reason) console.error(`✗ ${redact(reason)}\n`);
  write(`사용법:
  node issue-start.mjs fetch <issue-number> [--repo <owner/name>] [--allow-pending-predecessors]
  node issue-start.mjs gate <issue-number> [--repo <owner/name>] [--allow-pending-predecessors]
  node issue-start.mjs flow <issue-number> [--until pr|merge|release | --clear] [--dry-run]
  node issue-start.mjs worktree <issue-number> [options]
  node issue-start.mjs guard [--issue <n>] [--message <커밋 메시지>]
  node issue-start.mjs commit-check [<issue-number>] [--scanner auto|builtin|gitleaks]
  node issue-start.mjs evidence-init|evidence-commit|evidence-mirror|evidence-urls|report-check <issue-number> [options]
  node issue-start.mjs migrate [--dry-run]
  node issue-start.mjs branch-push
  node issue-start.mjs sync-base [--base <branch>]
  node issue-start.mjs base [--set <branch>] [--default <branch>]
  node issue-start.mjs environment <issue-number> [--check|--teardown|--approve-hook <종류[:이름]> [--timeout <초>]|--approve-cache <경로>|--revoke-hook <종류[:이름]>|--revoke-cache <경로>]
  node issue-start.mjs operations|worktrees|locks|queue [--json]
  node issue-start.mjs agents [--issue <n>] [--for <agent-name>] [--json]
  node issue-start.mjs doctor [--offline] [--json]
  node issue-start.mjs overview <issue-number>... [--offline] [--mermaid] [--json]
  node issue-start.mjs progress [<issue-number>...] [--version <X.Y.Z>] [--json]
  node issue-start.mjs status <issue-number> <${STATUS_ORDER.map((s) => s.slice(7)).join('|')}> [--repo <owner/name>]
  node issue-start.mjs phase --request <절대 경로 JSON>   자동 오케스트레이터용 단계 API (contracts/issue-start-phase-api-v1.json)
  node issue-start.mjs agent-launch <name> [--observed-at <epoch-ms>] [--wait-ms <n>] -- <command> [args...]

fetch:
  이슈 본문·코멘트·라벨을 .issue/<번호>/issue.json / issue.md 로 저장하고
  본문에 포함된 이미지를 .issue/<번호>/images/ 로 내려받는다. 착수 게이트가 ready 가 아니면 exit 2.

gate:
  본문 선행 ∪ Blocked by · Parent · sub-issue 로 착수 가능 여부를 실시간 판정한다.
  중복 착수가 보류된 기록이 있으면 ready로 바꾸기 전에 원격 브랜치와 열린 PR을 다시 확인한다.
  GATE=ready|blocked|unverified, GATE_REASONS=${GATE_REASON_CODES.join(',')}
  ready 가 아니면 exit 2. stderr 의 GATE_RECORDED=true 는 검증된 원판정을 <git-common-dir>/samsara/gates/<번호>.json 에 기록했다는 뜻이다 (fetch·worktree 도 같다).

flow:
  어디까지 묻지 않고 진행할지 정해 <git-common-dir>/samsara/flows/<번호>.json 에 기록한다.
  --until 이 없으면 저장소 설정 flow.until(pr|merge)을 쓰고, 둘 다 없으면 기록을 지운다(단계마다 묻는다).
  --clear 는 기록을 지운다. --dry-run 은 정해질 값만 출력한다. 잘못된 값이면 아무것도 바꾸지 않고 exit 1.

worktree options:
  --slug <slug>    브랜치 영문 slug (예: fab-tab-active-state). 생략 시 issue-<번호>
  --prefix <p>     브랜치 prefix (fix|feat|docs|chore|refactor). 생략 시 라벨로 추론
  --branch <name>  브랜치 이름 전체를 직접 지정 (--slug/--prefix 무시)
  --base <branch>  분기 기준 브랜치 (기본: 저장소 설정 기록 → origin/HEAD 판별)
  --layout <l>     이번 실행에 한해 배치 강제 (${WORKTREE_LAYOUTS.join('|')})
  --path <dir>     워크트리 경로 직접 지정 (설정을 우회하는 탈출구)
  --allow-missing-paths  영향 경로가 기준 브랜치에 없고 origin/HEAD 에만 있어도 그대로 만든다
  --allow-pending-predecessors  착수 게이트 사유(닫힘 제외)를 넘겨 병행 착수한다. 넘긴 사유는 gate 기록에 남는다 (fetch·gate 도 같다)
  --recover        중단된 생성의 남은 단계(워크트리 붙이기, 이슈 메타데이터 복사)를 이어서 실행하도록 승인
  --dismiss <id>   직접 확인한 끝나지 않은 생성 기록을 Journal 에서 닫는다. Git 상태는 바꾸지 않는다
  --dry-run        실행 계획과 재조정 분류만 출력

environment options (워크트리 안에서 실행):
  (없음)                  승인된 cache 복사와 hook 을 실행하고 끝날 때까지 기다린다. 실패하면 ENVIRONMENT_HOLD · exit 9
  --check                 before 증거를 수집해도 되는지 확인한다. 막히면 BEFORE_GATE=<코드> · exit 9
  --approve-hook <h>      .config/wt.toml 의 지원 hook(pre-start) 을 지금 명령 그대로 SAMSARA 승인 기록에 올린다
  --timeout <초>          --approve-hook 과 함께. hook 시간 제한 (기본 600)
  --approve-cache <경로>  원본 체크아웃에서 복사해 올 무시 대상 cache 경로를 승인한다 (예: node_modules). 없는 경로·추적 파일은 거부
  --revoke-hook <h>       hook 승인을 철회한다 (주 체크아웃에서도 된다)
  --revoke-cache <경로>   cache 승인을 철회한다 (주 체크아웃에서도 된다)
  --teardown              이 이슈의 환경 준비가 만든 cache 복사본과 포트 기록만 되돌린다

base options:
  --set <branch>      이 저장소의 기준 브랜치를 저장소 설정에 고정
                      (주 체크아웃의 .issue/settings.json, bare 저장소는 <git-common-dir>/samsara/settings.json)
  --default <branch>  저장소에서 판별이 안 될 때 쓸 사용자 기본값을 고정

evidence options:
  --push           evidence-mirror 에서 push 까지 수행
  --mirrorRef <r>  evidence-urls 에서 쓸 미러 ref
  --repo <o/n>     대상 저장소 (기본: 현재 디렉터리의 origin)
  -h, --help       이 도움말
`);
  process.exit(exitCode);
}

/* ------------------------------------------------------------------ fetch */

export function collectImageUrls(text, sourceUrl) {
  return collectImageReferences([{ text, source: 'text', sourceUrl }])
    .filter((ref) => ref.inline && ref.resolvedUrl)
    .map((ref) => ref.resolvedUrl);
}

export function downloadImage(url, dir, index, auth) {
  return downloadImageReference(url, dir, index, auth);
}

const DUPLICATE_HOLD = 'DUPLICATE_START_HOLD';

function pendingDuplicateStart(root, number) {
  const file = gateRecordPath(root, number);
  if (!file || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const record = parseGateRecord(readFileSync(file, 'utf8'), number);
  return record?.reasons.find(isDuplicateStartReason);
}

function runGate(root, tracker, number, { allowPendingPredecessors = false, dryRun = false, command, issue, branch } = {}) {
  const gate = evaluateGate(tracker, number, { allowPendingPredecessors, issue });
  const origin = git(['config', '--get', 'remote.origin.url'], { cwd: root });
  const result = targetGate(gate, gateTarget(origin.code === 0 ? origin.out : null, { root }));
  const pending = (command === 'gate' || result.gate !== 'ready') && pendingDuplicateStart(root, number);
  const requestedBranch = command === 'gate' ? pending?.requestedBranch ?? null : branch ?? currentBranch(root);
  const hold = result.gate === 'ready' && (command !== 'gate' || pending)
    && gitHost.duplicateStart(root, number, detectRemote(root), requestedBranch, result.target.tracker);
  const diagnostic = hold && `${DUPLICATE_HOLD}=${hold.detail}`;
  if (hold) {
    result.gate = hold.code === 'UNVERIFIED' ? 'unverified' : 'blocked';
    result.reasons.push({ code: hold.code, detail: hold.code === 'UNVERIFIED' ? diagnostic : hold.detail, issues: [number], requestedBranch });
  } else if (pending && result.gate !== 'ready') {
    result.reasons.push({ code: 'UNVERIFIED', detail: `${DUPLICATE_HOLD}=관계 판정 후 중복 착수 재확인 필요`, issues: [number], requestedBranch: pending.requestedBranch ?? null });
  }
  const record = !dryRun && writeGateRecord(root, result, { command });
  const valid = !dryRun && validateGateRecord({ ...result, schemaVersion: GATE_RECORD_VERSION, command }, number);
  console.error(`GATE_RECORDED=${Boolean(record && valid)}`);
  if (!dryRun) {
    if (!record) fail('착수 게이트 기록 쓰기에 실패했다.');
    if (!valid) {
      fail('착수 게이트 기록 검증에 실패했다. unverified 기록으로 교체했다.');
    }
  }
  reportGate(result);
  if (hold && command !== 'gate') {
    console.error(diagnostic);
    process.exit(10);
  }
  return result;
}

/** gate <n>: GATE=ready|blocked|unverified, GATE_REASONS=<코드,...>. ready 가 아니면 exit 2. */
function cmdGate(number, root, opts) {
  const tracker = createTracker(root, { repo: opts.repo });
  const result = runGate(root, tracker, number, { ...opts, command: 'gate' });
  console.log(`GATE=${result.gate}`);
  console.log(`GATE_REASONS=${reasonCodes(result.reasons).join(',')}`);
  if (result.bypassed.length) console.log(`GATE_BYPASSED=${reasonCodes(result.bypassed).join(',')}`);
  if (result.gate !== 'ready') process.exit(2);
}

function cmdFlow(number, root, opts) {
  if (opts.clear && opts.until !== undefined) usage(2, '--until 과 --clear 는 함께 쓰지 않는다');
  const flow = opts.clear ? { until: null, source: 'none' } : resolveFlowUntil(root, opts.until);
  if (!opts.dryRun) writeFlowRecord(root, number, flow);
  console.log(`FLOW_UNTIL=${flow.until ?? ''}`);
  console.log(`FLOW_SOURCE=${flow.source}`);
}

function cmdFetch(number, root, tracker, providedAuth, { allowPendingPredecessors = false, dryRun = false } = {}) {
  const auth = providedAuth || tracker.auth();
  if (!auth.ok) {
    console.error('✗ ' + tracker.provider + ' 인증 실패: ' + auth.detail);
    if (auth.hint) console.error('  ' + auth.hint);
    process.exit(4);
  }

  const issue = tracker.issueView(number);
  if (issue) {
    // 본문 선행 ∪ Blocked by · Parent · sub-issue 를 실시간으로 판정한다. 조회에 실패하면 통과로 보지 않는다(UNVERIFIED).
    const gate = runGate(root, tracker, number, { allowPendingPredecessors, dryRun, command: 'fetch', issue });
    const guard = gateAction('start', {
      gitRepo: git(['rev-parse', '--show-toplevel'], { cwd: root }).code === 0,
      trackerAuth: auth.ok,
      issueExists: true,
      trackerStateOpen: String(issue.state ?? '').toUpperCase() === 'OPEN',
      readyChecked: true,
      ready: gate.gate === 'ready',
    });
    if (!guard.ok) {
      if (gate.gate !== 'ready') console.error(`GATE=${gate.gate}\nGATE_REASONS=${reasonCodes(gate.reasons).join(',')}`);
      console.error('✗ start 온톨로지 guard 실패: ' + guard.error);
      process.exit(2);
    }
  }
  if (!issue) {
    runGate(root, { provider: tracker.provider, issueLookup: () => ({ error: '이슈 조회 실패' }) }, number,
      { dryRun, command: 'fetch' });
    fail(`이슈 ${tracker.displayKey(number)} 를 읽지 못했다. 번호와 트래커 설정을 확인한다.`);
  }

  if (dryRun) return;
  const dir = issueDir(root, number);
  const imagesDir = path.join(dir, 'images');
  mkdirSync(imagesDir, { recursive: true });
  ensureIgnoreBlock(root);

  writeFileSync(path.join(dir, 'issue.json'), `${JSON.stringify(issue, null, 2)}\n`);

  const labels = (issue.labels ?? []).map((l) => l.name);
  const display = issue.key ?? `#${issue.number}`;
  const md = [
    `# ${display} ${issue.title}`,
    '',
    `- 상태: ${issue.state}${issue.statusName ? ` (${issue.statusName})` : ''}`,
    `- URL: ${issue.url}`,
    `- 라벨: ${labels.join(', ') || '(없음)'}`,
    `- 담당: ${(issue.assignees ?? []).map((a) => a.login).join(', ') || '(없음)'}`,
    `- 마일스톤: ${issue.milestone?.title ?? '(없음)'}`,
    '',
    '## 본문',
    '',
    issue.body?.trim() || '(본문 없음)',
    '',
  ];
  for (const c of issue.comments ?? []) {
    md.push(`## 코멘트 — ${c.author?.login ?? 'unknown'} (${c.createdAt ?? ''})`, '', c.body ?? '', '');
  }
  writeFileSync(path.join(dir, 'issue.md'), `${md.join('\n')}\n`);

  const sources = [
    { text: issue.body, source: `${display} 본문`, sourceUrl: issue.url },
    ...(issue.comments ?? []).map((comment, index) => ({
      text: comment.body,
      source: `${display} 댓글 ${index + 1}`,
      sourceUrl: comment.url ?? issue.url,
    })),
  ];
  const references = collectImageReferences(sources);
  const inline = references.filter((ref) => ref.inline);
  const attachmentAuth = inline.length ? tracker.attachmentAuth() : null;
  const downloads = inline.map((ref, i) => downloadImageReference(ref, imagesDir, i + 1, attachmentAuth));

  const rel = (p) => {
    const r = path.relative(root, p);
    return r.startsWith('..') ? p : r;
  };
  console.log(`✓ 이슈 ${display} 수집 완료 — ${issue.title}`);
  console.log(`  라벨: ${labels.join(', ') || '(없음)'} / 상태: ${issue.state}`);
  console.log(`  본문: ${rel(path.join(dir, 'issue.md'))}`);
  if (!references.length) console.log('  이미지: 없음');
  for (const d of downloads) {
    if (d.ok) {
      console.log(`  이미지: ${rel(d.path)}  ← ${d.originalUrl} (${d.source})`);
      if (d.warning) console.log(`    경고: ${d.warning}`);
    }
    else {
      console.log(`  이미지 실패: ${d.originalUrl}`);
      console.log(`    위치: ${d.source} / 해석: ${d.resolvedUrl ?? '(실패)'} / 이유: ${d.reason}`);
    }
  }
  for (const ref of references.filter((candidate) => !candidate.inline)) {
    console.log(`  이미지 후보 제외: ${ref.originalUrl}`);
    console.log(`    위치: ${ref.source} / 유형: ${ref.syntax}, ${ref.kind} / 이유: 인라인 이미지 문법이 아님`);
  }
  console.log('');
  console.log(`SUGGESTED_PREFIX=${prefixFromLabels(labels)}`);
  console.log(`ISSUE_DIR=${rel(dir)}`);
  console.log(`IMAGE_FILES=${downloads.filter((d) => d.ok).map((d) => rel(d.path)).join(' ')}`);
}

/* --------------------------------------------------------------- worktree */

function issueJson(root, number) {
  const file = path.join(issueDir(root, number), 'issue.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function labelsOf(root, number) {
  return (issueJson(root, number).labels ?? []).map((l) => l.name);
}

/**
 * 새 브랜치를 기준 브랜치에서 떼기 전에, 기준 기록이 낡았는지 본다.
 * 영향 경로 중 기준에는 없고 origin/HEAD 에는 있는 것이 하나라도 있으면 낡은 기준으로 보고 만들기 전에 멈춘다 (exit 5).
 * 새로 만들 파일·상대 경로처럼 어느 쪽에도 없는 경로는 판단 근거로 삼지 않는다.
 */
function checkBasePaths(root, remote, base, number) {
  // clone 이 아니면 origin/HEAD 가 없으므로 detectBase 와 같은 main → master 순서로 폴백한다.
  const head = git(['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`], { cwd: root }).out
    .replace(`refs/remotes/${remote}/`, '')
    || ['main', 'master'].find((b) => remoteBranchExists(root, remote, b));
  if (!head || head === base) return;
  const ref = `${remote}/${base}`;
  const exists = (r, p) => git(['cat-file', '-e', `${r}:${p}`], { cwd: root }).code === 0;
  const absent = affectedPaths(issueJson(root, number).body).filter((p) => !exists(ref, p));
  if (!absent.length) return;
  git(['fetch', remote, head, '--prune'], { cwd: root });
  const missing = absent.filter((p) => exists(`${remote}/${head}`, p));
  if (!missing.length) return;
  const candidate = head;
  const recorded = readProjectSettings(root).git;

  console.error([
    `✗ 기준 브랜치 ${ref} 에 이슈 #${number} 의 영향 경로가 없다. 워크트리를 만들지 않았다.`,
    ...missing.map((p) => `    - ${p}`),
    recorded?.baseBranch === base
      ? `  기준 출처: ${projectSettingsPath(root)} git.baseBranch (기록 시각 ${recorded.detectedAt ?? '알 수 없음'})`
      : null,
    `  위 경로는 ${remote}/${candidate} 에는 있다.`,
    '  기준 고정: base --set <branch> / 이번만: --base <branch> / 이 기준이 맞으면: --allow-missing-paths',
  ].filter(Boolean).join('\n'));
  console.log(`BASE_PATHS_MISSING=${missing.join(',')}`);
  console.log(`BASE=${base}`);
  console.log(`BASE_CANDIDATE=${candidate}`);
  process.exit(5);
}

/**
 * 워크트리 정책을 계획한다. 브랜치 이름, 배치, 경로, 원격, 기준 브랜치를 정할 뿐 git 실행은 하지 않는다.
 * layout 이 정해지지 않았고 --path 도 없으면 worktreePath 는 null 이다.
 */
export function planWorktree(number, root, opts) {
  const persist = !opts.dryRun;
  const slug = slugify(opts.slug ?? '');
  if (opts.slug && !slug) console.error(`! slug "${opts.slug}" 에 영문·숫자가 없어 issue-${number} 로 대신한다. 영문 kebab-case slug 를 --slug 로 넘기면 바뀐다.`);
  const branch = opts.branch
    || `${opts.prefix || prefixFromLabels(labelsOf(root, number))}/${number}-${slug || `issue-${number}`}`;
  checkBranchName(root, number, branch);
  const remote = detectRemote(root);
  const base = detectBase(root, remote, opts.base, { persist });
  if (branch === base) fail(`기준 브랜치 ${base} 를 작업 브랜치로 쓰지 않는다.\n  --branch 를 <prefix>/${number}-<slug> 로 고친다.`);
  const layout = getWorktreeLayout({ root, override: opts.layout, persist });
  const worktreePath = opts.path ? path.resolve(opts.path) : resolveWorktreePath(root, number, opts.slug, layout);
  return { remote, base, branch, layout, worktreePath };
}

/** dry-run 과 실제 실행이 같은 판정을 내도록, git 에 넘기기 전에 브랜치 이름과 이슈 번호를 확인한다. */
function checkBranchName(root, number, branch) {
  const owner = inferIssue(branch);
  if (owner && Number(owner) !== number) {
    fail(`브랜치 ${branch} 는 이슈 #${owner} 의 브랜치다. 이슈 #${number} 의 워크트리로 쓰지 않는다.\n`
      + `  --branch 를 <prefix>/${number}-<slug> 로 고친다.`);
  }
  if (git(['check-ref-format', '--branch', branch], { cwd: root }).code !== 0) {
    fail(`올바른 브랜치 이름이 아니다: ${branch}\n  공백·..·.lock·- 로 시작하는 이름은 git 이 받지 않는다.`);
  }
}

/**
 * 착수 게이트가 ready 가 아니면 워크트리를 만들지 않는다(fetch 와 같은 판정).
 * fetch 가 남긴 issue.json 은 쓰지 않고 트래커에서 실시간으로 읽는다. fetch 뒤에 건 Blocked by 도 여기서 잡는다.
 * 본문·관계·선행을 조회하지 못하면 통과로 보지 않고 멈춘다(UNVERIFIED).
 */
function checkWorktreeGate(root, number, opts, branch) {
  const tracker = createTracker(root, { repo: opts.repo, settings: readIssueSettings({ persist: !opts.dryRun }) });
  const gate = runGate(root, tracker, number, {
    allowPendingPredecessors: opts.allowPendingPredecessors, dryRun: opts.dryRun, command: 'worktree', branch,
  });
  if (gate.gate === 'ready') return;
  const what = gate.gate === 'blocked' ? '착수 게이트가 막혀' : '착수 게이트를 확인하지 못해';
  console.error(`✗ ${what} 워크트리를 만들지 않았다. (GATE=${gate.gate} GATE_REASONS=${reasonCodes(gate.reasons).join(',')})\n`
    + '  다음 행동: 선행·조상 이슈를 닫거나 status:close 로 옮기고, 조회 실패면 트래커 인증·네트워크·gh 버전(2.94.0 이상)을 확인한 뒤 다시 실행한다.'
    + ' 병행 착수가 맞으면 --allow-pending-predecessors 를 붙인다(닫힌 이슈·조상·판정 대상 확인 실패는 넘길 수 없다).');
  process.exit(2);
}

/**
 * 워크트리가 저장소 안이면 저장소 기준 상대 경로를, 아니면 null 을 돌려준다.
 * 심볼릭 링크를 거쳐도 같은 판정이 나오도록, 아직 없는 경로는 존재하는 가장 가까운 조상까지 실제 경로로 푼다.
 */
function repositoryRelative(root, target) {
  const missing = [];
  let existing = target;
  while (!existsSync(existing) && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  const rel = path.relative(realpathSync(root), path.join(realpathSync(existing), ...missing));
  const outside = !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return outside ? null : rel.split(path.sep).join('/');
}

/**
 * 이 이슈의 링크된 워크트리 안에서 부르면(herdr-orch 가 tab 보다 먼저 만든 워크트리, #590) 새로 만들지 않고
 * 주 체크아웃 기준·현재 브랜치로 그 워크트리를 재사용한다. --branch·--path 를 주면 지금처럼 그 값을 따른다.
 */
function reentryTarget(number, root, opts) {
  if (opts.branch || opts.path || !isLinkedWorktree(root)) return { root, opts };
  const branch = currentBranch(root);
  const main = mainCheckout(root);
  if (!branch || Number(inferIssue(branch)) !== number || !main) return { root, opts };
  console.error(`! 이슈 #${number} 의 워크트리 안에서 실행했다. 새로 만들지 않고 이 워크트리(${branch})를 재사용한다.`);
  return { root: main, opts: { ...opts, branch } };
}

function cmdWorktree(number, root, opts) {
  const persist = !opts.dryRun;
  const { remote, base, branch, layout, worktreePath: wtPath } = planWorktree(number, root, opts);

  if (opts.path) {
    if (layout && wtPath !== resolveWorktreePath(root, number, opts.slug, layout)) {
      console.error(`! 설정(layout=${layout})과 다른 경로를 강제한다: ${wtPath}`);
    }
  } else if (!layout) {
    // 배치 방식이 아직 정해지지 않았다. 스킬이 사용자에게 1회 물어 고정해야 한다.
    console.error('✗ 워크트리 배치 방식이 결정되지 않았다.');
    console.log('WORKTREE_LAYOUT_UNSET=1');
    console.log(`WORKTREE_LAYOUT_CHOICES=${WORKTREE_LAYOUTS.join(',')}`);
    process.exit(2);
  }

  const selection = chooseProvider(root);
  const provider = providerFor(selection);
  const plan = provider.planCreate({
    repositoryRoot: root, remote, branch, baseRef: base, worktreePath: wtPath,
  });
  // 이미 착수한 이슈에 다시 들어가는 경우(기존 워크트리 재사용, 끝나지 않은 생성 기록의 복구·정리)는 선행을 다시 막지 않는다.
  // --recover·--dismiss 는 이 이슈에 끝나지 않은 기록이 실제로 있을 때만 재진입이다. 그렇지 않으면 선행 우회가 된다.
  const reentry = plan.creationMode === 'existing-worktree'
    || ((opts.recover || opts.dismiss?.length > 0)
      && pendingOperations(root, { operationType: 'worktree-create', issueId: number }).pending.length > 0);
  if (reentry) console.error('GATE_RECORDED=false');
  else checkWorktreeGate(root, number, opts, branch);
  // 저장소 안 워크트리는 layout·--path 와 무관하게 부모가 사본 전체를 추적할 수 있다.
  // 판정은 실제로 쓰일 경로로 한다. 이미 붙은 워크트리를 재사용하면 요청 경로가 아니라 그 경로다.
  // .issue/** 무시가 깨져 있으면 부모에서 git add -A 한 방에 사고가 나므로 먼저 막는다.
  const plannedPath = plan.existingPath ?? wtPath;
  const pathInRepository = repositoryRelative(root, plannedPath);
  const childrenPath = !plan.existingPath && !opts.path && layout === 'children'
    ? path.relative(root, wtPath).split(path.sep).join('/')
    : null;
  const notIgnored = (probe = `${pathInRepository}/`) => fail(
    childrenPath
      ? `children 배치인데 ${probe} 가 무시되지 않는다.\n`
        + '  .gitignore 의 .issue 블록을 확인한다. 이대로 두면 부모 저장소가 워크트리 전체를 추적한다.'
      : `저장소 안 워크트리인데 ${pathInRepository}/ 가 무시되지 않는다.\n`
        + `  저장소 안이면 ${WORKSPACE_DIR}/worktrees/<이름> 경로를 쓰고 .gitignore 의 .issue 블록을 확인한다.`
        + ' 이대로 두면 부모 저장소가 워크트리 전체를 추적한다.',
  );
  // 기본 children 위치가 링크를 통해 다른 위치로 바뀌면 Git 이 원래 경로를 무시하지 않는다.
  if (childrenPath && childrenPath !== pathInRepository) notIgnored(`${childrenPath}/.git`);
  if (pathInRepository) {
    const directoryExists = lstatSync(path.join(root, pathInRepository), { throwIfNoEntry: false })?.isDirectory();
    // 임시 워크트리에서도 기존 디렉터리 전용 ignore 패턴을 적용한다.
    const directoryProbe = directoryExists ? `${pathInRepository}/` : pathInRepository;
    const probes = [`${pathInRepository}/.git`, directoryProbe];
    // .issue/ 안에서 블록이 폴더째 무시하는 워크트리 자리는 children 위치(.issue/worktrees/<이름>)뿐이다.
    // .issue/<n>/ 같은 자리는 블록이 일부러 무시를 풀고, 아직 없는 폴더는 check-ignore 로 미리 판정할 수 없다.
    // .issue/ 밖은 블록을 쓰기 전에 이미 무시되고 있어야 한다. 그래야 dry-run 과 실제 실행이 같은 결과를 내고,
    // 실패할 실행이 .gitignore 를 바꾸지 않는다.
    const [top, middle, ...rest] = pathInRepository.split('/');
    const inWorkspace = top === WORKSPACE_DIR;
    // 블록의 !.issue/*/evidence/** 가 .issue/worktrees/evidence 도 무시를 풀므로 그 이름은 자리에서 뺀다.
    const childrenSlot = inWorkspace && middle === 'worktrees' && rest.length === 1 && rest[0] !== 'evidence';
    if (inWorkspace ? !childrenSlot : !probes.every((probe) => isIgnored(root, probe))) notIgnored();

    if (persist) ensureIgnoreBlock(root);
    else if (!hasIgnoreBlock(root)) console.error('(dry-run) 실제 실행에서 .gitignore 에 .issue 블록을 추가한다.');
    const unignored = probes.find((probe) => !isIgnoredWithBlock(root, probe));
    if (unignored) notIgnored(unignored);
  }

  const origin = {
    'existing-worktree': '기존 재사용',
    'local-branch': '기존 재사용',
    'remote-branch': `원격 브랜치 재사용, ${remote}/${branch} 추적`,
    'new-branch': `신규, ${remote}/${base} 기준`,
  }[plan.creationMode];
  console.log([
    `  브랜치 : ${branch} (${origin})`,
    `  워크트리: ${wtPath}${plan.existingPath ? ` (이미 ${plan.existingPath} 에 연결됨)` : ''}`,
  ].join('\n'));

  // 실제 실행은 로컬 브랜치가 아니면 만들기 전에 기준을 받아온다. dry-run 은 받아오지 않고 원격에 기준이 있는지만 묻는다.
  if (opts.dryRun && ['new-branch', 'remote-branch'].includes(plan.creationMode)) {
    const probe = git(['ls-remote', '--exit-code', '--heads', remote, `refs/heads/${base}`], { cwd: root, timeout: 30_000 });
    if (probe.code === 2) fail(`기준 브랜치 ${remote}/${base} 가 원격에 없다. 실제 실행도 받아오기에서 멈춘다.\n  이번만: --base <branch> / 기준 고정: base --set <branch>`);
    if (probe.code !== 0) console.error(`! (dry-run) 원격 미확인: ${remote} 에 닿지 못했다. 실제 실행은 받아오기가 실패하면 만들지 않고 멈춘다.`);
  }

  const pathTaken = () => {
    console.error(`✗ 경로가 이미 존재한다: ${wtPath} — --path 로 다른 경로를 지정하라.`);
    process.exit(1);
  };

  const reconcileOpts = {
    pendingMetadata: (target) => carryIssueDir(root, target, number, { dryRun: true }),
    differingMetadata: (target) => {
      const differing = [];
      carryIssueDir(root, target, number, { dryRun: true, differing });
      return differing;
    },
  };
  if (opts.dryRun) {
    reconcileWorktree(root, number, { ...reconcileOpts, approved: opts.recover, settle: false, branch, wtPath, dismiss: opts.dismiss });
    if (plan.pathExists) pathTaken();
    console.log('\n(dry-run) 아무것도 생성하지 않았다.');
    console.log(`WORKTREE_PATH=${plannedPath}`);
    console.log(`WORKTREE_DISPLAY=${worktreeDisplayPath(root, plannedPath)}`);
    console.log(`BRANCH=${branch}`);
    return;
  }

  // 재조정부터 결과 기록까지 이슈 lock 안에서 한다. 남은 running 기록은 lock 을 쥔 프로세스가 죽은 뒤의 것이다.
  // 설정 쓰기(shared-settings lock)는 planWorktree·ensureIgnoreBlock 에서 끝났으므로 이 안에서 하지 않는다.
  return withLocks([{ scope: 'issue', id: number }], () => {
    const resumed = reconcileWorktree(root, number, { ...reconcileOpts, approved: opts.recover, settle: true, branch, wtPath, dismiss: opts.dismiss });
    // lock 을 기다리는 동안 같은 이슈의 다른 요청이 워크트리를 만들었을 수 있다. lock 밖에서 세운 계획을 쓰지 않는다.
    const current = provider.planCreate({ repositoryRoot: root, remote, branch, baseRef: base, worktreePath: wtPath });
    return createWorktree(root, number, opts, {
      provider, selection, plan: current, remote, base, branch, wtPath, pathTaken, resumed,
    });
  }, { cwd: root, operation: 'issue-start worktree', timeoutMs: GIT_ADMIN_TIMEOUT_MS });
}

/**
 * git.provider 로 실행 전에 Provider 를 고른다(dry-run 포함). native 거나, 미설정인데 Worktrunk 가 없으면 아무것도 출력하지 않는다.
 * worktrunk 인데 필요한 기능을 쓸 수 없으면 아무것도 만들지 않고 PROVIDER_HOLD · exit 8 로 멈춘다.
 * native 대체는 auto(미설정 포함)일 때만, 실행 전에만 일어나고 그 사실을 알린다.
 */
function chooseProvider(root) {
  const { value: mode, source } = resolveSetting('git.provider', { root });
  const selection = selectProvider({ mode, implicit: source === 'default' });
  if (selection.provider === 'native' && !selection.fellBack) return selection;
  if (selection.status === 'held') {
    console.error(`✗ git.provider=${mode} 인데 Worktrunk 를 쓸 수 없다(${selection.errorCode}): ${selection.reason}`);
    console.error('  워크트리를 만들지 않았다. Worktrunk 를 설치·갱신하거나, 실행 전 native 대체를 허용하려면 git.provider 를 auto 로 둔다.');
    console.log(`PROVIDER_HOLD=${selection.errorCode}`);
    process.exit(8);
  }
  if (selection.fellBack) {
    const label = selection.implicit ? 'git.provider 미설정(기본 auto)' : 'git.provider=auto';
    console.error(`! ${label}: Worktrunk 를 쓸 수 없어 native 로 실행한다(${selection.errorCode}): ${selection.reason}`);
  }
  console.log(`PROVIDER=${selection.provider}`);
  return selection;
}

/**
 * 이 이슈의 끝나지 않은 워크트리 생성 기록을 실제 상태로 분류해 알린다.
 * 보류(남이 바꾼 상태, 확정할 수 없는 상태, 승인 없는 부분 실행)가 하나라도 있으면 exit 7 로 멈춘다(dry-run 은 알리기만 한다).
 * 승인된 부분 실행은 이번 요청과 브랜치·경로가 같을 때만 이어서 실행할 기록으로 돌려준다.
 * 이미 끝났거나 실행되지 않은 기록은 Journal 에서 닫는다. dismiss 에 든 보류 기록은 재조정하지 않고 cancelled 로 닫는다.
 */
function reconcileWorktree(root, number, {
  approved, settle, pendingMetadata, differingMetadata, branch, wtPath, dismiss = [],
}) {
  const found = pendingOperations(root, { operationType: 'worktree-create', issueId: number });
  const { unreadable } = found;
  const unknownIds = dismiss.filter((id) => !found.pending.some((record) => record.operationId === id));
  if (unknownIds.length > 0) fail(`이 이슈의 끝나지 않은 워크트리 생성 기록이 아니다: ${unknownIds.join(', ')}`);
  const pending = found.pending.filter((record) => {
    if (!dismiss.includes(record.operationId)) return true;
    if (!settle) return false;
    // 이슈 lock 안이므로 이 기록을 쓰던 프로세스는 이미 끝났다. 전이표대로 running·interrupted 는 recovery-required 를 거친다.
    const closing = ['running', 'interrupted'].includes(record.status)
      ? transition(record, 'recovery-required', { errorCode: 'DISMISSED' })
      : record;
    transition(closing, 'cancelled', { errorCode: 'DISMISSED' });
    console.error(`! 기록을 닫았다: ${record.operationId} (실제 브랜치·워크트리는 그대로다)`);
    return false;
  });
  for (const item of unreadable) console.error(`! journal 파일을 읽지 못해 재조정에서 뺐다(${item.error}): ${item.file}`);
  const settleQuietly = (record, result) => {
    if (!settle) return;
    try {
      settleOperation(record, result);
    } catch (error) {
      console.error(`! journal 기록 실패 (${record.operationId}): ${error.message}`);
    }
  };

  const resumed = [];
  const held = [];
  for (const record of pending) {
    const result = reconcileWorktreeCreate(root, record, { pendingMetadata });
    if (result.classification === 'partially-executed'
      && (record.branch !== branch || path.resolve(record.worktreePath) !== path.resolve(wtPath))) {
      Object.assign(result, { hold: true, retryable: false, action: 'inspect' });
      result.reasons.push(`기록(${record.branch}, ${record.worktreePath})과 이번 요청(${branch}, ${wtPath})이 달라 이어서 실행하지 않는다`);
    }
    console.log(`RECOVERY=${record.operationId} ${result.classification} retryable=${result.retryable} action=${result.action}`);
    for (const reason of result.reasons) console.error(`  · ${reason}`);
    if (result.action === 'copy-issue-metadata') {
      for (const { file, change } of differingMetadata(record.worktreePath)) {
        console.error({
          remove: `  · --recover 가 지울 임시 파일: ${file}`,
          replace: `  · --recover 가 원본으로 바꿀 자리(원본과 다르다): ${file}`,
          block: `  · 파일과 폴더가 엇갈려 --recover 로 바꿀 수 없다. 직접 치운다: ${file}`,
          unreadable: `  · 읽을 수 없어 --recover 가 보류할 폴더. 권한을 고친다: ${file}`,
        }[change]);
      }
    }
    if (result.hold || (result.requiresApproval && !approved)) {
      held.push(result);
      settleQuietly(record, result);
    } else if (result.classification === 'partially-executed') resumed.push({ record, result });
    else settleQuietly(record, result);
  }
  if (held.length > 0) {
    console.error(held.some((result) => result.hold)
      ? '✗ 다른 주체가 바꿨거나 확정할 수 없는 상태라 이어서 실행하지 않았다. 직접 확인한 뒤 정리한다.'
      : '✗ 중단된 워크트리 생성이 있다. 남은 단계를 이어서 실행하려면 --recover 를 붙여 다시 실행한다.');
    console.log('RECOVERY_HOLD=1');
    if (settle) process.exit(7);
  }
  return resumed;
}

function createWorktree(root, number, opts, {
  provider, selection, plan, remote, base, branch, wtPath, pathTaken, resumed,
}) {
  let operation = null;
  if (plan.creationMode !== 'existing-worktree') {
    operation = beginOperation({
      cwd: root,
      operationType: 'worktree-create',
      idempotencyKey: `worktree-create:${number}:${branch}`,
      issueId: number,
      provider: plan.provider,
      providerSelection: {
        mode: selection.mode,
        provider: selection.provider,
        version: selection.version,
        fellBack: selection.fellBack,
        errorCode: selection.errorCode,
        reason: selection.reason,
      },
      branch,
      worktreePath: wtPath,
      creationMode: plan.creationMode,
    });
    operation = transition(operation, 'prepared');
  }

  const result = provider.create(plan, {
    beforeCreate: ({ creationMode, expectedBaseSha }) => {
      if (creationMode === 'new-branch' && !opts.allowMissingPaths) checkBasePaths(root, remote, base, number);
      operation = transition(operation, 'running', { creationMode, expectedBaseSha });
    },
  });
  // journal 은 정본이 아니다. 워크트리는 이미 결과대로 있으므로 기록 실패가 남은 준비를 막지 않는다.
  const journalSafely = (fn, op) => {
    try {
      fn();
    } catch (error) {
      console.error(`! journal 기록 실패 (${op.operationId}): ${error.message}`);
    }
  };
  for (const warning of result.warnings) console.error(`! ${warning}`);
  if (result.status !== 'ok') {
    if (operation) journalSafely(() => finishWorktreeOperation(root, operation, result), operation);
    if (result.errorCode === 'PATH_EXISTS') pathTaken();
    if (result.recoveryRequired) {
      console.error(`! ${result.provider} 실행이 일부 상태를 남겼을 수 있다. 다른 Provider 로 다시 시도하지 않았다.`);
      console.error('  다시 실행하면 재조정이 실제 Git 상태를 분류한다(RECOVERY_HOLD · exit 7).');
    }
    fail(result.detail);
  }

  const finalPath = result.reused ? result.path : wtPath;
  // .issue/<번호>/ 는 gitignore 대상이라 워크트리로 따라오지 않는다.
  // 복사하지 않으면 워크트리 안에서 plan.md 도 이슈 본문도 읽을 수 없다. 재사용할 때는 빠진 파일만 채운다.
  // 복사까지 끝나야 생성이 끝난 것이다. 그 전에 끊기면 기록이 running 으로 남아 재조정이 남은 복사를 찾는다.
  let copied;
  try {
    copied = carryIssueDir(root, finalPath, number, { replace: resumed.length > 0 });
  } catch (error) {
    if (error.code !== 'METADATA_COPY_FAILED') throw error;
    const failure = { errorCode: error.code, errorSummary: error.message };
    if (operation) journalSafely(() => transition(operation, 'recovery-required', failure), operation);
    for (const { record: old } of resumed) {
      if (['running', 'interrupted'].includes(old.status)) journalSafely(() => transition(old, 'recovery-required', failure), old);
    }
    console.error(`✗ ${error.message}`);
    console.error('  워크트리는 그대로 두었다. 위 경로의 원인을 고치거나 치운 뒤 --recover 를 붙여 다시 실행한다.');
    console.log('RECOVERY_HOLD=1');
    process.exit(7);
  }
  if (operation) journalSafely(() => finishWorktreeOperation(root, operation, result), operation);
  for (const { record: old, result: recovery } of resumed) {
    journalSafely(() => transition(old, 'completed', {
      errorCode: 'RECOVERED', recoveryAction: recovery.action, headAfter: result.headSha,
    }), old);
  }

  console.log(result.reused ? `\n✓ 이미 워크트리가 있다: ${finalPath}` : '\n✓ 워크트리 준비 완료');
  if (copied) console.log(`  ${WORKSPACE_DIR}/${number}/ 를 워크트리로 복사했다 (${copied}개 파일)`);
  console.log(`WORKTREE_PATH=${finalPath}`);
  console.log(`WORKTREE_DISPLAY=${worktreeDisplayPath(root, finalPath)}`);
  console.log(`BRANCH=${branch}`);
  return finalPath;
}

/**
 * 워크트리 생성 결과를 Journal 에 닫는다.
 * 실행(running)에 들어간 뒤 실패하면 실제 상태를 다시 본다. 아무것도 바뀌지 않았다고 확인될 때만 failed,
 * 일부가 남았으면 recovery-required, 확인하지 못하면 interrupted 다.
 */
function finishWorktreeOperation(root, operation, result) {
  if (result.status === 'ok') {
    let observedState = null;
    try {
      observedState = observeWorktreeCreate(root, { ...operation, worktreePath: result.path });
    } catch {
      // provider 가 이미 생성을 검증했다. 관측 실패로 완료 기록과 이후 준비 단계를 막지 않는다.
    }
    return transition(operation, 'completed', { headAfter: result.headSha, observedState });
  }
  const failure = { errorCode: result.errorCode, errorSummary: result.detail };
  if (operation.status !== 'running') return transition(operation, 'failed', failure);

  let observed;
  try {
    observed = observeWorktreeCreate(root, operation);
  } catch {
    return transition(operation, 'interrupted', failure);
  }
  const branchCreated = operation.creationMode !== 'local-branch' && observed.branchExists;
  // Provider 가 결과를 확정할 수 없다고 했으면(시간 초과 등) 지금 아무것도 안 보여도 복구 대상으로 남긴다.
  const untouched = !result.recoveryRequired && !branchCreated && !observed.worktreeRegistered && !observed.pathExists;
  return transition(operation, untouched ? 'failed' : 'recovery-required', { ...failure, observedState: observed });
}

/**
 * 원본 체크아웃의 `.issue/<번호>/` 를 워크트리로 옮겨 담고 옮긴 파일 수를 돌려준다.
 * 하위 폴더까지 파일 단위로 빠진 것만 채운다. 워크트리에 이미 있는 것은 건드리지 않는다.
 * replace(승인된 복구)면 원본과 같지 않은 자리(내용이 다른 파일, 다른 종류, 다른 링크)도 원본으로 바꾸고,
 * 이전 실행이 남긴 임시 파일을 지운다. dryRun 은 그만큼을 남은 일로 세고, differing 배열을 주면
 * { file: 워크트리 기준 경로, change: 'replace' | 'remove' | 'block' | 'unreadable' } 로 담는다. block 은 파일과 폴더가 엇갈려
 * 바꾸지 못하는 자리, unreadable 은 읽지 못한 폴더다.
 * 파일과 링크는 같은 폴더의 임시 이름(.<이름>.samsara-copy)에 만든 뒤 rename 한다. 끊겨도 대상 이름에 잘린 것이 남지 않는다.
 * 원본이나 워크트리 쪽 어디서든 읽기·쓰기에 실패하면 METADATA_COPY_FAILED 오류로 원인 경로와 함께 던진다.
 * dryRun 은 던지지 않고, 읽을 수 없는 폴더를 남은 일 하나로 센다. 실제 복사가 그 경로와 함께 보류한다.
 *
 * evidence/ 는 제외한다. 증거는 워크트리 브랜치에서 새로 만들어 커밋해야 하고,
 * 원본에 남아 있던 이전 회차 증거를 끌고 오면 before/after 가 뒤섞인다.
 */
function carryIssueDir(root, wtPath, number, { dryRun = false, replace = false, differing = null } = {}) {
  const src = issueDir(root, number);
  const dest = path.join(wtPath, WORKSPACE_DIR, String(number));
  if (!existsSync(src) || isWithin(src, wtPath) || isWithin(wtPath, src)) return 0;

  // 심볼릭 링크는 양쪽 모두 따라 들어가지 않는다. 원본의 링크는 링크 그대로 옮긴다.
  const present = (p) => {
    try {
      return lstatSync(p);
    } catch {
      return null;
    }
  };
  const reconciling = dryRun || replace;
  const note = (target, change) => differing?.push({ file: isWithin(target, wtPath) ? path.relative(wtPath, target) : target, change });
  const attempt = (fn, reasonPaths) => {
    try {
      return fn();
    } catch (error) {
      throw Object.assign(
        new Error(`이슈 메타데이터를 옮기지 못했다(${error.code ?? error.message}): ${reasonPaths.join(' → ')}`),
        { code: 'METADATA_COPY_FAILED' },
      );
    }
  };
  const TEMP = /^\..+\.samsara-copy$/;
  const place = (source, target, write) => attempt(() => {
    const temp = path.join(path.dirname(target), `.${path.basename(target)}.samsara-copy`);
    try {
      rmSync(temp, { force: true });
      write(temp);
      renameSync(temp, target);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }, [source, target]);
  // 원본과 같은 자리인가. 양쪽이 일반 파일일 때만 내용을 읽는다(FIFO 를 읽으면 멈춘다).
  const matches = (entry, source, target, existing) => {
    try {
      if (entry.isSymbolicLink()) return existing.isSymbolicLink() && readlinkSync(source) === readlinkSync(target);
      return entry.isFile() && existing.isFile() && lstatSync(source).size === existing.size
        && readFileSync(source).equals(readFileSync(target));
    } catch {
      return false;
    }
  };
  const list = (dir, names) => {
    try {
      return readdirSync(dir, names ? undefined : { withFileTypes: true });
    } catch (error) {
      if (!dryRun) attempt(() => { throw error; }, [dir]);
      note(dir, 'unreadable');
      return null;
    }
  };

  // 워크트리 쪽 .issue 나 .issue/<n> 자리에 폴더가 아닌 것이 있으면 평소에는 건드리지 않는다.
  // 복구·재조정에서는 메타데이터를 옮기지 못한 것이므로 완료로 보지 않고 그 경로와 함께 보류한다.
  const notDir = [path.join(wtPath, WORKSPACE_DIR), dest].find((p) => present(p) && !present(p).isDirectory());
  if (notDir) {
    if (!reconciling) return 0;
    note(notDir, 'block');
    if (dryRun) return 1;
    attempt(() => { throw new Error('폴더 자리에 다른 것이 있다'); }, [notDir]);
  }
  if (!dryRun) attempt(() => mkdirSync(dest, { recursive: true }), [dest]);
  const fill = (from, to, skip = []) => {
    const entries = list(from);
    const targetNames = reconciling && present(to)?.isDirectory() ? list(to, true) : [];
    if (!entries || !targetNames) return 1;
    const sourceNames = new Set(entries.map((entry) => entry.name));
    const leftovers = targetNames.filter((name) => TEMP.test(name) && !sourceNames.has(name)).map((name) => path.join(to, name));
    for (const leftover of leftovers) {
      note(leftover, 'remove');
      if (!dryRun) attempt(() => rmSync(leftover, { force: true }), [leftover]);
    }
    return entries
      .filter((entry) => !skip.includes(entry.name))
      .reduce((count, entry) => {
        const source = path.join(from, entry.name);
        const target = path.join(to, entry.name);
        const existing = present(target);
        if (entry.isDirectory()) {
          if (!existing || existing.isDirectory()) {
            if (!existing && !dryRun) attempt(() => mkdirSync(target), [target]);
            return count + fill(source, target);
          }
          if (!reconciling) return count;
          note(target, 'block');
          if (dryRun) return count + 1;
          return attempt(() => { throw new Error('폴더 자리에 다른 것이 있다'); }, [target]);
        }
        if (existing) {
          if (!reconciling || matches(entry, source, target, existing)) return count;
          note(target, existing.isDirectory() ? 'block' : 'replace');
        }
        if (dryRun) return count + 1;
        if (existing?.isDirectory()) attempt(() => { throw new Error('파일 자리에 폴더가 있다'); }, [target]);
        if (entry.isSymbolicLink()) {
          const link = attempt(() => readlinkSync(source), [source]);
          place(source, target, (temp) => symlinkSync(link, temp));
        } else if (entry.isFile()) {
          place(source, target, (temp) => copyFileSync(source, temp));
        } else {
          attempt(() => { throw new Error('일반 파일이 아니다'); }, [source]);
        }
        return count + 1;
      }, dryRun ? leftovers.length : 0);
  };
  return fill(src, dest, ['evidence', 'pure-tree']);
}

function isWithin(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/* ------------------------------------------------------------ environment */

const ENVIRONMENT_HOLD_EXIT = 9;

/**
 * 승인된 환경 준비를 실행하고 결과를 출력한다. 실패하면 ENVIRONMENT_HOLD=<코드> · exit 9 로 멈춘다.
 * 이 상태로는 before 증거(capture.mjs)와 무확인 커밋(guard)이 막힌다.
 */
async function runEnvironmentSetup(worktree, number) {
  const settings = environmentSettings(worktree);
  const source = mainCheckout(worktree) ?? worktree;
  const record = await setupEnvironment({ worktree, issue: number, source, settings });
  for (const entry of record.cache) {
    console.log(`CACHE=${entry.path} ${entry.outcome}${entry.reason ? ` (${entry.reason})` : ''}`
      + `${entry.outcome === 'copied' ? ` files=${entry.files} bytes=${entry.bytes}` : ''}`);
  }
  for (const hook of record.hooks) {
    console.log(`HOOK=${hookLabel(hook)} ${hook.outcome}${hook.reason ? ` (${hook.reason})` : ''}${hook.log ? ` log=${hook.log}` : ''}`);
  }
  if (record.resources.port) console.log(`ENVIRONMENT_PORT=${record.resources.port}`);
  if (record.status !== 'completed') {
    console.error(`✗ 환경 준비가 실패했다(${record.errorCode}). before 증거 수집과 구현을 시작하지 않는다.`);
    if (record.errorCode === 'HOOK_NOT_APPROVED') {
      console.error(`  hook 을 확인한 뒤 승인하려면: issue-start.mjs environment ${number} --approve-hook <종류[:이름]>`);
    }
    for (const entry of record.cache.filter((c) => c.outcome === 'denied')) {
      console.error(`  잘못 승인한 cache 라면 철회한다: issue-start.mjs environment ${number} --revoke-cache ${entry.path}`);
    }
    console.log(`ENVIRONMENT_HOLD=${record.errorCode}`);
    process.exit(ENVIRONMENT_HOLD_EXIT);
  }
  console.log('ENVIRONMENT=completed');
}

/** worktree 직후 자동 준비. git.worktrunk.autoSetup 이 꺼져 있으면(기본) 아무것도 하지 않는다. */
async function autoSetupEnvironment(worktree, number) {
  if (!worktree || !environmentSettings(worktree).autoSetup) return;
  await runEnvironmentSetup(worktree, number);
}

async function cmdEnvironment(number, root, opts) {
  const actions = [
    ['--approve-hook', opts.approveHook], ['--approve-cache', opts.approveCache], ['--revoke-hook', opts.revokeHook],
    ['--revoke-cache', opts.revokeCache], ['--teardown', opts.teardown], ['--check', opts.check],
  ].filter(([, value]) => value !== undefined).map(([flag]) => flag);
  if (actions.length > 1) usage(2, `environment 옵션이 충돌한다: ${actions.join(', ')} — 한 번에 하나만 쓴다.`);
  if (opts.timeout !== undefined && opts.approveHook === undefined) usage(2, 'environment 옵션이 충돌한다: --timeout 은 --approve-hook 과 함께만 쓴다.');
  const maxTimeout = MAX_HOOK_TIMEOUT_MS / 1000;
  if (opts.timeout && !opts.timeout.startsWith('-') && !(/^\d{1,6}$/.test(opts.timeout) && Number(opts.timeout) > 0 && Number(opts.timeout) <= maxTimeout)) {
    usage(2, `--timeout 은 1~${maxTimeout} 사이 정수(초)다: ${opts.timeout}`);
  }
  for (const [flag, value] of [
    ['--approve-hook', opts.approveHook], ['--approve-cache', opts.approveCache], ['--revoke-hook', opts.revokeHook],
    ['--revoke-cache', opts.revokeCache], ['--timeout', opts.timeout],
  ]) {
    if (value !== undefined && (value === '' || value.startsWith('-'))) usage(2, `${flag} 에 값이 필요하다`);
  }
  // hook 은 이슈 브랜치의 wt.toml 을 그 워크트리에서 실행·승인한다. 주 체크아웃에서는 다른 브랜치의 명령을 승인하게 된다.
  if ((opts.approveHook || actions.length === 0) && !isLinkedWorktree(root)) {
    fail('environment 의 준비 실행과 --approve-hook 은 이슈 워크트리 안에서만 한다. 주 체크아웃에서는 --approve-cache·--revoke-*·--check 만 쓴다.');
  }
  if (opts.approveHook) {
    const { hooks } = readProjectHooks(root);
    const hook = hooks.find((h) => hookLabel(h) === opts.approveHook);
    if (!hook) fail(`${path.join(root, '.config', 'wt.toml')} 에 실행할 수 있는 hook ${opts.approveHook} 이 없다 (있는 것: ${hooks.map(hookLabel).join(', ') || '없음'})`);
    const timeoutMs = opts.timeout === undefined ? undefined : Number(opts.timeout) * 1000;
    const record = approveHook(root, hook, { timeoutMs });
    console.log(`  승인: ${hookLabel(hook)} → ${redact(hook.command)}`);
    console.log(`APPROVED_HOOK=${hookLabel(hook)} sha256=${record.commandSha256} timeoutMs=${record.timeoutMs}`);
    return null;
  }
  if (opts.approveCache) {
    const record = approveCache(root, opts.approveCache);
    console.log(`APPROVED_CACHE=${record.path}`);
    return null;
  }
  if (opts.revokeHook || opts.revokeCache) {
    const [key, target, removed, listed] = opts.revokeHook
      ? ['REVOKED_HOOK', opts.revokeHook, revokeHook(root, opts.revokeHook), readApprovals(root).hooks.map(hookLabel)]
      : ['REVOKED_CACHE', opts.revokeCache, revokeCache(root, opts.revokeCache), readApprovals(root).cache.map((c) => c.path)];
    if (removed === 0) fail(`해당 승인 없음: ${target} (지금 승인된 것: ${listed.join(', ') || '없음'})`);
    console.log(`${key}=${target} removed=${removed}`);
    return null;
  }
  if (opts.teardown) {
    const record = teardownEnvironment({ worktree: root, issue: number });
    console.log(`ENVIRONMENT=${record?.status ?? 'none'}`);
    for (const removed of record?.removed ?? []) console.log(`REMOVED=${removed}`);
    return null;
  }
  if (opts.check) {
    const gate = beforeEvidenceGate({ worktree: root, issue: number });
    console.log(`BEFORE_GATE=${gate.ok ? 'ok' : gate.code}`);
    if (!gate.ok) {
      console.error(`✗ before 증거를 아직 수집할 수 없다: ${redact(gate.detail)}`);
      process.exit(ENVIRONMENT_HOLD_EXIT);
    }
    return null;
  }
  return runEnvironmentSetup(root, number);
}

const exitOnError = (promise) => promise?.catch((error) => fail(error.message));

/* ------------------------------------------------------------------ guard */

/**
 * 커밋 메시지에서 GitHub 자동 종료 문구(`Closes #N` 등)를 찾는다.
 *
 * 이슈는 issue-merge 가 통합 검증 뒤에 닫는다. 구현 커밋에 이 문구가 있으면
 * 기본 브랜치에 들어가는 순간 검증 전에 이슈가 닫힌다.
 */
const CLOSING_KEYWORD_RE = new RegExp(
  '\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+'
  + '(?:[\\w.-]+\\/[\\w.-]+)?#\\d+'
  + '|\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\b:?\\s+https?:\\/\\/\\S+\\/issues\\/\\d+',
  'gi',
);

export function findClosingKeywords(message) {
  return [...String(message ?? '').matchAll(CLOSING_KEYWORD_RE)].map((m) => m[0]);
}

/**
 * 사용자 확인 없이 커밋해도 되는 상태인지 검사한다.
 *
 * issue-start 는 구현 후 묻지 않고 커밋한다. 그 유일한 안전장치가 이 3중 가드다.
 * `--message` 로 커밋 메시지를 넘기면 자동 종료 문구 검사가 더해진다.
 * 하나라도 실패하면 커밋하지 않는다.
 */
function cmdGuard(root, opts) {
  const branch = currentBranch();
  const base = detectBase(root, 'origin', opts.base);
  const issue = opts.issue || inferIssue(branch);

  const checks = {
    isLinkedWorktree: isLinkedWorktree(),
    notOnBaseBranch: Boolean(branch) && branch !== base,
    branchHasIssueNumber: inferIssue(branch) !== null,
  };
  const closingKeywords = opts.message === undefined ? [] : findClosingKeywords(opts.message);
  if (opts.message !== undefined) checks.noClosingKeyword = closingKeywords.length === 0;
  const attribution = opts.message === undefined ? [] : findAttribution(opts.message);
  if (opts.message !== undefined) checks.noAttribution = attribution.length === 0;
  // 환경 준비를 쓰는 워크트리에서만 확인한다. 기능을 끈 저장소의 guard 출력은 그대로다.
  // 기록·설정을 읽지 못하면 capture.mjs 와 같이 SETUP_UNKNOWN 으로 막고 사유를 남긴다.
  let gate = null;
  if (issue) {
    try {
      if (readEnvironment(root, issue) || environmentSettings(root).autoSetup) gate = beforeEvidenceGate({ worktree: root, issue });
    } catch (error) {
      gate = { ok: false, code: 'SETUP_UNKNOWN', detail: error.message };
    }
  }
  if (gate) checks.environmentReady = gate.ok;
  const ok = Object.values(checks).every(Boolean);

  const reasons = [];
  if (gate && !gate.ok) {
    reasons.push(gate.code === 'SETUP_UNKNOWN'
      ? `환경 준비 상태를 확인할 수 없다(SETUP_UNKNOWN: ${redact(gate.detail)}) — environment.json 을 확인한다.`
      : `환경 준비가 끝나지 않았다(${gate.code}) — 구현 커밋 전에 환경 준비를 마친다.`);
  }
  if (closingKeywords.length) {
    reasons.push(`커밋 메시지에 자동 종료 문구가 있다(${closingKeywords.join(', ')}) — 지우고 다시 검사한다. 이슈는 issue-merge 가 닫는다.`);
  }
  if (attribution.length) {
    reasons.push(`커밋 메시지에 Claude Code attribution 줄이 있다(${attribution.map((item) => item.text).join(', ')}) — 지우고 다시 검사한다.`);
  }
  if (!checks.isLinkedWorktree || !checks.notOnBaseBranch || !checks.branchHasIssueNumber) {
    reasons.push('무확인 커밋 조건 미충족 — 사용자에게 확인을 받고 진행한다.');
  }
  const reason = reasons.length ? reasons.join(' / ') : null;

  console.log(JSON.stringify({
    ok, branch, baseBranch: base, issue, checks,
    ...(closingKeywords.length ? { closingKeywords } : {}),
    reason,
  }, null, 2));
  if (!ok) process.exit(3);
}

/* --------------------------------------------------------------- evidence */

function cmdEvidenceInit(number, root) {
  const key = String(number);
  const before = path.join(evidenceDir(root, key), 'before');
  const after = path.join(evidenceDir(root, key), 'after');
  mkdirSync(before, { recursive: true });
  mkdirSync(after, { recursive: true });
  const touched = ensureIgnoreBlock(root);
  console.log(JSON.stringify({ issue: key, before, after, gitignoreUpdated: touched }, null, 2));
}

function checkReport(number, root) {
  const reportFile = path.join(evidenceDir(root, String(number)), 'comment.md');
  if (!existsSync(reportFile)) fail(`리포트가 없다: ${path.relative(root, reportFile)}`);
  const repo = gitHost.repoInfo(root);
  return {
    reportFile: path.relative(root, reportFile),
    ...validateEvidenceReport(readFileSync(reportFile, 'utf8'), { isPrivate: Boolean(repo?.isPrivate) }),
  };
}

function cmdReportCheck(number, root) {
  const result = checkReport(number, root);
  console.log(JSON.stringify(result, null, 2));
  // 5 는 "리포트를 고쳐라", 6 은 "사람이 이미지를 올려야 한다". 스킬이 둘을 다르게 처리한다.
  if (!result.ok) process.exit(result.needsManualUpload ? 6 : 5);
}

function cmdEvidenceCommit(number, root) {
  const key = String(number);
  const reportFile = path.join(evidenceDir(root, key), 'comment.md');
  const report = checkReport(number, root);
  if (!report.ok) {
    const head = report.needsManualUpload
      ? 'private 저장소라 이미지를 사람이 올려야 한다. 아래를 처리한 뒤 다시 실행한다'
      : '리포트 이미지 검증 실패';
    fail(`${head}:\n- ${report.errors.join('\n- ')}`);
  }
  const docs = publishDocumentation({ root, key, reportFile });
  if (!docs.ok) console.error(`! Confluence 게시 건너뜀: ${docs.warning}`);
  else if (!docs.skipped) console.log(`✓ Confluence 리포트 게시: ${docs.url}`);
  const files = listEvidence(root, key);
  if (files.length === 0) fail(`증거 파일이 없다: ${evidenceRel(root, key)}`);
  ensureIgnoreBlock(root);
  const add = stageEvidence(root, key, files);
  if (add.code !== 0) fail(`git add 실패: ${add.err}`);
  if (git(['diff', '--cached', '--quiet'], { cwd: root }).code === 0) {
    console.log(JSON.stringify({ committed: false, reason: 'no staged change', files }, null, 2));
    return;
  }
  const c = git(['commit', '-m', `docs(issue-${key}): 작업 전후 증거 자료 추가`], { cwd: root });
  if (c.code !== 0) fail(`git commit 실패: ${c.err || c.out}`);
  console.log(JSON.stringify({ committed: true, branch: currentBranch(), files }, null, 2));
}

function cmdEvidenceMirror(number, root, opts) {
  const key = String(number);
  const result = mirrorEvidence({ root, key, issue: key, push: Boolean(opts.push), base: opts.base, secretCheck: scanMirror });
  console.log(JSON.stringify(result, null, 2));
  if (result.held) process.exit(3);
}

function cmdEvidenceUrls(number, root, opts) {
  const key = String(number);
  console.log(JSON.stringify(
    evidenceUrls({ root, key, issue: key, branch: currentBranch(), mirrorRef: opts.mirrorRef, base: opts.base }),
    null, 2,
  ));
}

function cmdSyncBase(root, opts) {
  console.log(JSON.stringify(syncBaseCheckout({ root, base: opts.base }), null, 2));
}

/* ------------------------------------------------------------------- base */

/** 기준 브랜치를 확인하고, 요청하면 저장소 기록(--set)·사용자 기본값(--default)을 고정한다. */
function cmdBase(root, opts) {
  const remote = detectRemote(root);
  const branchArg = (flag, value) => {
    const name = String(value ?? '').replace(new RegExp(`^${remote}/`), '');
    if (!name || git(['check-ref-format', '--branch', name], { cwd: root }).code !== 0 || name.startsWith('-')) {
      usage(2, `${flag} 에 올바른 브랜치 이름이 필요하다: ${value ?? '(없음)'}`);
    }
    return name;
  };
  const defaultBranch = 'setDefault' in opts ? branchArg('--default', opts.setDefault) : null;
  const setBranch = 'set' in opts ? branchArg('--set', opts.set) : null;
  if (defaultBranch !== null) {
    const branch = defaultBranch;
    updateSettingsOnce(SETTINGS_PATH, { git: { defaultBaseBranch: branch } }, () => setDefaultBaseBranch(branch));
  }
  if (setBranch !== null) {
    const branch = setBranch;
    if (!remoteBranchExists(root, remote, branch)) {
      withLocks([{ scope: 'git-admin' }], () => git(['fetch', remote, branch], { cwd: root }), { cwd: root, operation: 'issue-start base' });
    }
    if (!remoteBranchExists(root, remote, branch)) fail(`원격에 ${remote}/${branch} 가 없다.`);
    updateSettingsOnce(projectSettingsPath(root), { git: { baseBranch: branch } }, () => {
      const saved = writeProjectSettings(root, { git: { baseBranch: branch, detectedAt: new Date().toISOString() } });
      if (!saved) fail(`${projectSettingsPath(root)} 에 기록하지 못했다.`);
    });
  }

  let source = 'project';
  let base = readProjectSettings(root).git?.baseBranch;
  if (typeof base !== 'string' || !base) {
    base = detectBase(root, remote);
    // detectBase 는 .issue 가 무시 대상이 아니면 기록을 건너뛰므로, 기록 여부가 아니라 원격 ref 로 출처를 가린다.
    const fromRemote = git(['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`], { cwd: root }).code === 0
      || ['main', 'master'].some((b) => remoteBranchExists(root, remote, b));
    if (fromRemote) source = 'detected';
    else source = getDefaultBaseBranch() ? 'home-default' : 'fallback';
  }
  console.log(`BASE=${base}`);
  console.log(`SOURCE=${source}`);
  const detectedAt = readProjectSettings(root).git?.detectedAt;
  if (detectedAt) console.log(`DETECTED_AT=${detectedAt}`);
  if (source === 'fallback') console.log('DEFAULT_BASE_UNSET=1');
}

/**
 * 설정 갱신의 재조정. 이미 같은 값이면 다시 쓰지 않고, 읽을 수 없는 설정 파일은 기본값으로 덮지 않고 멈춘다.
 */
function updateSettingsOnce(file, expected, apply) {
  const result = reconcileSettingsUpdate(file, expected);
  if (result.classification === 'already-completed') return;
  if (result.hold) {
    console.log(`RECOVERY=settings ${result.classification} retryable=${result.retryable} action=${result.action}`);
    for (const reason of result.reasons) console.error(`  · ${reason}`);
    console.error(`✗ 설정 파일을 덮어쓰지 않았다. ${result.suggestedAction ?? '파일을 고치거나 지운 뒤 다시 실행한다'}.`);
    console.log('RECOVERY_HOLD=1');
    process.exit(7);
  }
  apply();
}

/* ---------------------------------------------------------------- migrate */

/** `.issue-start/<n>` → `.issue/<n>`, `.issue-evidence/<k>` → `.issue/<k>/evidence` */
function cmdMigrate(root, opts) {
  const moves = [];
  const tracked = (rel) => git(['ls-files', '--error-unmatch', '--', rel], { cwd: root }).code === 0;

  const move = (fromAbs, toAbs) => {
    const relFrom = path.relative(root, fromAbs).split(path.sep).join('/');
    const relTo = path.relative(root, toAbs).split(path.sep).join('/');
    moves.push({ from: relFrom, to: relTo, exists: existsSync(toAbs) });
    if (opts.dryRun) return;
    mkdirSync(path.dirname(toAbs), { recursive: true });
    if (existsSync(toAbs)) {
      // 대상이 이미 있으면 하위 항목 단위로 병합한다.
      for (const entry of readdirSync(fromAbs)) {
        const src = path.join(fromAbs, entry);
        const dst = path.join(toAbs, entry);
        if (!existsSync(dst)) renameSync(src, dst);
      }
      rmSync(fromAbs, { recursive: true, force: true });
      return;
    }
    if (tracked(relFrom) && git(['mv', relFrom, relTo], { cwd: root }).code === 0) return;
    renameSync(fromAbs, toAbs);
  };

  const legacyWorkspace = path.join(root, LEGACY_WORKSPACE_DIR);
  if (existsSync(legacyWorkspace)) {
    for (const key of readdirSync(legacyWorkspace)) {
      move(path.join(legacyWorkspace, key), path.join(root, WORKSPACE_DIR, key));
    }
    if (!opts.dryRun) rmSync(legacyWorkspace, { recursive: true, force: true });
  }

  const legacyEvidence = path.join(root, LEGACY_EVIDENCE_DIR);
  if (existsSync(legacyEvidence)) {
    for (const key of readdirSync(legacyEvidence)) {
      move(path.join(legacyEvidence, key), path.join(root, WORKSPACE_DIR, key, 'evidence'));
    }
    if (!opts.dryRun) rmSync(legacyEvidence, { recursive: true, force: true });
  }

  const gitignoreUpdated = opts.dryRun ? null : ensureIgnoreBlock(root);
  console.log(JSON.stringify({ dryRun: Boolean(opts.dryRun), moves, gitignoreUpdated }, null, 2));
}

/* ------------------------------------------------------------------- main */

const NEEDS_NUMBER = new Set([
  'fetch', 'gate', 'flow', 'worktree', 'evidence-init', 'evidence-commit', 'evidence-mirror', 'evidence-urls', 'report-check', 'environment',
]);
const MODES = new Set([...NEEDS_NUMBER, 'guard', 'commit-check', 'branch-push', 'migrate', 'sync-base', 'status', 'base']);
// 명령마다 받는 옵션. 한 옵션 루프를 공유하므로 다른 명령의 옵션이나 오타가 조용히 무시되지 않게 여기서 거른다.
const MODE_OPTIONS = {
  fetch: ['issue', 'repo', 'allow-pending-predecessors', 'no-status', 'dry-run'],
  gate: ['issue', 'repo', 'allow-pending-predecessors'],
  flow: ['issue', 'until', 'clear', 'dry-run'],
  worktree: ['issue', 'slug', 'prefix', 'branch', 'base', 'layout', 'path', 'allow-missing-paths', 'allow-pending-predecessors',
    'recover', 'dismiss', 'no-status', 'repo', 'dry-run'],
  environment: ['issue', 'check', 'teardown', 'approve-hook', 'timeout', 'approve-cache', 'revoke-hook', 'revoke-cache'],
  guard: ['issue', 'message', 'base'],
  'commit-check': ['issue', 'scanner'],
  'evidence-init': ['issue'],
  'evidence-commit': ['issue'],
  'evidence-mirror': ['issue', 'push', 'base'],
  'evidence-urls': ['issue', 'mirrorRef', 'base'],
  'report-check': ['issue'],
  'branch-push': ['base'],
  migrate: ['dry-run'],
  'sync-base': ['base'],
  base: ['set', 'default'],
  status: ['repo'],
};

/** 값 옵션 뒤의 값을 돌려준다. 값이 없거나 빈 문자열이거나 다음 옵션(`--…`)이면 그 옵션을 값으로 삼키지 않고 사용법으로 멈춘다. */
function optionValue(argv, index, option) {
  const value = argv[index];
  if (value === undefined || value === '' || value.startsWith('--')) usage(2, `${option} 에 값이 필요하다`);
  return value;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'phase') {
    process.exitCode = runIssueStartPhase(argv.slice(1), process.argv[1]);
    return;
  }
  if (argv[0] === 'agent-launch') {
    process.exitCode = runAgentLaunchCli(argv.slice(1), findRepoRoot());
    return;
  }
  if (argv.includes('-h') || argv.includes('--help')) usage(0);
  if (!argv.length) usage(2, '명령이 필요하다');

  const mode = argv[0];
  if (mode === 'progress' || OBSERVE_COMMANDS.includes(mode)) {
    const root = findRepoRoot();
    const runCli = mode === 'progress' ? runProgressCli : runObserveCli;
    runCli(mode, argv.slice(1), {
      root,
      pendingMetadata: (record, target) => carryIssueDir(root, target, record.issueId, { dryRun: true }),
    });
    return;
  }
  if (!MODES.has(mode)) usage(2, `알 수 없는 명령: ${mode}`);

  if (mode === 'status') {
    const unknown = unknownOptionReason(mode, argv.filter((arg) => arg.startsWith('--')).map((arg) => arg.slice(2)), MODE_OPTIONS.status);
    if (unknown) usage(2, unknown);
    const status = argv[2];
    const repoIndex = argv.indexOf('--repo');
    const repo = repoIndex === -1 ? undefined : optionValue(argv, repoIndex + 1, '--repo');
    const result = setTrackerStatus(createTracker(repoRoot(), { repo }), argv[1], status);
    if (!result.status) usage(2, `상태 전환 실패: ${result.err}`);
    if (!result.ok) reportStatusFailure(result);
    return;
  }

  const opts = { dryRun: false };
  let number = null;
  let rawNumber;
  const given = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) given.push(arg.slice(2));
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-status') opts.noStatus = true;
    else if (arg === '--push') opts.push = true;
    else if (arg === '--slug') opts.slug = optionValue(argv, ++i, arg);
    else if (arg === '--prefix') opts.prefix = optionValue(argv, ++i, arg);
    else if (arg === '--branch') opts.branch = optionValue(argv, ++i, arg);
    else if (arg === '--base') opts.base = optionValue(argv, ++i, arg);
    else if (arg === '--path') opts.path = optionValue(argv, ++i, arg);
    else if (arg === '--layout') opts.layout = optionValue(argv, ++i, arg);
    else if (arg === '--until') opts.until = optionValue(argv, ++i, arg);
    else if (arg === '--clear') opts.clear = true;
    else if (arg === '--set') opts.set = optionValue(argv, ++i, arg);
    else if (arg === '--default') opts.setDefault = optionValue(argv, ++i, arg);
    else if (arg === '--allow-missing-paths') opts.allowMissingPaths = true;
    else if (arg === '--allow-pending-predecessors') opts.allowPendingPredecessors = true;
    else if (arg === '--recover') opts.recover = true;
    else if (arg === '--dismiss') {
      const id = optionValue(argv, ++i, arg);
      if (id.startsWith('-')) usage(2, `--dismiss 는 operationId 를 받는다: ${id}`);
      opts.dismiss = [...(opts.dismiss ?? []), id];
    }
    else if (arg === '--repo') opts.repo = optionValue(argv, ++i, arg);
    else if (arg === '--issue') {
      rawNumber = optionValue(argv, ++i, arg);
      number = parseIssueNumber(rawNumber);
    }
    else if (arg === '--mirrorRef') opts.mirrorRef = optionValue(argv, ++i, arg);
    else if (arg === '--message') opts.message = optionValue(argv, ++i, arg);
    else if (arg === '--scanner') opts.scanner = optionValue(argv, ++i, arg);
    else if (arg === '--check') opts.check = true;
    else if (arg === '--teardown') opts.teardown = true;
    else if (arg === '--approve-hook') opts.approveHook = optionValue(argv, ++i, arg);
    else if (arg === '--approve-cache') opts.approveCache = optionValue(argv, ++i, arg);
    else if (arg === '--revoke-hook') opts.revokeHook = optionValue(argv, ++i, arg);
    else if (arg === '--revoke-cache') opts.revokeCache = optionValue(argv, ++i, arg);
    else if (arg === '--timeout') opts.timeout = optionValue(argv, ++i, arg);
    else if (arg.startsWith('--')) continue;
    else if (arg.startsWith('-')) usage(2, `알 수 없는 옵션: ${arg}`);
    else {
      rawNumber = arg;
      number = parseIssueNumber(arg);
    }
  }
  const unknownOption = unknownOptionReason(mode, given, MODE_OPTIONS[mode]);
  if (unknownOption) usage(2, unknownOption);

  if (opts.scanner !== undefined && !SCANNERS.includes(opts.scanner)) usage(2, `알 수 없는 scanner: ${opts.scanner} (가능: ${SCANNERS.join(', ')})`);
  if (opts.layout && !WORKTREE_LAYOUTS.includes(opts.layout)) {
    usage(2, `알 수 없는 배치: ${opts.layout} (가능: ${WORKTREE_LAYOUTS.join(', ')})`);
  }
  if (NEEDS_NUMBER.has(mode) && !number) {
    usage(2, rawNumber === undefined ? '이슈 번호가 필요하다 (예: 59, #59, 이슈 URL)' : `이슈 번호가 아니다: ${rawNumber} (예: 59, #59, 이슈 URL)`);
  }

  const root = repoRoot();
  switch (mode) {
    case 'fetch': {
      setTerminalTitle(`#${number}`);
      const tracker = createTracker(root, { repo: opts.repo, persist: !opts.dryRun });
      const auth = tracker.auth();
      if (!auth.ok) {
        console.error(`✗ ${tracker.provider} 인증 실패: ${auth.detail}`);
        if (auth.hint) console.error(`  ${auth.hint}`);
        process.exit(4);
      }
      cmdFetch(number, root, tracker, auth, opts);
      if (!opts.noStatus && !opts.dryRun) setTrackerStatus(tracker, number, 'plan', { quiet: true });
      break;
    }
    case 'gate': cmdGate(number, root, opts); break;
    case 'flow': cmdFlow(number, root, opts); break;
    case 'worktree': {
      const target = reentryTarget(number, root, opts);
      const worktree = cmdWorktree(number, target.root, target.opts);
      if (!opts.dryRun) openHerdrWorktree(target.root, worktree);
      if (!opts.noStatus && !opts.dryRun) {
        setTrackerStatus(createTracker(root, { repo: opts.repo }), number, 'in-process', { quiet: true });
      }
      if (!opts.dryRun) exitOnError(autoSetupEnvironment(worktree, number));
      break;
    }
    case 'environment': exitOnError(cmdEnvironment(number, root, opts)); break;
    case 'guard': cmdGuard(root, { ...opts, issue: number }); break;
    case 'commit-check':
      runCommitCheckCli({
        root, issue: number || inferIssue(currentBranch()), source: 'staged', scanner: opts.scanner,
      });
      break;
    case 'evidence-init': cmdEvidenceInit(number, root); break;
    case 'evidence-commit': cmdEvidenceCommit(number, root); break;
    case 'evidence-mirror': cmdEvidenceMirror(number, root, opts); break;
    case 'evidence-urls': cmdEvidenceUrls(number, root, opts); break;
    case 'report-check': cmdReportCheck(number, root); break;
    case 'branch-push': runBranchPushCli(root, { base: detectBase(root, 'origin', opts.base, { persist: false }) }); break;
    case 'migrate': cmdMigrate(root, opts); break;
    case 'sync-base': cmdSyncBase(root, opts); break;
    case 'base': cmdBase(root, opts); break;
    default: usage();
  }
}

/**
 * 이 파일이 직접 실행된 진입점인지 판별한다.
 *
 * 경로 문자열끼리 비교한다. `file://` 를 손으로 이어붙이면 공백·특수문자가 든 경로에서
 * 퍼센트 인코딩이 빠져 어긋나므로 fileURLToPath 를 쓴다.
 *
 * 심볼릭 링크로 설치된 스킬(`~/.claude/skills/<name>` → 저장소)에서는 두 값의 기준이 다르다.
 * Node ESM 로더는 모듈 URL 을 realpath 로 정규화하는 반면 `process.argv[1]` 은 링크 경로
 * 그대로다. 그래서 **양쪽 모두** realpath 로 풀어 비교한다. 한쪽만 풀면
 * `--preserve-symlinks-main` 으로 실행할 때 반대 방향으로 다시 어긋난다.
 */
function isMainModule(metaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(metaUrl);
  const resolved = path.resolve(entry);
  if (here === resolved) return true;   // 일반 실행 — 파일시스템 접근 없이 끝난다
  try {
    return realpathSync(here) === realpathSync(resolved);
  } catch {
    // 같은 경로였다면 위에서 이미 true 다. 여기서 실패했다면 진입점이 아니다.
    return false;
  }
}

if (isMainModule(import.meta.url)) reportSettingsError(main);
