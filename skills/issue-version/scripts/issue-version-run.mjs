/**
 * issue-version-run.mjs — `/issue-version <level> --until <단계>` 를 한 번에 잇는 명령.
 *
 *   검사 → bump PR → check 대기 → head 고정 merge → 태그·릴리즈 → 브랜치 정리 → 후속 작업
 *
 * 다음에 할 단계는 기록이 아니라 실제 상태(origin 의 버전 파일, PR, 태그, 릴리즈)로 정한다.
 * 기록(`<git-common-dir>/samsara/release-run.json`)은 목표 버전과 직접 push 한 head 만 붙잡는다.
 * 목표 버전을 기록하지 않으면 릴리즈까지 끝난 뒤 끊긴 실행을 다시 불렀을 때 버전이 한 번 더 오른다.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { ciGate, prCheckRuns, run } from './issue-exec.mjs';
import { repoIdentity, writeFileAtomic } from './issue-lock.mjs';
import { stripAttribution } from './issue-media.mjs';
import { redact } from './issue-redact.mjs';
import { flowReaches, readSettingsFile, repoSettingsLocation, resolveFlowUntil, resolveSettingValue } from './issue-settings.mjs';
import {
  VERSION_SOURCES, baseBranch, cmdPr, cmdRelease, cmdSet, collectVersionState, compareSemver, computeNext, createRelease,
  fail, failUnparseable, formatVersion, git, gitOut, parseSemver, parseSourceVersion, pickLatestTag, printCurrent, readCommits,
  remoteSlug, remoteState, renderNotes, renderSourceVersion, requireClean, requireGh, requireLevel, requireVersion, resolveCurrent,
} from './issue-version.mjs';

const ms = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
const POLL_MS = ms('SAMSARA_RELEASE_POLL_MS', 30_000);
/** check 가 끝나기를 기다리는 상한. 넘기면 멈추고, 다시 부르면 이어서 기다린다. */
const CHECK_WAIT_MS = ms('SAMSARA_RELEASE_CHECK_WAIT_MS', 30 * 60_000);
/** PR 을 만든 직후에는 check 가 아직 등록되지 않았을 수 있다. 0개나 조회 실패를 판정하기 전에 기다리는 시간. */
const CHECK_GRACE_MS = ms('SAMSARA_RELEASE_CHECK_GRACE_MS', 2 * 60_000);
const AFTER_TIMEOUT_MS = 30 * 60_000;

const sleep = (millis) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, millis);

/** 멈춘 이유를 코드로 남기고 exit 3. 이미 끝낸 단계는 되돌리지 않는다. */
function hold(code, message) {
  console.log(`RUN_HOLD=${code}`);
  fail(message, 3);
}

/* ------------------------------------------------------------------ 기록 */

function statePath(root, name) {
  return path.join(repoIdentity(root), 'samsara', name);
}

function readState(root, name) {
  const file = statePath(root, name);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return hold('RECORD_UNREADABLE', `기록을 읽지 못했다: ${file} (${error.code})`);
  }
  try {
    const value = JSON.parse(text);
    if (value?.schemaVersion === 1) return value;
  } catch { /* 아래에서 알린다 */ }
  // 없는 것으로 보면 이미 올린 버전을 다시 올릴 수 있다.
  return hold('RECORD_UNREADABLE', `기록이 깨졌다: ${file}\n  실제 PR·태그·릴리즈를 확인한 뒤 파일을 지우고 다시 부른다.`);
}

function writeState(root, name, value) {
  const file = statePath(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n`);
}

const RUN = 'release-run.json';
const APPROVAL = 'release-after-approval.json';

export function cmdForget(root) {
  const record = statePath(root, RUN);
  const existed = fs.existsSync(record);
  fs.rmSync(record, { force: true });
  console.log(`FORGOTTEN=${existed ? 1 : 0}`);
}

/* ------------------------------------------------------------- 실제 상태 */

/** 커밋 ref 의 버전 소스 값. 파일이 없거나 깨졌거나 값이 둘 이상이면 null. */
function versionAt(root, ref) {
  const values = new Set();
  for (const source of VERSION_SOURCES) {
    const shown = git(['show', `${ref}:${source.file}`], root);
    if (shown.status !== 0) return null;
    const { versions, parseError } = parseSourceVersion(source, shown.stdout);
    if (parseError || !versions.length) return null;
    for (const value of versions) values.add(value);
  }
  return values.size === 1 ? [...values][0] : null;
}

/** origin 의 기본 브랜치와 태그를 받아 오고 그 head 를 돌려준다. */
function fetchBase(root, base) {
  const fetched = git(['fetch', 'origin', base, '--tags'], root);
  if (fetched.status !== 0) hold('REMOTE_UNVERIFIED', `origin 을 받아오지 못했다: ${fetched.stderr.trim()}`);
  const head = gitOut(['rev-parse', 'FETCH_HEAD'], root);
  if (!head) hold('REMOTE_UNVERIFIED', `origin/${base} 의 위치를 확인하지 못했다.`);
  return head;
}

/** 원격 ref 의 sha. 없으면 null, 조회 실패면 undefined. */
function lsRemote(root, ref) {
  const r = git(['ls-remote', 'origin', ref], root);
  if (r.status !== 0) return undefined;
  return r.stdout.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[1] === ref)?.[0] ?? null;
}

const PR_FIELDS = 'number,state,url,headRefName,headRefOid,isCrossRepository';

function ghJson(root, args, what) {
  const r = run('gh', args, { cwd: root });
  if (r.code === 0) {
    try {
      return JSON.parse(r.out);
    } catch { /* 아래에서 알린다 */ }
  }
  return hold('GITHUB_UNVERIFIED', `${what} 조회하지 못했다: ${r.err || '응답이 JSON 이 아니다'}`);
}

/** 이 저장소의 release 브랜치 PR 을 나중 것부터 돌려준다. 포크의 같은 이름 브랜치는 뺀다. */
function releasePrs(root, base, branch) {
  return ghJson(root, ['pr', 'list', '--head', branch, '--base', base, '--state', 'all', '--limit', '50', '--json', PR_FIELDS], 'bump PR 을')
    .filter((pr) => pr.isCrossRepository === false && pr.headRefName === branch)
    .sort((a, b) => b.number - a.number);
}

/** 이어 갈 PR. 열린 것이 없으면 가장 나중 것이다. */
function findPr(root, base, branch) {
  const list = releasePrs(root, base, branch);
  return list.find((pr) => pr.state === 'OPEN') ?? list[0] ?? null;
}

/** merge 된 PR. 그 뒤에 닫힌 PR 이 더 있어도 찾는다. 열린 PR 이 있으면 브랜치를 아직 쓰는 중이라 null 이다. */
function findMergedPr(root, base, branch) {
  const list = releasePrs(root, base, branch);
  return list.some((pr) => pr.state === 'OPEN') ? null : list.find((pr) => pr.state === 'MERGED') ?? null;
}

function viewPr(root, number) {
  return ghJson(root, ['pr', 'view', String(number), '--json', PR_FIELDS], `PR #${number} 을`);
}

/** 릴리즈 URL. 없으면 null. */
function findRelease(root, tag) {
  const r = run('gh', ['release', 'view', tag, '--json', 'url,isDraft'], { cwd: root });
  if (r.code !== 0) {
    if (/release not found/i.test(r.err)) return null;
    return hold('GITHUB_UNVERIFIED', `릴리즈 ${tag} 를 조회하지 못했다: ${r.err}`);
  }
  let release;
  try {
    release = JSON.parse(r.out);
  } catch {
    return hold('GITHUB_UNVERIFIED', `릴리즈 ${tag} 의 응답이 JSON 이 아니다.`);
  }
  if (release.isDraft) hold('RELEASE_DRAFT', `릴리즈 ${tag} 가 초안으로 남아 있다. 게시하거나 지운 뒤 다시 부른다.`);
  return release.url;
}

function requireSynced(root, base, remoteHead) {
  const head = gitOut(['rev-parse', 'HEAD'], root);
  if (head === remoteHead) return;
  const ahead = gitOut(['rev-list', '--count', `${remoteHead}..HEAD`], root) || '?';
  const behind = gitOut(['rev-list', '--count', `HEAD..${remoteHead}`], root) || '?';
  hold('BASE_DIVERGED', `로컬 ${base} 가 origin/${base} 와 다르다 (앞선 커밋 ${ahead}개 · 뒤처진 커밋 ${behind}개). 먼저 맞춘 뒤 다시 부른다.`);
}

/* -------------------------------------------------------------- 목표 버전 */

/** 이번에 낼 버전. 이미 시작한 릴리즈가 있으면 새로 계산하지 않고 그 버전이다. */
function resolveTarget(root, context, level, { until, remoteHead }) {
  const { base, tag, state, fileVersions, direction } = context;
  const record = readState(root, RUN);
  if (record) {
    const recorded = parseSemver(record.version);
    if (!recorded) hold('RECORD_UNREADABLE', `기록의 버전이 잘못됐다: ${statePath(root, RUN)}`);
    // 기록보다 새 버전이 나갔거나 origin 에 올라갔으면 그 실행은 다른 길로 끝난 것이다. 이어 가면 버전이 내려간다.
    const landed = parseSemver(versionAt(root, remoteHead));
    if (![tag?.version, landed].some((version) => version && compareSemver(version, recorded) > 0)) {
      if (record.level !== level) {
        hold('RUN_LEVEL_MISMATCH', `끝나지 않은 v${record.version} 릴리즈(${record.level})가 있다. ${record.level} 로 이어 가거나, 그만둘 릴리즈면 forget 으로 기록을 지운 뒤 다시 부른다.`);
      }
      return { ...record, resumed: true, recorded: true };
    }
  }

  if (state.problems.length) {
    for (const problem of state.problems) console.error(`✗ ${problem}`);
    hold('VERSION_SOURCES', '버전 소스 파일이 온전하지 않다. 먼저 고쳐야 한다.');
  }
  const branch = gitOut(['branch', '--show-current'], root);
  const onRelease = /^release\/v(.+)$/.exec(branch)?.[1];
  if (onRelease && parseSemver(onRelease) && fileVersions.length === 1 && fileVersions[0] === onRelease) {
    const wanted = tag && formatVersion(computeNext(context, level).next);
    if (wanted && wanted !== onRelease) hold('RUN_LEVEL_MISMATCH', `${branch} 에 있는데 ${level} 로 올릴 버전은 ${wanted} 다. ${onRelease} 를 이어 가려면 그에 맞는 단계로, 그만두려면 PR 을 닫고 ${base} 에서 다시 부른다.`);
    return { version: onRelease, level, resumed: true };
  }
  if (branch !== base) hold('NOT_ON_BASE', `기본 브랜치(${base})에서 시작한다. 현재 브랜치: ${branch || '(없음)'}`);
  requireClean(root);
  requireSynced(root, base, remoteHead);

  if (direction === 'files-ahead') return { version: fileVersions[0], level, resumed: true };
  if (!['none', 'no-tag'].includes(direction)) {
    printCurrent(context);
    hold('VERSION_DRIFT', '태그와 버전 파일이 어긋난다. 어느 값이 맞는지 정한 뒤 다시 부른다.');
  }
  if (tag && flowReaches(until, 'release') && findRelease(root, tag.tag) === null) {
    return { version: context.tagVersion, level, resumed: true };
  }
  // 태그가 없는 저장소에서는 방향만으로 bump PR 이 merge 됐는지 알 수 없다.
  if (!tag && fileVersions.length === 1 && findMergedPr(root, base, `release/v${fileVersions[0]}`)) {
    return { version: fileVersions[0], level, resumed: true };
  }
  const { next, unparseable } = computeNext(context, level);
  if (unparseable) failUnparseable(context);
  return { version: formatVersion(next), level, resumed: false };
}

function requireNoOtherRelease(root, base, branch) {
  const other = ghJson(root, ['pr', 'list', '--base', base, '--state', 'open', '--limit', '200', '--json', PR_FIELDS], '열린 PR 을')
    .find((pr) => pr.isCrossRepository === false && /^release\/v\d/.test(pr.headRefName) && pr.headRefName !== branch);
  if (other) hold('OTHER_RELEASE_OPEN', `다른 버전 PR 이 열려 있다: ${other.headRefName} ${other.url}\n  그 PR 을 merge 하거나 닫은 뒤 다시 부른다.`);
}

/* --------------------------------------------------------------- bump PR */

/** 버전 소스가 아닌 파일. 다른 변경이 버전 PR 에 섞여 묻지 않고 merge 되지 않게 한다. */
function otherFiles(names) {
  const known = new Set(VERSION_SOURCES.map((source) => source.file));
  return names.split('\n').filter((name) => name && !known.has(name));
}

function changedByCommits(root, from, to) {
  const r = git(['diff', '--name-only', `${from}...${to}`], root);
  if (r.status !== 0) hold('BRANCH_UNVERIFIED', `${to} 의 변경을 확인하지 못했다: ${r.stderr.trim()}`);
  return otherFiles(r.stdout);
}

/** 시작점에서 버전 값만 바꾼 결과와 다른 버전 소스. 같은 파일에 섞인 다른 변경(예: plugin.json 의 hooks)을 찾는다. */
function editedBeyondVersion(root, from, version, read) {
  const lines = (text) => text.replaceAll('\r\n', '\n');
  return VERSION_SOURCES.filter((source) => {
    try {
      return lines(renderSourceVersion(source, showFile(root, from, source.file), version)) !== lines(read(source.file));
    } catch {
      return true;
    }
  }).map((source) => source.file);
}

function showFile(root, ref, file) {
  const shown = git(['show', `${ref}:${file}`], root);
  if (shown.status !== 0) throw new Error(shown.stderr);
  return shown.stdout;
}

function requireOnlyVersionChanges(root) {
  const others = otherFiles(['diff', 'diff --cached', 'ls-files --others --exclude-standard']
    .map((args) => gitOut([...args.split(' '), ...(args.startsWith('diff') ? ['--name-only'] : [])], root)).join('\n'));
  if (others.length) hold('DIRTY', `버전 소스가 아닌 변경이 남아 있다: ${others.join(', ')}`);
}

function releaseCheck(root) {
  const script = path.join('scripts', 'release-check.sh');
  if (!fs.existsSync(path.join(root, script))) return;
  const log = statePath(root, 'release-check.log');
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 });
  console.log(`릴리즈 전 검사 — ${script} (로그: ${log})`);
  const fd = fs.openSync(log, 'w', 0o600);
  const result = spawnSync('sh', [script], { cwd: root, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const lines = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
  if (result.status === 0 && lines.at(-1) === 'RELEASE_CHECK=pass') {
    console.log('RELEASE_CHECK=pass');
    return;
  }
  for (const line of lines.filter((text) => /^RELEASE_CHECK=|^\s*skip:/.test(text))) console.log(redact(line));
  hold('RELEASE_CHECK_FAILED', `릴리즈 전 검사가 실패했다(exit ${result.status ?? result.signal}). PR 을 만들지 않았다. 로그: ${log}`);
}

/** 검사를 통과한 트리에서 release 브랜치를 만들거나 이어받아 PR 을 만든다. */
function openPr(root, base, branch, target, save) {
  const current = gitOut(['branch', '--show-current'], root);
  if (current !== base && current !== branch) hold('NOT_ON_BASE', `${base} 또는 ${branch} 에서 부른다. 현재 브랜치: ${current || '(없음)'}`);
  const verifyTree = () => {
    const remoteHead = fetchBase(root, base);
    if (current === base) {
      requireClean(root);
      requireSynced(root, base, remoteHead);
    } else requireOnlyVersionChanges(root);
    return remoteHead;
  };
  let remoteHead = verifyTree();
  const forkPoint = gitOut(['merge-base', 'HEAD', remoteHead], root);
  if (!forkPoint || target.checkedCommit !== forkPoint) {
    releaseCheck(root);
    // 검사하는 동안 base 가 움직였거나 검사가 파일을 남겼으면 검사한 트리와 달라진다.
    remoteHead = verifyTree();
    save({ checkedCommit: forkPoint });
  }

  if (current === base) {
    const remoteBranch = lsRemote(root, `refs/heads/${branch}`);
    if (remoteBranch === undefined) hold('REMOTE_UNVERIFIED', `origin 의 ${branch} 를 확인하지 못했다.`);
    const local = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root).status === 0;
    if (!local && remoteBranch) {
      const fetched = git(['fetch', 'origin', `refs/heads/${branch}`], root);
      if (fetched.status !== 0) hold('REMOTE_UNVERIFIED', `${branch} 를 받아오지 못했다: ${fetched.stderr.trim()}`);
    }
    const switched = git(local ? ['switch', branch] : ['switch', '-c', branch, ...(remoteBranch ? [remoteBranch] : [])], root);
    if (switched.status !== 0) hold('BRANCH_SWITCH', `${branch} 로 옮기지 못했다: ${switched.stderr.trim()}`);
  }
  const others = changedByCommits(root, remoteHead, 'HEAD');
  if (others.length) hold('BRANCH_HAS_OTHER_CHANGES', `${branch} 에 버전 소스가 아닌 변경이 있다: ${others.join(', ')}`);

  cmdSet(root, target.version, {});
  const start = gitOut(['merge-base', 'HEAD', remoteHead], root);
  const edited = editedBeyondVersion(root, start, target.version, (file) => fs.readFileSync(path.join(root, file), 'utf8'));
  if (edited.length) hold('BRANCH_HAS_OTHER_CHANGES', `버전 값이 아닌 변경이 섞여 있다: ${edited.join(', ')}`);
  cmdPr(root, target.version, { run: true });
  save({ head: gitOut(['rev-parse', 'HEAD'], root) });
  // 방금 만든 PR 이 목록에 늦게 나올 수 있다.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const pr = findPr(root, base, branch);
    if (pr?.state === 'OPEN') return pr;
    sleep(Math.min(POLL_MS, 2_000));
  }
  return hold('PR_NOT_FOUND', `만든 PR 을 찾지 못했다. gh pr list --head ${branch} 로 확인한 뒤 다시 부른다.`);
}

/* ----------------------------------------------------------------- merge */

/** merge 할 커밋을 하나로 정한다. 직접 push 한 head, 사용자가 확인한 head, 버전 파일만 바꾼 head 만 받는다. */
function pinHead(root, base, branch, pr, target, approvedHead) {
  const head = pr.headRefOid;
  if (approvedHead !== undefined && approvedHead !== head) hold('HEAD_CHANGED', `확인한 커밋(${approvedHead})이 PR head(${head})와 다르다.`);
  if (approvedHead === undefined && target.head && target.head !== head) {
    hold('HEAD_CHANGED', `PR head 가 만든 커밋(${target.head})에서 ${head} 로 바뀌었다. 변경을 확인한 뒤 --head ${head} 로 다시 부른다: ${pr.url}`);
  }
  const remoteHead = fetchBase(root, base);
  const fetched = git(['fetch', 'origin', `refs/heads/${branch}`], root);
  if (fetched.status !== 0) hold('REMOTE_UNVERIFIED', `${branch} 를 받아오지 못했다: ${fetched.stderr.trim()}`);
  if (approvedHead === undefined && !target.head) {
    const forkPoint = gitOut(['merge-base', remoteHead, head], root);
    const others = [...changedByCommits(root, remoteHead, head),
      ...editedBeyondVersion(root, forkPoint, target.version, (file) => showFile(root, head, file))];
    if (others.length) hold('HEAD_UNVERIFIED', `PR 에 버전 값이 아닌 변경이 있다: ${others.join(', ')}\n  변경을 확인한 뒤 --head ${head} 로 다시 부른다: ${pr.url}`);
  }
  if (versionAt(root, head) !== target.version) hold('VERSION_SOURCES', `PR head 의 버전 소스가 모두 ${target.version} 가 아니다: ${pr.url}`);
  return head;
}

function waitForChecks(root, pr) {
  const started = Date.now();
  const noCi = readSettingsFile(repoSettingsLocation(root).file).merge?.noCi;
  let announced = false;
  let passedRuns = null; // 직전 조회가 통과였을 때의 check 수
  let undecidedSince = started; // 0개·조회 실패가 이어지기 시작한 때
  for (;;) {
    const { summary, runs } = prCheckRuns(pr.number, { cwd: root });
    const gate = ciGate(summary, noCi);
    // 늦게 등록되는 check 가 있어, 통과가 같은 수로 두 번 이어져야 끝난 것으로 본다.
    if (gate === 'no-checks' || (gate === 'pass' && passedRuns === runs.length)) {
      console.log(`CHECKS=${gate}`);
      return;
    }
    if (summary === 'fail') hold('CHECKS_FAILED', `check 가 실패해 merge 하지 않았다: ${pr.url}`);
    passedRuns = gate === 'pass' ? runs.length : null;
    if (summary === 'pending' || gate === 'pass') undecidedSince = Date.now();
    if (summary === 'pending' && Date.now() - started >= CHECK_WAIT_MS) hold('CHECKS_PENDING', `check 가 아직 끝나지 않았다. 다시 부르면 이어서 기다린다: ${pr.url}`);
    if (Date.now() - undecidedSince >= CHECK_GRACE_MS) {
      if (summary === null) hold('CHECKS_UNVERIFIED', `check 결과를 조회하지 못해 merge 하지 않았다: ${pr.url}`);
      if (gate === 'ask') hold('CI_UNDECIDED', `check 가 0개이고 이 저장소에 CI 가 있는지 정해지지 않았다. issue-merge.mjs ci --set none|present 로 정한 뒤 다시 부른다: ${pr.url}`);
      hold('CHECKS_MISSING', `CI 가 있는 저장소인데 check 가 0개다. CI 가 돌지 않은 이유를 확인한다: ${pr.url}`);
    }
    if (!announced) console.log(`check 를 기다린다 — ${pr.url}`);
    announced = true;
    sleep(POLL_MS);
  }
}

function mergePr(root, pr, head) {
  const merged = run('gh', ['pr', 'merge', String(pr.number), '--squash', '--match-head-commit', head], { cwd: root });
  // 명령 결과가 아니라 PR 의 실제 상태로 판정한다. 시간 초과여도 merge 됐을 수 있고, 성공이어도 merge queue 에만 들어갔을 수 있다.
  const seen = viewPr(root, pr.number);
  if (seen.state === 'MERGED' && seen.headRefOid === head) {
    console.log(`✓ PR merge — ${pr.url}`);
    console.log(`MERGED_HEAD=${head}`);
    return;
  }
  if (merged.uncertain) hold('MERGE_UNCERTAIN', `merge 결과가 불확실하다. PR 상태를 확인한 뒤 다시 부른다: ${pr.url}`);
  hold('MERGE_FAILED', `PR 이 merge 되지 않았다(상태 ${seen.state}). ${merged.err || 'merge queue 를 쓰는 저장소면 merge 된 뒤 다시 부른다.'}\n  ${pr.url}`);
}

/** 로컬 기본 브랜치로 돌아와 origin 까지 fast-forward 한다. */
function syncBase(root, base, remoteHead) {
  requireClean(root);
  if (gitOut(['branch', '--show-current'], root) !== base) {
    const switched = git(['switch', base], root);
    if (switched.status !== 0) hold('BRANCH_SWITCH', `${base} 로 옮기지 못했다: ${switched.stderr.trim()}`);
  }
  git(['merge', '--ff-only', remoteHead], root);
  requireSynced(root, base, remoteHead);
}

/* ---------------------------------------------------------- 태그·릴리즈 */

function publish(root, base, version, remoteHead) {
  const tag = `v${version}`;
  const remote = remoteState(root, base, tag);
  if (!remote.tagChecked) hold('REMOTE_UNVERIFIED', `origin 의 태그를 확인하지 못했다: ${remote.reason}`);
  const commit = gitOut(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], root);
  if (!remote.tagExists && !commit) {
    cmdRelease(root, tag, {});
    return;
  }

  // 태그까지 만들고 끊겼다. 태그는 옮기지 않고 그 커밋으로 남은 일만 한다.
  if (!commit) hold('TAG_UNVERIFIED', `origin 의 태그 ${tag} 를 받아오지 못했다.`);
  if (git(['merge-base', '--is-ancestor', commit, remoteHead], root).status !== 0 || versionAt(root, commit) !== version) {
    hold('TAG_UNVERIFIED', `태그 ${tag} 가 origin/${base} 에 있는 ${version} 커밋을 가리키지 않는다(${commit.slice(0, 7)}). 덮어쓰지 않았다.`);
  }
  if (!remote.tagExists) {
    const pushed = git(['push', 'origin', `refs/tags/${tag}`], root);
    if (pushed.status !== 0) hold('TAG_PUSH_FAILED', `태그를 push 하지 못했다: ${pushed.stderr.trim()}`);
  }
  let url = findRelease(root, tag);
  if (url === null) {
    const previous = pickLatestTag(gitOut(['tag', '--list', '--merged', `${commit}^`], root).split('\n'))?.tag ?? null;
    const notes = renderNotes({ version: tag, previousTag: previous, commits: readCommits(root, previous, commit), slug: remoteSlug(root) });
    const released = createRelease(root, tag, stripAttribution(notes).text);
    if (released.code !== 0) hold(released.uncertain ? 'RELEASE_UNCERTAIN' : 'RELEASE_FAILED', `릴리즈를 만들지 못했다: ${released.err}\n  태그 ${tag} 는 그대로 두었다. 다시 부르면 릴리즈부터 잇는다.`);
    url = released.out.split('\n').filter(Boolean).pop() ?? '';
  }
  console.log(`✓ 릴리즈 — ${tag}`);
  console.log(`RELEASE_TAG=${tag}`);
  console.log(`RELEASE_URL=${url}`);
}

/* ----------------------------------------------------------- 브랜치 정리 */

/** merge 된 PR head 가 담은 커밋만 지운다. 그 밖의 커밋이 있으면 남기고 이유를 알린다. */
function cleanupBranch(root, version) {
  const base = baseBranch(root);
  const branch = `release/v${version}`;
  const report = (where, result) => console.log(`BRANCH_${where}=${result}`);
  const pr = findMergedPr(root, base, branch);
  if (!pr) {
    report('LOCAL', 'kept');
    report('REMOTE', 'kept');
    console.error(`! ${branch} 의 merge 된 PR 이 없어 브랜치를 지우지 않았다.`);
    return;
  }
  const head = pr.headRefOid;
  const local = gitOut(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root);
  if (!local) report('LOCAL', 'absent');
  else {
    const contained = local === head || git(['merge-base', '--is-ancestor', local, head], root).status === 0;
    const removed = contained ? git(['branch', '-D', branch], root) : null;
    report('LOCAL', removed?.status === 0 ? 'deleted' : 'kept');
    if (removed?.status !== 0) console.error(`! 로컬 ${branch} 를 남겼다: ${removed ? removed.stderr.trim() : 'merge 된 PR 에 없는 커밋이 있다'}`);
  }
  const remote = lsRemote(root, `refs/heads/${branch}`);
  if (remote === null) report('REMOTE', 'absent');
  else {
    const removed = remote === head
      ? git(['push', `--force-with-lease=refs/heads/${branch}:${head}`, 'origin', `:refs/heads/${branch}`], root) : null;
    report('REMOTE', removed?.status === 0 ? 'deleted' : 'kept');
    if (removed?.status !== 0) {
      console.error(`! origin 의 ${branch} 를 남겼다: ${removed ? removed.stderr.trim() : remote ? 'merge 된 PR head 와 다르다' : '원격을 확인하지 못했다'}`);
    }
  }
}

export function cmdCleanup(root, versionArg) {
  cleanupBranch(root, formatVersion(requireVersion(versionArg, 'vX.Y.Z')));
}

/* ------------------------------------------------------------- 후속 작업 */

/** 저장소 설정의 후속 작업과 승인 여부. 셸에서 실행되는 값이라 사용자 설정에서는 읽지 않는다. */
function readAfter(root) {
  const { file } = repoSettingsLocation(root);
  const sources = [{ source: 'repo', file, settings: readSettingsFile(file) }];
  const [commands, skills] = ['release.commands', 'release.skills'].map((key) => resolveSettingValue(key, { sources }).value ?? []);
  const hash = createHash('sha256').update(JSON.stringify({ commands, skills })).digest('hex');
  return { file, commands, skills, hash, empty: !commands.length && !skills.length, approved: readState(root, APPROVAL)?.hash === hash };
}

/** 승인은 원문의 해시에 걸리므로 가리지 않고 그대로 보여 준다. 일부를 가리면 보지 못한 명령을 승인하게 된다. */
function printAfter(after) {
  console.log(`릴리즈 후속 작업 (${after.file})`);
  for (const command of after.commands) console.log(`  명령  ${command}`);
  for (const skill of after.skills) console.log(`  스킬  ${skill}`);
  console.log(`AFTER_HASH=${after.hash}`);
  console.log(`AFTER_APPROVED=${after.approved ? 1 : 0}`);
}

/** 후속 작업을 실행하고 상태를 돌려준다. 스킬은 스크립트가 부를 수 없어 AFTER_SKILL= 로 에이전트에 넘긴다. */
function runAfter(root, version, after) {
  if (after.empty) return 'none';
  if (!after.approved) {
    printAfter(after);
    console.error('! 확인받지 않은 후속 작업이라 실행하지 않았다.');
    return 'needs-approval';
  }
  for (const [index, command] of after.commands.entries()) {
    console.log(`후속 명령 ${index + 1}/${after.commands.length}: ${redact(command)}`);
    const result = spawnSync(command, {
      cwd: root, shell: true, encoding: 'utf8', timeout: AFTER_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, SAMSARA_RELEASE_VERSION: version, SAMSARA_RELEASE_TAG: `v${version}` },
    });
    const output = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`.trim());
    // 명령 출력이 AFTER_* 결과 줄로 읽히지 않게 구분한다.
    if (output) console.log(output.replace(/^/gm, '  | '));
    if (result.status !== 0) {
      console.error(`! 후속 명령이 실패했다(${result.error?.code ?? result.signal ?? `exit ${result.status}`}): ${redact(command)}`);
      for (const rest of [...after.commands.slice(index + 1), ...after.skills]) console.log(`AFTER_NOT_RUN=${redact(rest)}`);
      return 'failed';
    }
  }
  for (const skill of after.skills) console.log(`AFTER_SKILL=${skill}`);
  return 'done';
}

export function cmdAfter(root, versionArg, options) {
  if (versionArg !== undefined && options.approve !== undefined) fail('--approve 와 버전을 함께 줄 수 없다. 먼저 승인한 뒤 버전을 주어 실행한다.', 2);
  const version = versionArg === undefined ? null : formatVersion(requireVersion(versionArg, 'vX.Y.Z'));
  const after = readAfter(root);
  if (options.approve !== undefined) {
    if (after.empty) fail('저장소 설정에 후속 작업이 없다.', 3);
    if (options.approve !== after.hash) fail('확인한 뒤 후속 작업이 바뀌었다. after 로 다시 확인한다.', 3);
    writeState(root, APPROVAL, { hash: after.hash, approvedAt: new Date().toISOString() });
    after.approved = true;
  }
  if (version === null) {
    if (after.empty) console.log('AFTER_STATUS=none');
    else printAfter(after);
    return;
  }
  requireGh();
  if (findRelease(root, `v${version}`) === null) fail(`릴리즈 v${version} 가 없다. 릴리즈한 뒤 실행한다.`, 3);
  const status = runAfter(root, version, after);
  console.log(`AFTER_STATUS=${status}`);
  if (status === 'failed' || status === 'needs-approval') process.exit(3);
}

/** 릴리즈는 이미 끝났다. 여기서 나는 어떤 오류도 릴리즈 실패로 만들지 않는다. */
function finishAfter(root, target, save) {
  if (target.afterStartedAt) {
    console.error(`! 후속 작업을 실행하던 중에 끊겼다. 두 번 실행하지 않도록 건너뛴다. 확인한 뒤 after v${target.version} 으로 실행한다.`);
    return 'uncertain';
  }
  try {
    const after = readAfter(root);
    if (after.approved && !after.empty) save({ afterStartedAt: new Date().toISOString() });
    return runAfter(root, target.version, after);
  } catch (error) {
    console.error(`! 후속 작업을 실행하지 못했다: ${redact(error.message)}`);
    return 'failed';
  }
}

/* -------------------------------------------------------------------- run */

export function cmdRun(root, level, options) {
  requireLevel(level);
  if (options.head !== undefined && !/^[0-9a-f]{40}$/.test(options.head)) fail('--head 는 40자리 커밋 해시다.', 2);
  const { until, source } = resolveFlowUntil(root, options.until);
  if (!until) fail('어디까지 진행할지 정하지 않았다. --until pr|merge|release 를 준다.', 2);
  if (flowReaches(until, 'release')) readAfter(root); // 잘못된 설정은 릴리즈하기 전에 알린다.
  requireGh();

  const base = baseBranch(root);
  let remoteHead = fetchBase(root, base);
  const target = resolveTarget(root, resolveCurrent(root), level, { until, remoteHead });
  const branch = `release/v${target.version}`;
  const save = (patch) => {
    Object.assign(target, patch);
    const { version, checkedCommit, head, pastPr, afterStartedAt } = target;
    writeState(root, RUN, { version, level, checkedCommit, head, pastPr, afterStartedAt });
  };
  console.log(`RUN_VERSION=${target.version}`);
  console.log(`RUN_UNTIL=${until}`);
  console.log(`RUN_SOURCE=${source}`);
  console.log(`RUN_RESUMED=${target.resumed ? 1 : 0}`);

  let stage = 'merge';
  const landed = versionAt(root, remoteHead);
  if (parseSemver(landed) && compareSemver(parseSemver(landed), parseSemver(target.version)) > 0) {
    hold('VERSION_DRIFT', `origin/${base} 는 이미 ${landed} 다. ${target.version} 로 내리지 않는다. ${base} 를 최신으로 맞춘 뒤 거기서 다시 부른다.`);
  }
  if (landed !== target.version) {
    requireNoOtherRelease(root, base, branch);
    let pr = findPr(root, base, branch);
    // 닫혔거나 merge 뒤 되돌려진 PR 은 끝난 시도다. 이번에 새로 시작한 실행이면 그 PR 을 기억해 두고 새 PR 을 만든다.
    if (pr && pr.state !== 'OPEN' && !target.recorded) target.pastPr = pr.number;
    if (pr && pr.state !== 'OPEN' && pr.number === target.pastPr) pr = null;
    if (pr && pr.state !== 'OPEN') {
      hold('PR_NOT_OPEN', `${branch} PR 이 ${pr.state} 인데 origin/${base} 의 버전이 ${target.version} 가 아니다: ${pr.url}\n  닫힌 PR 은 다시 열면 이어 간다. 새로 시작하려면 forget 으로 기록을 지운 뒤 다시 부른다.`);
    }
    save({});
    pr ??= openPr(root, base, branch, target, save);
    console.log(`RUN_PR=${pr.url}`);
    if (flowReaches(until, 'merge')) {
      const head = pinHead(root, base, branch, pr, target, options.head);
      save({ head });
      waitForChecks(root, pr);
      mergePr(root, pr, head);
      remoteHead = fetchBase(root, base);
      if (versionAt(root, remoteHead) !== target.version) hold('VERSION_SOURCES', `merge 했지만 origin/${base} 의 버전 소스가 모두 ${target.version} 가 아니다.`);
    } else stage = 'pr';
  } else save({});

  if (stage === 'merge') syncBase(root, base, remoteHead);
  if (stage === 'merge' && flowReaches(until, 'release')) {
    publish(root, base, target.version, remoteHead);
    stage = 'release';
    cleanupBranch(root, target.version);
    console.log(`AFTER_STATUS=${finishAfter(root, target, save)}`);
  }
  fs.rmSync(statePath(root, RUN), { force: true });
  console.log(`RUN_DONE=${stage}`);
}
