/**
 * issue-merge-wrapup.mjs — merge·close 뒤에 메인 체크아웃, Parent 이슈, 밖에서 merge 된 이슈를 실제 상태에 맞춘다(#619).
 *
 *   sync-base                                   메인 체크아웃의 기본 브랜치를 안전할 때만 최신화
 *   close-parents <닫은 n>... [--dry-run]        하위 이슈가 모두 닫혔고 남은 완료 기준이 없는 Parent 를 위로 올라가며 닫는다
 *   external-merged [<n>...]                    외부 merge 후 열린 이슈와 완료 라벨 불일치 목록. 아무것도 바꾸지 않는다
 *   external-merged --close <이슈 URL> <PR URL>...   사용자가 목록에서 확인한 이슈와 PR 만 다시 판정해 닫는다
 *   external-merged --repair-status <이슈 URL> <PR URL>...   확인받은 완료 이슈의 상태 라벨만 맞춘다
 *
 * `merge`·`close` 와 따로 실행하므로 여기서 실패해도 이미 끝난 결과는 그대로다.
 * 조회에 실패하면 닫지 않는다. JSON 은 stdout, 사람이 읽을 줄은 stderr 로 낸다.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { detectBase, inferIssue, relationMarkdown, syncBaseCheckout } from './issue-common.mjs';
import { listOperations } from './issue-journal.mjs';
import { withLocks } from './issue-lock.mjs';
import { readPr } from './issue-merge-guard.mjs';
import { hasCloseStatus, integrationFailure } from './issue-merge-scheduler.mjs';
import { PROTECTED, sweepTargets } from './issue-merge-sweep.mjs';
import { redact } from './issue-redact.mjs';
import { writeFlowRecord } from './issue-settings.mjs';
import { createTracker, gitHost, setTrackerStatus } from './issue-tracker.mjs';

const LIST_LIMIT = 500;
const LABEL = { 'label-mismatch': '상태 라벨 불일치', repaired: '라벨 보정', closed: '닫음', 'would-close': '닫을 예정', open: '열려 있음', kept: '남김', unverified: '확인 못 함', failed: '실패' };

const isClosed = (state) => String(state ?? '').toUpperCase() === 'CLOSED';
const repoOf = (url) => String(url ?? '').replace(/\/issues\/\d+$/, '').toLowerCase();

/** 결과를 내고, 닫지 못했거나 확인하지 못한 것이 있으면 끝까지 돈 뒤 exit 1 로 알린다. */
function report(result, empty) {
  const items = result.items.map((i) => ({ ...i, reasons: i.reasons.map((r) => redact(String(r))) }));
  console.log(JSON.stringify({ ...result, items }, null, 2));
  const cell = (text) => String(text).replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|');
  console.error(items.length ? [
    '| 이슈 | PR | 결과 | 내용 |', '| --- | --- | --- | --- |',
    ...items.map((i) => `| ${[
      `#${i.issue}${i.title ? ` ${i.title}` : ''}`, i.pr ? `#${i.pr.number}` : '-', LABEL[i.result], i.reasons.join(', ') || '-',
    ].map(cell).join(' | ')} |`),
  ].join('\n') : empty);
  for (const [key, flag] of [['closeArgs', '--close'], ['repairArgs', '--repair-status']]) {
    const lines = items.filter((i) => i[key]).map((i) => i[key].join(' '));
    if (lines.length) console.error(['', `확인받은 줄만 \`external-merged ${flag}\` 뒤에 그대로 붙인다.`, ...lines].join('\n'));
  }
  for (const w of result.warnings ?? []) console.error(`! ${w}`);
  if (items.some((i) => ['failed', 'unverified'].includes(i.result))) process.exitCode = 1;
}

/**
 * 이슈 lock 안에서 judge() 로 다시 판정하고, 닫아도 되면 status:close → 코멘트 → close 순서로 닫는다.
 * 이미 완료된 이슈의 보정은 상태 라벨만 맞추고 코멘트와 close 를 건너뛴다.
 */
function closeIssue(root, tracker, number, judge) {
  const failed = (reason) => ({ result: 'failed', reasons: [reason] });
  try {
    return withLocks([{ scope: 'issue', id: number }], () => {
      const verdict = judge();
      const repair = verdict.result === 'repairable';
      if (!repair && verdict.result !== 'closable') return verdict;
      // 라벨을 계산하는 바로 그 조회에서 종료 사유와 승인 대상을 확인한다.
      const labelTracker = repair ? {
        ...tracker,
        issueView(n) {
          const { issue } = tracker.issueLookup(n, { stateReason: true });
          if (issue?.url !== verdict.url || !isClosed(issue?.state) || issue.stateReason !== 'COMPLETED') {
            throw new Error('완료 상태나 이슈가 달라져 진행 라벨을 바꾸지 않음');
          }
          return issue;
        },
      } : tracker;
      const status = setTrackerStatus(labelTracker, number, 'close', { quiet: true });
      if (!status.ok) return failed(`status:close 전환 실패: ${status.err}`);
      if (repair) {
        const { issue } = tracker.issueLookup(number, { stateReason: true });
        if (issue?.url !== verdict.url || !isClosed(issue?.state) || issue.stateReason !== 'COMPLETED' || !hasCloseStatus(issue)) {
          return failed('완료 상태와 유일한 status:close 라벨을 확인하지 못함');
        }
        return { result: 'repaired', reasons: [] };
      }
      if (verdict.comment) {
        const error = commentOnce(tracker, number, verdict.comment);
        if (error) return failed(`이슈 코멘트 실패: ${error}`);
      }
      const r = tracker.issueClose(number);
      const after = tracker.issueView(number);
      if (!isClosed(after?.state)) return failed(r.ok ? '닫힌 것을 확인하지 못함' : `이슈 close 실패: ${r.err}`);
      writeFlowRecord(root, number, { until: null });
      if (tracker.provider === 'github' && !hasCloseStatus(after)) return failed('유일한 status:close 라벨을 확인하지 못함');
      return { result: 'closed', reasons: [] };
    }, { cwd: root, operation: 'issue-merge wrap-up' });
  } catch (error) {
    return failed(error.message);
  }
}

/** 앞선 실행이 코멘트만 달고 멈췄을 수 있어 같은 본문이 있으면 다시 달지 않는다. 실패하면 사유를 돌려준다. */
function commentOnce(tracker, number, body) {
  const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
  const comments = tracker.issueView(number)?.comments;
  if (!comments) return '기존 코멘트를 읽지 못함';
  if (comments.some((c) => squash(c.body) === squash(body))) return null;
  const dir = mkdtempSync(path.join(tmpdir(), 'issue-merge-comment-'));
  try {
    const file = path.join(dir, 'comment.md');
    writeFileSync(file, body);
    const r = tracker.issueComment(number, file);
    return r.ok ? null : r.err;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* -------------------------------------------------------------- sync-base */

export function cmdSyncBase(root) {
  let result;
  try {
    result = syncBaseCheckout({ root });
  } catch (error) {
    result = { ok: false, skipped: 'error', reason: redact(error.message) };
  }
  console.log(JSON.stringify(result, null, 2));
  const changed = result.unrestored?.length || result.restored === false;
  const notes = `${result.kept ? `. 실행 전 상태로 남긴 파일: ${result.kept.join(' ')}` : ''}${result.unrestored ? `. ${result.reason}` : ''}`;
  console.error(result.ok
    ? `메인 체크아웃의 기본 브랜치(${result.base})를 최신화했다. 받아온 커밋 ${result.received}개${notes}`
    : `${changed ? '메인 체크아웃을 최신화하지 못했고 원래 상태로 되돌리지도 못했다' : '메인 체크아웃을 바꾸지 않았다'}(${result.skipped}): ${result.reason}${result.dirtyPaths ? ` ${result.dirtyPaths.join(' ')}` : ''}`);
}

/* ---------------------------------------------------------- close-parents */

const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const CRITERIA = /(?:완료|인수|수용)\s*기준|acceptance\s+criteria|definition\s+of\s+done/i;
const LINKS = /^(?:선행|후행)\s*이슈$/;
const BOX = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)+\[([ xX])\](?:\s+(.*))?$/;
const OPEN_BOX = /(?:[-*+]|\d+[.)])\s+\[ \](?:\s|$)/;
/** `#12`, `[#12](…)`, `owner/repo#12`, 이슈 URL 로 시작하는 항목. */
const ISSUE_REF = /^\[?((?:[\w.-]+\/[\w.-]+)?#\d+\b|https?:\/\/[^\s)\]]+?\/issues\/\d+\b)/;

/** 링크를 풀고 refs 에 든 참조를 뺀 글. */
const withoutRefs = (text, refs) => String(text ?? '').replace(/\[([^\]]*)\]\(([^()\s]+)\)/g, '$1 $2')
  .split(/\s+/).filter((word) => word && !refs.includes(word.toLowerCase())).join(' ');

/**
 * 본문에 남은 완료 기준. 체크 안 된 항목은 어느 제목 아래에 있든 남은 것으로 본다. 제목으로 가르면 놓친 기준 때문에 Parent 를 잘못 닫는다.
 * 다만 완료 기준 제목 밖에서 이슈를 가리키는 항목은 선행·후행 이슈 목록이거나, 관계로 확인하는 하위 이슈(subIssues)의 참조와 제목만 있으면 뺀다.
 * `#11 결과를 운영에서 확인` 처럼 다른 글이 있으면 #11 이 닫혀도 끝났는지 알 수 없다.
 * 완료 기준 제목 아래에 체크박스가 없으면 끝났는지 알 수 없어 그 내용(하위 제목·코드 포함)을 남은 것으로 본다.
 */
export function openCriteria(body, subIssues = [], home = null) {
  const linked = new Map(subIssues.flatMap(({ number, url, title }) => {
    const repo = repoOf(url);
    const refs = [`${repo}/issues/${number}`, `${repo.split('/').slice(-2).join('/')}#${number}`, ...(repo === repoOf(home) ? [`#${number}`] : [])];
    return refs.map((ref) => [ref, { refs, title: withoutRefs(title, refs) }]);
  }));
  const onlySubIssue = (ref, text) => {
    const sub = linked.get(ref);
    return Boolean(sub) && ['', sub.title].includes(withoutRefs(text, sub.refs));
  };
  let links = false;
  // 하위 이슈의 참조와 제목만 있는 항목. 줄 첫 칸의 다음 항목이나 제목, 본문 끝이 바로 이어질 때만 뺀다.
  // 다른 줄이 이어지면 항목에 딸린 할 일인지 가르지 않고 남은 것으로 센다.
  let pending = [];
  // 주석이나 코드로 가려지거나 잘린 줄의 체크 안 된 항목과 완료 기준 제목. 닫히지 않은 `<!--` 나 코드 펜스면 화면에는 보일 수 있어 가려진 이유를 따지지 않고 남은 것으로 센다.
  const hidden = [];
  const raw = String(body ?? '').split(/\r?\n/);
  const parts = [{ criteria: false, title: '', open: [], plain: [], hasBox: false }];
  let criteriaLevel = Infinity;
  // relationMarkdown 은 줄 수를 유지하고 코드 줄을 비운다.
  for (const [i, line] of relationMarkdown(body).split(/\r?\n/).entries()) {
    const heading = HEADING.exec(line);
    const box = BOX.exec(line);
    const cut = line !== raw[i] && (OPEN_BOX.test(raw[i]) || (!heading && CRITERIA.test(HEADING.exec(raw[i])?.[2] ?? '')));
    if (cut) hidden.push(raw[i].trim());
    const nested = box && /^\s+[^\s>]/.test(raw[i]);
    if (raw[i].trim() && !nested) {
      if (!((heading || box) && /^[^\s><]/.test(raw[i]))) parts.at(-1).open.push(...pending);
      pending = [];
    }
    if (heading) {
      const level = heading[1].length;
      const named = CRITERIA.test(heading[2]);
      const nested = level > criteriaLevel;
      if (!nested) criteriaLevel = named ? level : Infinity;
      links = LINKS.test(heading[2]);
      parts.push({ criteria: criteriaLevel !== Infinity, title: nested ? heading[2] : heading[2].split(/[:：]\s*/)[1] ?? '', open: [], plain: [], hasBox: false });
      continue;
    }
    const part = parts.at(-1);
    if (box) {
      const text = box[2]?.trim() || '(내용 없음)';
      part.hasBox = true;
      const ref = !part.criteria && ISSUE_REF.exec(text)?.[1].toLowerCase();
      if (box[1] === ' ' && !cut && !(ref && links)) {
        if (ref && onlySubIssue(ref, text)) pending.push(text);
        else part.open.push(text);
      }
      continue;
    }
    const text = (line || raw[i]).trim();
    if (text && text !== '없음' && !/^(?:`{3,}|~{3,})/.test(text)) part.plain.push(text);
  }
  return [...new Set([...parts.flatMap((part) => {
    if (!part.criteria || part.hasBox) return part.open;
    return part.plain.length || !part.title ? part.plain : [part.title];
  }), ...hidden])];
}

/**
 * Journal 로 볼 때 여기서 닫으면 안 되는 사유. 없으면 null.
 * issue-merge 가 merge 한 뒤 통합 검증에 실패했거나 아직 닫지 않은 이슈는 `close` 로만 닫는다. pr 은 이번에 닫는 근거로 삼는 PR 이다.
 */
function closeBlock(root, issue, pr = null) {
  let journal;
  try {
    journal = listOperations(root);
  } catch (error) {
    return { result: 'unverified', reasons: [`Journal 을 읽지 못함: ${error.message}`] };
  }
  const ops = journal.map((x) => x.record).filter(Boolean);
  if (integrationFailure(ops, null, String(issue))) return { result: 'kept', reasons: ['통합 검증 실패 기록이 있음'] };
  // MERGE_UNCERTAIN 은 failed 로 남아도 서버에서 나중에 merge 됐을 수 있다.
  const merges = ops.filter((op) => op.operationType === 'pr-merge'
    && (!['failed', 'cancelled'].includes(op.status) || op.errorCode === 'MERGE_UNCERTAIN'));
  const lastMerge = merges.filter((op) => op.issueId === String(issue)).at(-1);
  const lastClose = ops.filter((op) => op.idempotencyKey === `issue-close:${issue}` && op.status === 'completed').at(-1);
  if ((lastMerge && !(lastClose?.startedAt >= lastMerge.startedAt)) || merges.some((op) => op.idempotencyKey.startsWith(`pr-merge:${pr}:`))) {
    return { result: 'kept', reasons: [`issue-merge 가 merge 한 PR. 통합 검증 통과 뒤 close --issue ${issue} --integration passed 로 복구한다`] };
  }
  return journal.some((x) => x.error)
    ? { result: 'unverified', reasons: ['Journal 에 읽지 못한 기록이 있어 통합 검증 실패 여부를 알 수 없음'] } : null;
}

/** Parent 를 지금 닫아도 되는지. closed 는 dry-run 에서 닫을 예정으로 판정한 이슈의 URL 이다. 실제 실행은 조회한 상태만 믿는다. */
function judgeParent(root, tracker, number, closed) {
  const unverified = (reason) => ({ result: 'unverified', reasons: [reason] });
  const { issue, error } = tracker.issueLookup(number);
  if (!issue) return unverified(`이슈를 조회하지 못함: ${error ?? '없는 이슈'}`);
  const about = { title: issue.title, url: issue.url };
  if (isClosed(issue.state)) return { ...about, result: 'closed', reasons: ['이미 닫혀 있음'] };
  const rel = tracker.issueRelations(number);
  if (!rel.relations) return { ...about, ...unverified(`하위 이슈를 조회하지 못함: ${rel.error ?? '관계 필드 없음'}`) };
  const { nodes, totalCount } = rel.relations.subIssues;
  if (totalCount > nodes.length) return { ...about, ...unverified(`하위 이슈 목록이 잘림(${nodes.length}/${totalCount})`) };
  const open = nodes.filter((s) => !isClosed(s.state) && !closed.has(s.url));
  const criteria = openCriteria(issue.body, nodes, issue.url);
  const reasons = [
    ...(open.length ? [`열린 하위 이슈: ${open.map((s) => (repoOf(s.url) === repoOf(issue.url) ? `#${s.number}` : s.url)).join(' ')}`] : []),
    ...(criteria.length ? [`체크되지 않은 완료 기준·할 일: ${criteria.join(' / ')}`] : []),
  ];
  if (reasons.length) return { ...about, result: 'kept', reasons };
  return { ...about, ...(closeBlock(root, number) ?? { result: 'closable', reasons }) };
}

export function cmdCloseParents(root, numbers, { dryRun = false } = {}) {
  const tracker = createTracker(root);
  const found = new Map();
  const closed = new Set();
  // 남긴 Parent 는 이 실행에서 다른 하위 이슈가 닫히면 다시 판정하고, 그 밖에는 한 번만 판정한다. 닫힌 Parent 만 위로 올라가므로 순환해도 끝난다.
  const settled = new Set();
  const queue = [...numbers];
  let supported = true;
  while (queue.length) {
    const child = queue.shift();
    const rel = tracker.issueRelations(child);
    if (rel.unsupported) {
      supported = false;
      break;
    }
    if (!rel.relations) {
      found.set(`child:${child}`, { issue: child, result: 'unverified', reasons: [`Parent 를 조회하지 못함: ${rel.error}`] });
      continue;
    }
    const { parent, url } = rel.relations;
    const key = parent?.url ?? parent?.number;
    if (!parent || settled.has(key)) continue;
    if (parent.url && url && repoOf(parent.url) !== repoOf(url)) {
      found.set(key, { issue: parent.number, url: parent.url, child, result: 'kept', reasons: [`다른 저장소의 Parent 라 닫지 않음: ${parent.url}`] });
      continue;
    }
    let verdict;
    const judge = () => {
      verdict = judgeParent(root, tracker, parent.number, closed);
      return verdict;
    };
    let outcome = dryRun ? judge() : closeIssue(root, tracker, parent.number, judge);
    if (outcome.result === 'closable') outcome = { result: 'would-close', reasons: [] };
    found.set(key, { issue: parent.number, title: verdict?.title, url: verdict?.url, child, result: outcome.result, reasons: outcome.reasons });
    if (outcome.result !== 'kept') settled.add(key);
    if (!['closed', 'would-close'].includes(outcome.result)) continue;
    if (dryRun) closed.add(verdict.url);
    queue.push(parent.number);
  }
  report({ dryRun, supported, items: [...found.values()] }, supported ? '확인할 Parent 가 없다.' : '이 트래커는 Parent 관계를 제공하지 않아 확인하지 않았다.');
}

/* -------------------------------------------------------- external-merged */

/** GitHub 이슈와 Jira 이슈(`/browse/<KEY>-<번호>`) 의 주소. */
const ISSUE_URL = /^https?:\/\/[^\s/]+\/(?:[^\s/]+\/[^\s/]+\/issues\/|(?:\S+\/)?browse\/[A-Za-z][A-Za-z0-9_]*-)([1-9]\d*)$/;
const PR_URL = /^https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/([1-9]\d*)$/;

/** `<이슈 URL> <PR URL>` 이 이어진 인자를 짝으로 묶는다. 저장소를 알 수 없는 번호나 짝이 맞지 않는 인자가 있으면 null 이다. */
export function parseConfirmed(args) {
  if (!args.length || args.length % 2) return null;
  const pairs = [];
  for (let i = 0; i < args.length; i += 2) {
    const [issueUrl, prUrl] = args.slice(i, i + 2);
    const [issue, pr] = [ISSUE_URL.exec(issueUrl), PR_URL.exec(prUrl)];
    if (!issue || !pr) return null;
    pairs.push({ issue: Number(issue[1]), issueUrl, pr: Number(pr[1]), prUrl });
  }
  return pairs;
}

/** 확인받은 이슈의 저장소에 고정한 트래커. 닫는 도중에 gh 기본 저장소나 설정이 바뀌어도 다른 저장소에 쓰지 않는다. */
function confirmedTracker(root, issueUrl) {
  const repo = /^https?:\/\/([^/]+\/[^/]+\/[^/]+)\/issues\/\d+$/.exec(issueUrl)?.[1];
  return createTracker(root, { repo });
}

/** 지정한 번호의 이슈. 목록은 한도에서 잘릴 수 있어 하나씩 조회하고, 읽지 못한 번호는 사유와 함께 돌려준다. */
function namedIssues(tracker, numbers) {
  const list = [];
  const unread = [];
  for (const number of new Set(numbers.map(Number))) {
    const { issue, error, notIssue } = tracker.issueLookup(number, { stateReason: true });
    if (issue?.number === number) {
      list.push(issue);
      continue;
    }
    const why = error ?? (notIssue ? '이슈가 아니라 PR' : issue ? `다른 이슈로 옮겨짐 ${issue.url}` : '없는 이슈');
    unread.push({ issue: number, pr: null, result: 'unverified', reasons: [`이슈를 조회하지 못함: ${why}`] });
  }
  return { list, unread };
}

/**
 * PR 이 MERGED 인 열린 이슈와 완료됐지만 상태 라벨이 어긋난 GitHub 이슈를 찾는다.
 * 워크트리가 남은 이슈는 sweepTargets 로, 워크트리가 이미 없는 이슈는 PR 목록으로 찾는다.
 * issues 를 주면 그 번호만 하나씩 조회한다. confirmedPr 는 PR 목록의 한도 밖에 있어도 함께 볼 PR 번호다.
 */
function externalMerges(root, tracker, issues, confirmedPr = null) {
  const listState = (state) => tracker.issueList({ state, limit: LIST_LIMIT, fields: 'number,title,url,labels,state,stateReason' });
  const { list, unread: unreadIssues } = issues ? namedIssues(tracker, issues) : { list: listState('open'), unread: [] };
  if (!list) throw new Error('열린 이슈 목록을 조회하지 못함');
  // 닫힌 이슈가 열린 이슈의 조회 한도를 잠식하지 않게 따로 읽는다.
  const closed = !issues && tracker.provider === 'github' ? listState('closed') : [];
  if (!closed) throw new Error('닫힌 이슈 목록을 조회하지 못함');
  const pulls = gitHost.overviewPulls(root, { limit: LIST_LIMIT });
  if (!pulls) throw new Error('PR 목록을 조회하지 못함');
  // 전체 목록은 한도에서 잘릴 수 있어 열린 PR 은 따로 본다. 이 목록도 다 보지 못했으면 닫을 후보로 내지 않는다.
  const openPulls = gitHost.overviewPulls(root, { limit: LIST_LIMIT, state: 'open' });
  const openUnknown = !openPulls ? '열린 PR 목록을 조회하지 못함'
    : openPulls.length >= LIST_LIMIT ? `열린 PR 이 많아 최근 ${LIST_LIMIT}개만 봄` : null;
  const warnings = [
    ...(!issues && list.length >= LIST_LIMIT ? [`열린 이슈가 많아 최근 ${LIST_LIMIT}개만 봤다.`] : []),
    ...(closed.length >= LIST_LIMIT ? [`닫힌 이슈가 많아 최근 ${LIST_LIMIT}개만 봤다.`] : []),
    ...(pulls.length >= LIST_LIMIT ? [`PR 이 많아 최근 ${LIST_LIMIT}개와 워크트리가 남은 것만 봤다.`] : []),
  ];
  const candidates = new Map([...list, ...closed].filter((i) => i.state === 'OPEN'
    || (tracker.provider === 'github' && isClosed(i.state) && i.stateReason === 'COMPLETED'
      && Array.isArray(i.labels) && !hasCloseStatus(i))).map((i) => [String(i.number), i]));
  const prs = new Map();
  const add = (issue, pr) => {
    if (candidates.has(issue)) prs.set(issue, new Map(prs.get(issue)).set(pr.number, pr));
  };
  const confirmed = confirmedPr && readPr(root, confirmedPr);
  // 보호 브랜치의 PR 은 닫을 근거로 쓰지 않지만, 열려 있으면 남은 작업으로 센다.
  for (const pr of [...pulls, ...(openPulls ?? []), ...(confirmed ? [confirmed] : [])]) {
    if (pr.state === 'OPEN' || !PROTECTED.test(pr.headRefName)) add(inferIssue(pr.headRefName), pr);
  }
  const unread = [];
  for (const target of sweepTargets(root, { issues: [...candidates.keys()] })) {
    if (target.pr) add(target.issue, { ...target.pr, headRefName: target.branch });
    else if (target.reason?.startsWith('PR 을 조회하지 못함')) unread.push(target);
  }

  const base = detectBase(root, 'origin', undefined, { persist: false });
  const unverified = (issue, reason) => ({
    issue: Number(issue), title: candidates.get(issue).title, url: candidates.get(issue).url, pr: null, result: 'unverified', reasons: [reason],
  });
  const items = [...unreadIssues, ...unread.map(({ issue, reason }) => unverified(issue, reason))];
  // 지정한 이슈의 PR 을 다 보지 못했으면 없다고 하지 않는다.
  const unseen = [
    ...(confirmedPr && !confirmed ? [`확인받은 PR #${confirmedPr} 을 조회하지 못함`] : []),
    ...(pulls.length >= LIST_LIMIT ? [`PR 이 많아 최근 ${LIST_LIMIT}개만 봄. 이 이슈의 merge 된 PR 이 있는지 알 수 없음`] : []),
  ];
  for (const issue of issues && unseen.length ? candidates.keys() : []) {
    if (unread.some((target) => target.issue === issue)) continue;
    if (![...(prs.get(issue)?.values() ?? [])].some((pr) => ['MERGED', 'OPEN'].includes(pr.state))) items.push(unverified(issue, unseen.join('. ')));
  }
  for (const [issue, found] of prs) {
    // 읽지 못한 PR 이 아직 열려 있을 수 있어 다른 PR 이 merge 됐어도 닫을 후보로 내지 않는다.
    if (unread.some((target) => target.issue === issue)) continue;
    const all = [...found.values()].sort((a, b) => b.number - a.number);
    const merged = all.find((pr) => pr.state === 'MERGED');
    if (!merged) continue;
    const { title, url, state, stateReason } = candidates.get(issue);
    const item = { issue: Number(issue), title, url, pr: { number: merged.number, url: merged.url }, mergeCommit: null, base };
    const working = all.find((pr) => pr.state === 'OPEN');
    const live = readPr(root, merged.number);
    const blocked = closeBlock(root, issue, merged.number);
    const settle = (result, ...reasons) => items.push({ ...item, mergeCommit: live?.mergeCommit?.oid ?? null, result, reasons,
      ...(result === 'open' ? { closeArgs: [url, merged.url] } : {}),
      ...(result === 'label-mismatch' ? { repairArgs: [url, merged.url] } : {}) });
    if (!live || live.state !== 'MERGED' || !live.mergeCommit?.oid) settle('unverified', 'merge 커밋을 확인하지 못함');
    else if (live.number !== merged.number || live.url !== merged.url || live.headRefName !== merged.headRefName) settle('unverified', 'PR 정보가 달라짐');
    else if (live.baseRefName !== base) settle('kept', `기본 브랜치가 아닌 ${live.baseRefName} 에 merge 됨`);
    else if (working) settle('kept', `열린 PR #${working.number} 이 있음`);
    else if (blocked) settle(blocked.result, ...blocked.reasons);
    else if (openUnknown) settle('unverified', `${openUnknown}. 이 이슈의 열린 PR 이 있는지 알 수 없음`);
    else if (!parseConfirmed([url, merged.url])) settle('unverified', '이슈나 PR 의 URL 을 확인하지 못함');
    else if (isClosed(state)) settle('label-mismatch', '완료로 닫혔으나 status:close 가 유일한 상태 라벨이 아님');
    else settle('open', ...(stateReason === 'REOPENED' ? ['다시 연 이슈. merge 뒤 남은 작업이 있는지 확인'] : []));
  }
  return { items: items.sort((a, b) => a.issue - b.issue), warnings };
}

const externalComment = ({ pr, mergeCommit, base }) => `PR #${pr.number}${pr.url ? ` (${pr.url})` : ''} 이 \`${base}\` 에 merge 됐습니다. merge 커밋은 ${mergeCommit} 입니다.

이 PR 은 issue-merge 밖에서 merge 돼 issue-merge 의 통합 검증을 거치지 않았습니다. 확인을 받아 이슈 상태만 맞춥니다.
`;

/** pairs(parseConfirmed 결과)가 있으면 해당 쌍만 닫거나 라벨을 보정한다. 목록을 보여 준 뒤 상태나 저장소가 바뀌었으면 닫지 않는다. */
export function cmdExternalMerged(root, { issues = null, pairs = null, repairStatus = false }) {
  if (!pairs) {
    let found;
    try {
      found = externalMerges(root, createTracker(root), issues);
    } catch (error) {
      console.error(`✗ ${redact(error.message)}`);
      process.exit(1);
    }
    report(found, '외부 merge 뒤 닫거나 상태 라벨을 보정할 이슈가 없다.');
    return;
  }
  const items = pairs.map(({ issue, issueUrl, pr, prUrl }) => {
    let item = { issue, url: issueUrl, pr: { number: pr, url: prUrl } };
    const kept = (reason) => ({ result: 'kept', reasons: [reason] });
    const tracker = confirmedTracker(root, issueUrl);
    const outcome = closeIssue(root, tracker, issue, () => {
      // 지금 설정이 가리키는 트래커에서도 같은 이슈인지 본 뒤, 쓰기에 쓸 트래커로 판정한다.
      const current = createTracker(root).issueLookup(issue);
      if (current.error) return { result: 'unverified', reasons: [`이슈를 조회하지 못함: ${current.error}`] };
      if (current.issue?.url !== issueUrl) return kept(`확인받은 이슈와 다름. 지금은 ${current.issue?.url ?? '그 번호의 이슈가 없음'}`);
      const now = externalMerges(root, tracker, [String(issue)], pr).items[0];
      if (!now) return kept('대상 상태가 아니거나 merge 된 PR 이 없음');
      if (now.url && now.url !== issueUrl) return kept(`확인받은 이슈와 다름. 지금은 ${now.url}`);
      if (now.pr && now.pr.url !== prUrl) return kept(`확인받은 PR 과 다름. 지금은 PR #${now.pr.number} ${now.pr.url}`);
      const { closeArgs, repairArgs, ...judged } = now;
      item = judged;
      if (now.result === 'label-mismatch') return repairStatus ? { result: 'repairable', url: issueUrl } : kept('이미 닫힌 이슈라 닫지 않음');
      if (now.result === 'open') return repairStatus ? kept('열린 이슈라 라벨을 보정하지 않음') : { result: 'closable', comment: externalComment(now) };
      return now;
    });
    return { ...item, result: outcome.result, reasons: outcome.reasons };
  });
  report({ items }, '');
}
