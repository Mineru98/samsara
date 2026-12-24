#!/usr/bin/env node
/**
 * issue-end.mjs — 이슈 마무리 자동화(저장소 비종속).
 *
 * 서브커맨드
 *   context                     현재 상황 판단(워크트리 / 브랜치 / 이슈 / PR / 증거 완결성)을 JSON 으로 출력
 *   init      [--issue <n>]     증거 디렉터리(before/after) 생성 + .gitignore 블록 보장
 *   commit    [--issue <n>]     현재 브랜치에 증거 파일을 강제 add 하고 커밋
 *   mirror    [--issue <n>]     기본 브랜치 사본에 증거만 커밋. push 실패 시 evidence 브랜치 폴백
 *   urls      [--issue <n>]     이슈 코멘트에 붙일 raw 이미지 URL 출력
 *   pure-tree [--issue <n>]     변경 직전 상태의 detached 워크트리를 만든다 (before 재캡처용)
 *   commit-check [--issue <n>]  PR 에 실릴 변경(origin/<base>...HEAD)의 이슈 범위 대조와 secret 검사 (보고 전용)
 *   branch-push                 작업 브랜치 push. 원격 history 를 다시 써야 하면 push 하지 않고 held(exit 3)
 *
 * 공통 옵션
 *   --issue <n>   이슈 번호. 생략 시 브랜치 이름에서 추론, 그래도 없으면 브랜치 slug 사용
 *
 * mirror 옵션
 *   --push        push 까지 수행(기본은 로컬 커밋만)
 *   --base <br>   기준 브랜치 고정 (기본: origin/HEAD 자동 판별)
 *
 * urls 옵션
 *   --mirrorRef <ref>  mirror 출력의 mirrorRef 를 그대로 넘긴다(폴백 시 base 가 아니다)
 *
 * pure-tree 옵션
 *   --ref <ref>   기준 ref 고정 (기본: git merge-base origin/<base> HEAD)
 *   --remove      만들어 둔 pure 워크트리를 정리한다
 *
 * 증거는 .issue/<key>/evidence/ 에 쌓이고, 이 경로만 .gitignore 예외로 커밋된다.
 *
 * 이슈 백엔드는 ~/.issue/settings.json 의 provider 설정이 정한다 (github 기본 | jira).
 * PR 은 코드 호스트(GitHub) 의 것이라 트래커와 무관하게 gitHost 를 쓴다.
 *
 * 요구사항: git, Node 18+, (github 면 gh 로그인 / jira 면 baseUrl·projectKey·토큰)
 */
import {
  mkdirSync, existsSync, readFileSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  git, run, fail, parseArgs, parseIssueNumber, unknownOptionReason, repoRoot, currentBranch, isLinkedWorktree, detectBase,
  evidenceKey, evidenceDir, evidenceRel, evidenceSummary, listEvidence, stageEvidence, ensureIgnoreBlock, issueWorkFiles,
  mirrorEvidence, listWorktrees, issueDir, WORKSPACE_DIR, syncBaseCheckout, readProjectSettings, removeTemporaryWorktree,
} from './issue-common.mjs';
import { createTracker, gitHost, evidenceUrls, reportStatusFailure, setTrackerStatus } from './issue-tracker.mjs';
import { publishDocumentation } from './issue-docs.mjs';
import { stripAttribution, validateEvidenceReport } from './issue-media.mjs';
import {
  PHASE_API_VERSION,
  PHASE_CONTRACT_ID,
  canonicalJsonBytes,
  exactKeys,
  isRecord,
  phaseApprovalId,
  readPhaseRequest,
  validatePhaseEnvelope,
} from './issue-phase-contract.mjs';
import { gateAction } from './issue-ontology.mjs';
import { runCommitCheckCli, scanMirror, SCANNERS } from './commit-check.mjs';
import { runBranchPushCli } from './issue-history.mjs';
import { withLocks } from './issue-lock.mjs';
import { readFlowRecord, reportSettingsError } from './issue-settings.mjs';
import { redact } from './issue-redact.mjs';

const USAGE = `사용법: node issue-end.mjs <context|init|commit|mirror|urls|report-check|pr-body-check|ontology-guard|commit-check|branch-push|pure-tree|sync-base|status> [options]
       node issue-end.mjs pr-recover --repo <HOST/OWNER/REPO> --base <branch> --head <branch>
       node issue-end.mjs phase --request <절대 경로 JSON>   자동 오케스트레이터용 단계 API

  --issue <n>        이슈 번호 (생략 시 브랜치에서 추론)
  --base <branch>    기준 브랜치 고정
  --push             mirror 에서 push 까지 수행
  --mirrorRef <ref>  urls 에서 쓸 미러 ref
  --ref <ref>        pure-tree 기준 ref
  --remove           pure-tree 정리
  --scanner <s>      commit-check 의 secret scanner (auto|builtin|gitleaks)`;

/** Git 공용 디렉터리(워크트리 등록, fetch 가 훑는 ref)를 바꾸는 구간. 네트워크 push 는 넣지 않는다(#320). */
function gitAdmin(root, operation, fn) {
  return withLocks([{ scope: 'git-admin' }], fn, { cwd: root, operation });
}

/** 로컬 증거가 원격 기본/폴백 브랜치에 같은 blob으로 게시됐는지 확인한다. */
function evidencePublication(root, key, base, evidence) {
  const fallback = `evidence/issue-${key}`;
  gitAdmin(root, 'issue-end context', () => {
    git(['fetch', 'origin', base, '--prune'], { cwd: root });
    git([
      'fetch', 'origin',
      `refs/heads/${fallback}:refs/remotes/origin/${fallback}`,
    ], { cwd: root });
  });

  const checked = [`origin/${base}`, `origin/${fallback}`]
    .filter((ref) => git(['rev-parse', '--verify', ref], { cwd: root }).code === 0)
    .map((ref) => {
      const missing = [];
      const changed = [];
      let matched = 0;
      for (const file of evidence.files) {
        const local = git(['hash-object', '--', file], { cwd: root });
        const remote = git(['rev-parse', '--verify', `${ref}:${file}`], { cwd: root });
        if (remote.code !== 0) missing.push(file);
        else if (local.code !== 0 || local.out !== remote.out) changed.push(file);
        else matched += 1;
      }
      return {
        ref: ref.replace(/^origin\//, ''),
        matched,
        missing,
        changed,
        published: evidence.files.length > 0
          && missing.length === 0
          && changed.length === 0,
      };
    });
  const published = checked.find((candidate) => candidate.published);
  return {
    published: Boolean(published),
    ref: published?.ref ?? null,
    checked,
  };
}

function pureTreePath(root, key) {
  return path.join(root, WORKSPACE_DIR, String(key), 'pure-tree');
}

// ---------------------------------------------------------------- commands

function readGhJson(argv) {
  const r = run('gh', argv);
  if (r.code !== 0) return null;
  try { return JSON.parse(r.out); } catch { return null; }
}

function originPrTarget(root) {
  const cwd = { cwd: root };
  const origin = (...flags) => {
    const r = git(['remote', 'get-url', ...flags, '--all', 'origin'], cwd);
    if (r.code !== 0) return null;
    const url = r.out.replace(/^git@([\w.-]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://');
    const m = /^https:\/\/([a-z0-9][a-z0-9.-]*)\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
    return m && m[3] !== '.' && m[3] !== '..' ? `${m[1]}/${m[2]}/${m[3]}` : null;
  };
  const target = origin();
  if (!target || target.toLowerCase() !== origin('--push')?.toLowerCase()) return null;
  const { GH_HOST, GH_REPO } = process.env;
  const host = target.split('/')[0];
  if (GH_HOST && GH_HOST.toLowerCase() !== host.toLowerCase()) return null;
  if (GH_REPO) {
    const selected = GH_REPO.split('/').length === 2 ? `${GH_HOST || 'github.com'}/${GH_REPO}` : GH_REPO;
    return selected.toLowerCase() === target.toLowerCase() ? target : null;
  }
  if (!GH_HOST && host.toLowerCase() !== 'github.com') {
    const hosts = readGhJson(['auth', 'status', '--active', '--json', 'hosts', '--jq', '.hosts | keys']);
    if (!Array.isArray(hosts) || !hosts.some((h) => typeof h === 'string' && h.toLowerCase() === host.toLowerCase())) return null;
  }
  const base = git(['config', '--get-regexp', '^remote\\..*\\.gh-resolved$'], cwd);
  if (base.code === 0) return base.out === 'remote.origin.gh-resolved base' ? target : null;
  const remotes = git(['remote'], cwd);
  return base.code === 1 && remotes.code === 0 && remotes.out === 'origin' ? target : null;
}

// gh pr create --head <branch> 와 같은 저장소 안의 PR 만 재사용한다. 빈 목록과 확인 실패를 구분한다.
function lookupOpenPr(repo, base, head) {
  const target = /^([\w.-]+)\/([\w.-]+)\/([\w.-]+)$/.exec(repo ?? '');
  if (!target || !base || !head) return { openPr: null, openPrError: 'PR 대상 호스트·저장소·브랜치 미확인' };
  const [, host, owner, name] = target;
  const slug = `${owner}/${name}`;
  const pages = readGhJson(['api', '--hostname', host, '-X', 'GET', `repos/${slug}/pulls`,
    '-f', 'state=open', '-f', `head=${owner}:${head}`, '--paginate', '--slurp']);
  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) return { openPr: null, openPrError: 'PR 목록 조회 실패' };
  const rows = pages.flat();
  if (!rows.length) return { openPr: null, openPrError: null };
  const [pr] = rows;
  const sameRepo = (value) => typeof value === 'string' && value.toLowerCase() === slug.toLowerCase();
  if (rows.length !== 1 || pr?.state !== 'open' || pr.base?.ref !== base || pr.head?.ref !== head
      || !sameRepo(pr.base.repo?.full_name) || !sameRepo(pr.head.repo?.full_name)
      || !Number.isSafeInteger(pr.number) || pr.number < 1
      || typeof pr.html_url !== 'string' || pr.html_url.toLowerCase() !== `https://${repo}/pull/${pr.number}`.toLowerCase()) {
    return { openPr: null, openPrError: '단 하나의 열린 PR 이 대상 저장소·base·head와 일치하지 않음' };
  }
  return { openPr: { number: pr.number, state: 'OPEN', url: pr.html_url, isDraft: pr.draft, headRefOid: pr.head.sha }, openPrError: null };
}

function cmdContext(args) {
  if (args._.length) {
    console.error(`✗ context 는 이슈 번호를 --issue <번호> 로 받는다. 받은 값: ${redact(args._.join(' '))}\n\n${USAGE}`);
    process.exit(2);
  }
  const root = repoRoot();
  const branch = currentBranch();
  const base = detectBase(root, 'origin', args.base);
  const { key, issue } = evidenceKey(args, branch);
  const repo = readGhJson(['repo', 'view', '--json', 'url,nameWithOwner,isPrivate']);
  const prRepo = repo === null ? originPrTarget(root)
    : repo.url?.match(/^https:\/\/([\w.-]+\/[\w.-]+\/[\w.-]+)\/?$/)?.[1] ?? null;
  const tracker = createTracker(root);
  const trackerAuth = tracker.auth();
  const evidence = evidenceSummary(root, key);
  const publication = evidencePublication(root, key, base, evidence);
  const status = git(['status', '--porcelain', '-uall']).out.split('\n').filter(Boolean);

  const ctx = {
    repoRoot: root,
    repo: repo?.nameWithOwner ?? prRepo?.split('/').slice(1).join('/') ?? null,
    isPrivate: repo?.isPrivate ?? null,
    isLinkedWorktree: isLinkedWorktree(),
    branch,
    baseBranch: base,
    onBaseBranch: branch === base,
    issue,
    // issue-start 가 기록한 진행 범위(--until). null 이면 단계마다 묻는다.
    flow: issue ? readFlowRecord(root, issue) : null,
    issueSource: args.issue ? 'argument' : issue ? 'branch-name' : null,
    evidenceKey: key,
    evidenceDir: evidenceRel(root, key),
    evidence,
    // 증거가 부족하면 issue-end 는 PR 로 넘어가지 않고 재캡처부터 해야 한다.
    evidenceComplete: evidence.complete,
    // issue-start가 게시한 증거와 로컬 증거가 같아야 승인 뒤 PR로 바로 넘어갈 수 있다.
    evidencePublished: publication.published,
    evidencePublishedRef: publication.ref,
    evidencePublication: publication,
    // PR 본문 원고(pr-body.md)는 작업 파일이라 미커밋 변경으로 세지 않는다.
    dirty: status.length - issueWorkFiles(status).length,
    ahead: null,
    upstream: git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).out || null,
    provider: tracker.provider,
    trackerAuth: trackerAuth.ok,
    trackerAuthDetail: trackerAuth.ok ? null : trackerAuth.detail,
    // 하위호환: 기존 소비자가 ghAuth 를 읽는다. github 트래커면 같은 값이다.
    ghAuth: gitHost.auth().ok,
    issueState: null,
    issueTitle: null,
    issueUrl: null,
    prRepo,
    openPr: null,
    openPrError: '인증 또는 head 브랜치 미확인',
    pureTree: existsSync(pureTreePath(root, key)) ? pureTreePath(root, key) : null,
    worktrees: listWorktrees(root),
  };

  if (ctx.upstream) {
    const c = git(['rev-list', '--count', `${ctx.upstream}..HEAD`]);
    ctx.ahead = c.code === 0 ? Number(c.out) : null;
  }

  if (ctx.trackerAuth && issue) {
    const j = tracker.issueView(issue);
    if (j) {
      ctx.issueState = j.state;
      ctx.issueTitle = j.title;
      ctx.issueUrl = j.url;
      ctx.issueKey = j.key;
    }
  }

  // PR 은 코드 호스트 소관이다. 트래커가 Jira 여도 여기는 GitHub 을 본다.
  if (ctx.ghAuth && branch) {
    Object.assign(ctx, lookupOpenPr(prRepo, base, branch));
  }

  console.log(JSON.stringify(ctx, null, 2));
}

function cmdInit(args) {
  const root = repoRoot();
  const { key, issue } = evidenceKey(args, currentBranch());
  const before = path.join(evidenceDir(root, key), 'before');
  const after = path.join(evidenceDir(root, key), 'after');
  mkdirSync(before, { recursive: true });
  mkdirSync(after, { recursive: true });
  const touched = ensureIgnoreBlock(root);
  console.log(JSON.stringify({
    issue, evidenceKey: key, issueDir: issueDir(root, key), before, after, gitignoreUpdated: touched,
  }, null, 2));
}

function checkReport(root, key) {
  const reportFile = path.join(evidenceDir(root, key), 'comment.md');
  if (!existsSync(reportFile)) fail(`리포트가 없다: ${path.relative(root, reportFile)}`);
  const repo = gitHost.repoInfo(root);
  return {
    reportFile: path.relative(root, reportFile),
    ...validateEvidenceReport(readFileSync(reportFile, 'utf8'), { isPrivate: Boolean(repo?.isPrivate) }),
  };
}

function cmdReportCheck(args) {
  const root = repoRoot();
  const { key } = evidenceKey(args, currentBranch());
  const result = checkReport(root, key);
  console.log(JSON.stringify(result, null, 2));
  // 5 는 "리포트를 고쳐라", 6 은 "사람이 이미지를 올려야 한다". 스킬이 둘을 다르게 처리한다.
  if (!result.ok) process.exit(result.needsManualUpload ? 6 : 5);
}

// PR 본문은 스크립트를 거치지 않고 gh pr create 로 올라가 푸터가 그대로 남았다. 올리기 직전에 걷어낸다.
function cmdPrBodyCheck(args) {
  const root = repoRoot();
  const { key } = evidenceKey(args, currentBranch());
  const bodyFile = path.join(evidenceDir(root, key), 'pr-body.md');
  if (!existsSync(bodyFile)) fail(`PR 본문이 없다: ${path.relative(root, bodyFile)}`);
  const { text, removed } = stripAttribution(readFileSync(bodyFile, 'utf8'));
  if (removed.length) writeFileSync(bodyFile, text);
  console.log(JSON.stringify({ bodyFile: path.relative(root, bodyFile), removed }, null, 2));
}

function cmdCommit(args) {
  const root = repoRoot();
  const { key, issue } = evidenceKey(args, currentBranch());
  const reportFile = path.join(evidenceDir(root, key), 'comment.md');
  const report = checkReport(root, key);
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
  const subject = issue
    ? `docs(issue-${issue}): 작업 전후 증거 자료 추가`
    : `docs(evidence): ${key} 작업 전후 증거 자료 추가`;
  const c = git(['commit', '-m', subject], { cwd: root });
  if (c.code !== 0) fail(`git commit 실패: ${c.err || c.out}`);
  console.log(JSON.stringify({ committed: true, branch: currentBranch(), files }, null, 2));
}

function cmdMirror(args) {
  const root = repoRoot();
  const { key, issue } = evidenceKey(args, currentBranch());
  const result = mirrorEvidence({ root, key, issue, push: Boolean(args.push), base: args.base, secretCheck: scanMirror });
  console.log(JSON.stringify(result, null, 2));
  if (result.held) process.exit(3);
}

function cmdUrls(args) {
  const root = repoRoot();
  const branch = currentBranch();
  const { key, issue } = evidenceKey(args, branch);
  console.log(JSON.stringify(
    evidenceUrls({ root, key, issue, branch, mirrorRef: args.mirrorRef, base: args.base }),
    null, 2,
  ));
}

function cmdSyncBase(args) {
  const root = repoRoot();
  console.log(JSON.stringify(syncBaseCheckout({ root, base: args.base }), null, 2));
}

function cmdStatus(args) {
  const root = repoRoot();
  const number = args._[0] ?? args.issue;
  const result = setTrackerStatus(createTracker(root, { repo: args.repo }), number, args._[1], { dryRun: args.dryRun });
  if (!result.status) { console.error(`✗ 상태 전환 실패: ${result.err}\n\n${USAGE}`); process.exit(2); }
  if (!result.ok) reportStatusFailure(result);
}

/**
 * 변경 직전 상태의 detached 워크트리를 만든다.
 *
 * git stash 를 쓰지 않는 이유: 실패하면 사용자의 작업이 stash 에 갇히고,
 * 실행 중인 dev server 발밑에서 파일이 바뀌어 캡처가 오염된다.
 * 워크트리는 순수 추가 연산이라 실패해도 원복이 필요 없다.
 *
 * 기준은 브랜치 tip 이 아니라 merge-base 다. 그래야 "내 변경 직전"이 된다.
 */
function cmdPureTree(args) {
  const root = repoRoot();
  const { key } = evidenceKey(args, currentBranch());
  const target = pureTreePath(root, key);

  if (args.remove) {
    const error = gitAdmin(root, 'issue-end pure-tree', () => removeTemporaryWorktree(root, target));
    if (error) fail(`pure-tree 제거 실패: ${redact(error)}`);
    console.log(JSON.stringify({ removed: true, path: target }, null, 2));
    return;
  }

  if (existsSync(target)) {
    console.log(JSON.stringify({ path: target, created: false, reason: 'already exists' }, null, 2));
    return;
  }

  const base = detectBase(root, 'origin', args.base);
  const { ref, mb, add } = gitAdmin(root, 'issue-end pure-tree', () => {
    git(['fetch', 'origin', base, '--prune'], { cwd: root });
    const found = args.ref ? null : git(['merge-base', `origin/${base}`, 'HEAD'], { cwd: root });
    if (found && found.code !== 0) return { mb: found };
    const start = args.ref || found.out;
    mkdirSync(path.dirname(target), { recursive: true });
    return { ref: start, add: git(['worktree', 'add', '--detach', target, start], { cwd: root }) };
  });
  if (mb) fail(`merge-base 판별 실패: ${mb.err}`);
  if (add.code !== 0) fail(`pure 워크트리 생성 실패: ${add.err}`);

  console.log(JSON.stringify({
    path: target,
    created: true,
    ref,
    base,
    note: '캡처가 끝나면 `pure-tree --remove` 로 정리한다. 이 경로는 .issue/** 로 무시된다.',
  }, null, 2));
}

function endOntologyGuard(root, args) {
  const { key, issue } = evidenceKey(args, currentBranch(root));
  return gateAction('end', {
    gitRepo: git(['rev-parse', '--show-toplevel'], { cwd: root }).code === 0,
    trackerAuth: createTracker(root).auth().ok,
    issueExists: Boolean(issue),
    evidenceComplete: evidenceSummary(root, key).complete,
  });
}

function cmdOntologyGuard(args) {
  const guard = endOntologyGuard(repoRoot(), args);
  if (!guard.ok) {
    console.error('✗ end 온톨로지 guard 실패: ' + guard.error);
    process.exit(2);
  }
  console.log('ONTOLOGY_VALID=1');
}

/**
 * PR 에 실릴 변경을 이슈 범위와 대조하고 secret 을 찾는다. 보고 전용이다.
 * 기준 브랜치는 읽기만 한다. detectBase 는 처음 판별한 값을 설정에 기록하므로 쓰지 않는다.
 */
function cmdCommitCheck(args) {
  const root = repoRoot();
  const { issue } = evidenceKey(args, currentBranch());
  const base = args.base
    || readProjectSettings(root).git?.baseBranch
    || git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: root }).out.replace(/^origin\//, '')
    || 'main';
  runCommitCheckCli({
    root, issue, source: 'range', base: `origin/${base.replace(/^origin\//, '')}`, scanner: args.scanner,
  });
}

function failedOntologyEnvelope(request, message) {
  return validatePhaseEnvelope({
    apiVersion: PHASE_API_VERSION,
    contractId: PHASE_CONTRACT_ID,
    phaseId: request.phaseId,
    checkpoint: request.checkpoint,
    ok: false,
    data: {},
    observedFacts: [],
    proposedEffect: null,
    handback: { disposition: 'failed', resume: 'none', retry: 'never' },
    error: { code: 'ONTOLOGY_GUARD', message, retryable: false },
  });
}

function phaseOntologyFailure(request) {
  const guard = endOntologyGuard(repoRoot(), {});
  return guard.ok ? null : failedOntologyEnvelope(request, guard.error);
}

// ---------------------------------------------------------------- machine phase API

const ISSUE_END_PHASE_CONTRACT_ID = 'issue-end-phase-api-v1';
const ISSUE_END_PHASE_IDS = new Set([
  'issue-end.context',
  'issue-end.approval-evidence',
  'issue-end.before-recapture',
  'issue-end.after-recapture',
  'issue-end.report',
  'issue-end.publish-evidence',
  'issue-end.sync-base',
  'issue-end.comment',
  'issue-end.review-approval',
  'issue-end.pr',
  'issue-end.handback',
]);

function requireExactKeys(value, keys, label) {
  exactKeys(value, keys, label, { report: (_, message) => { throw new Error(message); } });
}

function requireBoolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label} 는 true 나 false 여야 한다`);
}

function requireString(value, label, pattern) {
  if (typeof value !== 'string' || value.length === 0 || (pattern && !pattern.test(value))) {
    throw new Error(`${label} 가 잘못됐다`);
  }
}

function requireNullableRecord(value, label, keys) {
  if (value === null) return;
  requireExactKeys(value, keys, label);
}

function parsePhaseRequest(file) {
  if (!path.isAbsolute(file ?? '')) throw new Error('--request <JSON 파일의 절대 경로> 가 필요하다');
  const request = readPhaseRequest(file);
  requireExactKeys(
    request,
    ['apiVersion', 'contractId', 'phaseId', 'checkpoint', 'input'],
    'request',
  );
  if (request.apiVersion !== PHASE_API_VERSION) throw new Error(`지원하지 않는 apiVersion 이다: ${request.apiVersion}`);
  if (request.contractId !== ISSUE_END_PHASE_CONTRACT_ID) throw new Error(`지원하지 않는 contractId 다: ${request.contractId}`);
  if (!ISSUE_END_PHASE_IDS.has(request.phaseId)) throw new Error(`모르는 issue-end phaseId 다: ${request.phaseId}`);
  requireExactKeys(request.checkpoint, ['id', 'owner', 'attempt'], 'checkpoint');
  requireString(request.checkpoint.id, 'checkpoint.id');
  if (request.checkpoint.owner !== 'issue-end') throw new Error(`checkpoint.owner 는 issue-end 여야 한다: ${request.checkpoint.owner}`);
  if (!Number.isSafeInteger(request.checkpoint.attempt) || request.checkpoint.attempt < 1) {
    throw new Error('checkpoint.attempt 는 1 이상의 정수여야 한다');
  }
  if (!isRecord(request.input)) throw new Error('input 은 객체여야 한다');
  return request;
}

const completed = (request, data, observedFacts = []) => validatePhaseEnvelope({
  apiVersion: PHASE_API_VERSION,
  contractId: PHASE_CONTRACT_ID,
  phaseId: request.phaseId,
  checkpoint: request.checkpoint,
  ok: true,
  data,
  observedFacts,
  proposedEffect: null,
  handback: { disposition: 'complete', resume: 'next', retry: 'never' },
  error: null,
});

const held = (request, data, proposedEffect = null, observedFacts = []) => validatePhaseEnvelope({
  apiVersion: PHASE_API_VERSION,
  contractId: PHASE_CONTRACT_ID,
  phaseId: request.phaseId,
  checkpoint: request.checkpoint,
  ok: true,
  data,
  observedFacts,
  proposedEffect,
  handback: { disposition: 'held', resume: 'same', retry: 'reconcile' },
  error: null,
});

const approvalEffect = (request, suffix, type, effectRequest) => {
  const proposed = {
    classification: 'approval-required',
    request: effectRequest,
    type,
  };
  return {
    approvalId: phaseApprovalId({
      checkpoint: request.checkpoint,
      effect: proposed,
      immutableState: { phaseId: request.phaseId, suffix },
      namespace: 'issue-end',
    }),
    ...proposed,
  };
};

const localEffect = (type, effectRequest) => ({
  approvalId: null,
  classification: 'local-idempotent',
  request: effectRequest,
  type,
});

const HEAD_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function phaseContext(request) {
  const input = request.input;
  validatePrLookup(input, ['branch', 'dirty', 'expectedHeadSha', 'headSha', 'isLinkedWorktree', 'issue']);
  requireString(input.branch, 'input.branch');
  requireBoolean(input.dirty, 'input.dirty');
  requireString(input.expectedHeadSha, 'input.expectedHeadSha', HEAD_SHA);
  requireString(input.headSha, 'input.headSha', HEAD_SHA);
  requireBoolean(input.isLinkedWorktree, 'input.isLinkedWorktree');
  if (!Number.isSafeInteger(input.issue) || input.issue < 1) throw new Error('input.issue 가 잘못됐다');
  const observedFacts = [
    { kind: 'head-sha', value: input.headSha },
    { kind: 'issue', value: input.issue },
  ];
  if (input.openPrError === undefined) return held(request, MISSING_PR_LOOKUP, null, observedFacts);
  if (!input.isLinkedWorktree) {
    return held(request, { reason: 'linked-worktree-required' }, null, observedFacts);
  }
  if (input.dirty) return held(request, { reason: 'dirty-worktree' }, null, observedFacts);
  if (input.headSha !== input.expectedHeadSha) {
    return held(request, { reason: 'stale-head' }, null, observedFacts);
  }
  return completed(request, {
    branch: input.branch,
    issue: input.issue,
    openPr: input.openPr,
    openPrError: input.openPrError,
  }, observedFacts);
}

function phaseApprovalEvidence(request) {
  const input = request.input;
  requireExactKeys(input, [
    'evidenceChanged', 'evidenceComplete', 'evidencePublished', 'humanEvidenceApproved',
  ], 'input');
  for (const key of Object.keys(input)) requireBoolean(input[key], `input.${key}`);
  if (!input.humanEvidenceApproved) {
    return held(request, { reason: 'human-evidence-approval-required' });
  }
  return completed(request, {
    beforeRecaptureRequired: !input.evidenceComplete,
    evidencePublicationRequired: !input.evidencePublished || input.evidenceChanged,
    reconciliation: input.evidenceComplete
      && input.evidencePublished && !input.evidenceChanged ? 'published-current' : 'repair-required',
  });
}

function phaseBeforeRecapture(request) {
  const input = request.input;
  requireExactKeys(input, ['beforeCaptured', 'pureTreeReady', 'required'], 'input');
  for (const key of Object.keys(input)) requireBoolean(input[key], `input.${key}`);
  if (!input.required) return completed(request, { skipped: true });
  if (!input.pureTreeReady) {
    return held(request, { reason: 'pure-tree-required' }, localEffect('pure-tree-create', {
      command: 'pure-tree',
    }));
  }
  if (!input.beforeCaptured) {
    return held(request, { reason: 'before-capture-required' }, localEffect('before-capture', {
      source: 'pure-tree',
    }));
  }
  return completed(request, { recaptured: true });
}

function phaseAfterRecapture(request) {
  const input = request.input;
  requireExactKeys(input, ['afterCaptured', 'required'], 'input');
  requireBoolean(input.afterCaptured, 'input.afterCaptured');
  requireBoolean(input.required, 'input.required');
  if (!input.required) return completed(request, { skipped: true });
  if (!input.afterCaptured) {
    return held(request, { reason: 'after-capture-required' }, localEffect('after-capture', {
      source: 'current-head',
    }));
  }
  return completed(request, { recaptured: true });
}

function phaseReport(request) {
  const input = request.input;
  requireExactKeys(input, [
    'humanReportApproved', 'reportDigest', 'reportPresent', 'reportValid',
  ], 'input');
  requireBoolean(input.humanReportApproved, 'input.humanReportApproved');
  requireString(input.reportDigest, 'input.reportDigest', /^[0-9a-f]{64}$/);
  requireBoolean(input.reportPresent, 'input.reportPresent');
  requireBoolean(input.reportValid, 'input.reportValid');
  if (!input.reportPresent) return held(request, { reason: 'report-missing' });
  if (!input.reportValid) return held(request, { reason: 'report-invalid' });
  if (!input.humanReportApproved) return held(request, { reason: 'human-report-approval-required' });
  return completed(request, { reportDigest: input.reportDigest });
}

function phasePublishEvidence(request) {
  const input = request.input;
  requireExactKeys(input, [
    'branchPushApproved', 'branchPushed', 'evidencePublished', 'headSha', 'required',
  ], 'input');
  requireBoolean(input.branchPushApproved, 'input.branchPushApproved');
  requireBoolean(input.branchPushed, 'input.branchPushed');
  requireBoolean(input.evidencePublished, 'input.evidencePublished');
  requireString(input.headSha, 'input.headSha', HEAD_SHA);
  requireBoolean(input.required, 'input.required');
  if (!input.required || input.evidencePublished) {
    return completed(request, { suppressed: true });
  }
  if (!input.branchPushApproved) {
    return held(request, { reason: 'branch-push-approval-required' }, approvalEffect(
      request,
      'branch-push',
      'branch-push',
      { command: 'mirror', headSha: input.headSha, push: true },
    ));
  }
  if (!input.branchPushed) {
    return held(request, { reason: 'branch-push-not-observed' });
  }
  return held(request, { reason: 'evidence-publication-not-reconciled' });
}

function phaseSyncBase(request) {
  const input = request.input;
  requireExactKeys(input, ['baseSynced', 'blocked', 'required'], 'input');
  requireBoolean(input.baseSynced, 'input.baseSynced');
  requireBoolean(input.blocked, 'input.blocked');
  requireBoolean(input.required, 'input.required');
  if (!input.required) return completed(request, { skipped: true });
  if (input.blocked) return held(request, { reason: 'base-sync-blocked' });
  if (!input.baseSynced) {
    return held(request, { reason: 'base-sync-required' }, localEffect('sync-base', {
      command: 'sync-base',
    }));
  }
  return completed(request, { synced: true });
}

function phaseComment(request) {
  const input = request.input;
  requireExactKeys(input, ['commentPublished', 'evidencePublished', 'required'], 'input');
  requireBoolean(input.commentPublished, 'input.commentPublished');
  requireBoolean(input.evidencePublished, 'input.evidencePublished');
  requireBoolean(input.required, 'input.required');
  if (!input.required) {
    return completed(request, { suppressed: true });
  }
  if (!input.commentPublished) {
    return held(request, { reason: 'comment-publication-approval-required' }, approvalEffect(
      request,
      'comment',
      'tracker-comment',
      { command: 'issue-comment' },
    ));
  }
  return completed(request, { published: true });
}

function phaseReviewApproval(request) {
  const input = request.input;
  requireExactKeys(input, ['reportApproved', 'reportDigest', 'reviewApproved'], 'input');
  requireBoolean(input.reportApproved, 'input.reportApproved');
  requireString(input.reportDigest, 'input.reportDigest', /^[0-9a-f]{64}$/);
  requireBoolean(input.reviewApproved, 'input.reviewApproved');
  if (!input.reportApproved) return held(request, { reason: 'report-approval-required' });
  if (!input.reviewApproved) {
    return held(request, { reason: 'review-approval-required' }, approvalEffect(
      request,
      'review',
      'review-approval',
      { reportDigest: input.reportDigest },
    ));
  }
  return completed(request, { reportDigest: input.reportDigest, reviewApproved: true });
}

const MISSING_PR_LOOKUP = { reason: 'pr-lookup-input-missing', missingField: 'openPrError' };

function validatePrLookup({ openPrError, ...requiredInput }, phaseKeys) {
  requireExactKeys(requiredInput, [...phaseKeys, 'openPr'], 'input');
  if (openPrError !== undefined && openPrError !== null) requireString(openPrError, 'input.openPrError');
  const { openPr } = requiredInput;
  requireNullableRecord(openPr, 'input.openPr', ['headSha', 'number', 'url']);
  if (openPr === null) return;
  requireString(openPr.headSha, 'input.openPr.headSha', HEAD_SHA);
  if (!Number.isSafeInteger(openPr.number) || openPr.number < 1) {
    throw new Error('input.openPr.number 가 잘못됐다');
  }
  requireString(openPr.url, 'input.openPr.url');
}

function phasePr(request) {
  const input = request.input;
  validatePrLookup(input, [
    'branchPushed', 'expectedHeadSha', 'headSha', 'prCreateApproved', 'reviewApproved', 'statusReview',
  ]);
  requireBoolean(input.branchPushed, 'input.branchPushed');
  requireString(input.expectedHeadSha, 'input.expectedHeadSha', HEAD_SHA);
  requireString(input.headSha, 'input.headSha', HEAD_SHA);
  requireBoolean(input.prCreateApproved, 'input.prCreateApproved');
  requireBoolean(input.reviewApproved, 'input.reviewApproved');
  requireBoolean(input.statusReview, 'input.statusReview');
  if (input.openPrError === undefined) return held(request, MISSING_PR_LOOKUP);
  if (input.openPrError !== null) {
    return held(request, { reason: 'pr-lookup-unconfirmed', openPrError: input.openPrError });
  }
  if (!input.reviewApproved) return held(request, { reason: 'review-approval-required' });
  if (!input.branchPushed) return held(request, { reason: 'branch-push-required' });
  if (input.headSha !== input.expectedHeadSha) return held(request, { reason: 'stale-head' });
  if (input.openPr !== null && input.openPr.headSha !== input.headSha) {
    return held(request, { reason: 'stale-pr-head' });
  }
  if (input.openPr === null && input.prCreateApproved) {
    return held(request, { reason: 'pr-outcome-uncertain' });
  }
  if (input.openPr === null) {
    return held(request, { reason: 'pr-create-approval-required' }, approvalEffect(
      request,
      'pr-create',
      'pr-create',
      { headSha: input.headSha, relatedIssueMode: 'related-only' },
    ));
  }
  if (!input.statusReview) {
    return held(request, {
      pr: input.openPr,
      reason: 'status-review-required',
    }, localEffect('status-review', {
      command: 'status',
      status: 'review',
    }));
  }
  return completed(request, { adoptedPr: input.openPr, status: 'review' });
}

function phaseHandback(request) {
  const input = request.input;
  requireExactKeys(input, ['nextActions', 'pr', 'statusReview'], 'input');
  if (!Array.isArray(input.nextActions)
    || input.nextActions.length !== 4
    || input.nextActions.some((action) => typeof action !== 'string')) {
    throw new Error('input.nextActions 는 문자열 네 개여야 한다');
  }
  requireExactKeys(input.pr, ['number', 'url'], 'input.pr');
  if (!Number.isSafeInteger(input.pr.number) || input.pr.number < 1) {
    throw new Error('input.pr.number 가 잘못됐다');
  }
  requireString(input.pr.url, 'input.pr.url');
  requireBoolean(input.statusReview, 'input.statusReview');
  if (!input.statusReview) return held(request, { reason: 'status-review-required' });
  return completed(request, { nextActions: input.nextActions, pr: input.pr, status: 'review' });
}

const PHASE_HANDLERS = {
  'issue-end.context': phaseContext,
  'issue-end.approval-evidence': phaseApprovalEvidence,
  'issue-end.before-recapture': phaseBeforeRecapture,
  'issue-end.after-recapture': phaseAfterRecapture,
  'issue-end.report': phaseReport,
  'issue-end.publish-evidence': phasePublishEvidence,
  'issue-end.sync-base': phaseSyncBase,
  'issue-end.comment': phaseComment,
  'issue-end.review-approval': phaseReviewApproval,
  'issue-end.pr': phasePr,
  'issue-end.handback': phaseHandback,
};

function cmdPhase(args) {
  try {
    const request = parsePhaseRequest(args.request);
    let envelope;
    if (request.phaseId === 'issue-end.pr') {
      envelope = phaseOntologyFailure(request);
      if (envelope) {
        process.stdout.write(canonicalJsonBytes(envelope));
        process.exitCode = 2;
        return;
      }
    }
    envelope = PHASE_HANDLERS[request.phaseId](request);
    process.stdout.write(canonicalJsonBytes(envelope));
    if (envelope.handback.disposition === 'held') process.exitCode = 3;
  } catch (error) {
    console.error(`✗ PHASE_REQUEST_INVALID: phase 요청을 처리하지 못했다: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

// ---------------------------------------------------------------- entry

const [, , sub, ...rest] = process.argv;
const COMMANDS = ['context', 'init', 'commit', 'mirror', 'urls', 'report-check', 'pr-body-check', 'ontology-guard',
  'commit-check', 'branch-push', 'sync-base', 'status', 'pure-tree', 'pr-recover', 'phase'];
if ([sub, ...rest].includes('--help') || [sub, ...rest].includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
if (!COMMANDS.includes(sub)) {
  console.error(`✗ ${sub ? `알 수 없는 명령: ${redact(sub)}` : '명령이 필요하다'}\n\n${USAGE}`);
  process.exit(2);
}
const args = parseArgs(rest, ['push', 'json', 'dry-run', 'remove']);
// 명령마다 받는 옵션만 허용한다. 오타 옵션(--remvoe)이 조용히 무시돼 반대 동작이 성공처럼 끝나지 않게 한다.
const ALLOWED_OPTIONS = {
  context: ['issue', 'base'],
  'pr-recover': ['repo', 'base', 'head'],
  init: ['issue'],
  commit: ['issue'],
  mirror: ['issue', 'push', 'base'],
  urls: ['issue', 'mirrorRef', 'base'],
  'report-check': ['issue'],
  'pr-body-check': ['issue'],
  'ontology-guard': ['issue'],
  'commit-check': ['issue', 'base', 'scanner'],
  'branch-push': ['base'],
  'sync-base': ['base'],
  status: ['issue', 'repo', 'dry-run'],
  'pure-tree': ['issue', 'ref', 'remove', 'base'],
  phase: ['request'],
};
const unknownOption = unknownOptionReason(sub, Object.keys(args).filter((k) => k !== '_' && k !== 'dryRun'), ALLOWED_OPTIONS[sub]);
if (unknownOption) {
  console.error(`✗ ${redact(unknownOption)}\n\n${USAGE}`);
  process.exit(2);
}
const emptyOptions = Object.keys(args).filter((k) => k !== 'issue' && args[k] === undefined);
if (emptyOptions.length) {
  console.error(`✗ ${sub} 옵션에 값이 필요하다: ${emptyOptions.map((k) => `--${k}`).join(', ')}\n\n${USAGE}`);
  process.exit(2);
}
if (args.scanner !== undefined && !SCANNERS.includes(args.scanner)) {
  console.error(`✗ 알 수 없는 scanner: ${redact(args.scanner)} (가능: ${SCANNERS.join(', ')})\n\n${USAGE}`);
  process.exit(2);
}
if (sub !== 'status' && Object.hasOwn(args, 'issue') && !parseIssueNumber(args.issue)) {
  const reason = args.issue === undefined ? '--issue 에 이슈 번호가 필요하다' : `--issue 는 이슈 번호여야 한다: ${args.issue}`;
  console.error(`✗ INVALID_REQUEST: ${redact(reason)}\n\n${USAGE}`);
  process.exit(2);
}

reportSettingsError(() => {
  switch (sub) {
    case 'context': cmdContext(args); break;
    case 'pr-recover': {
      const { openPr, openPrError } = lookupOpenPr(args.repo, args.base, args.head);
      if (openPr) console.log(openPr.url);
      else {
        console.error(`PR 생성 미확인: ${openPrError ?? '열린 후보 없음'}`);
        process.exitCode = 3;
      }
      break;
    }
    case 'init': cmdInit(args); break;
    case 'commit': cmdCommit(args); break;
    case 'mirror': cmdMirror(args); break;
    case 'urls': cmdUrls(args); break;
    case 'report-check': cmdReportCheck(args); break;
    case 'pr-body-check': cmdPrBodyCheck(args); break;
    case 'ontology-guard': cmdOntologyGuard(args); break;
    case 'commit-check': cmdCommitCheck(args); break;
    case 'branch-push': runBranchPushCli(repoRoot(), { base: detectBase(repoRoot(), 'origin', args.base, { persist: false }) }); break;
    case 'sync-base': cmdSyncBase(args); break;
    case 'status': cmdStatus(args); break;
    case 'pure-tree': cmdPureTree(args); break;
    case 'phase': cmdPhase(args); break;
  }
});
