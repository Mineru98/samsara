// !!! SHARED MODULE — edit tools/shared/issue-tracker.mjs only !!!
// rebuild: node scripts/build-shared-modules.mjs
// verify : sh scripts/check-shared.sh
/**
 * issue-tracker.mjs — issue-create / issue-start / issue-end / issue-merge 공용 프로바이더 계층.
 *
 * 원본은 tools/shared/issue-tracker.mjs 하나다. 각 스킬의 scripts/ 사본은 scripts/build-shared-modules.mjs 가 만든다.
 * 사본을 직접 고치지 말고 원본을 고친 뒤 빌드를 다시 돌려라.
 *
 * ## 왜 축이 둘인가
 *
 * 이슈를 어디에 두느냐(tracker) 와 PR 을 어디에 올리느냐(gitHost) 는 다른 문제다.
 * Jira 로 이슈를 관리하는 팀도 코드는 GitHub 에 둔다. Jira 에는 PR 이라는 개념 자체가 없다.
 * 그래서 하나로 묶지 않는다.
 *
 *   tracker   이슈 생성·조회·검색·코멘트·라벨·종료   github | jira   (설정으로 분기)
 *   gitHost   PR 목록·체크·머지, 저장소 메타          gh 고정         (분기 없음)
 *
 * 이 모듈 밖에서는 `gh` 를 직접 부르지 않는다. 분기가 없는 gitHost 도 여기로 모은다.
 *
 * ## Jira 어댑터의 선택
 *
 * Jira REST v3 는 본문을 ADF(Atlassian Document Format) JSON 문서 트리로 받는다.
 * 이 모듈은 스킬 리포트에서 쓰는 제목·문단·목록·코드 펜스·링크를 의존성 없이 ADF로
 * 바꾸고, 응답 ADF는 사람이 읽을 수 있는 Markdown 텍스트로 되돌린다.
 *
 * 의존성 없음. Node 18+, curl.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  git, run, fail, detectBase, listEvidence, isImageEvidence, evidenceRel, repoSlugFromRemote, readIssueSettings,
  resolveSetting, warnRepoOnlyKeys,
  isStatusLabel, resolveStatus, STATUS_LABELS, isPullRequestUrl, parseIssueNumber,
} from './issue-common.mjs';
import { codeIdentity, jiraTrackerId } from './issue-gate-contract.mjs';
import { curlConfig } from './issue-media.mjs';
import { redact } from './issue-redact.mjs';

const JIRA_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d{1,6}$/;

/* ------------------------------------------------------------------ 설정 */

/**
 * provider.type 은 resolveSetting 순서(저장소 → 사용자 → 기본값 github)로 읽는다. 허용되지 않는 값이면
 * SettingsError 로 멈춘다. 다른 트래커에 쓰는 것보다 낫다. 하위 설정(github·jira)은 사용자 설정에서 읽는다.
 */
export function resolveProviderConfig(settings, { root, projectFile, persist = true } = {}) {
  if (!settings) warnRepoOnlyKeys(root, 'provider', ['github', 'jira'], projectFile);
  const raw = (settings ?? readIssueSettings({ persist })).provider ?? {};
  return { type: resolveSetting('provider.type', { root, projectFile, settings }).value, github: raw.github ?? {}, jira: raw.jira ?? {} };
}

export function providerType(settings, opts) {
  return resolveProviderConfig(settings, opts).type;
}

/* ------------------------------------------------------------------ gitHost */

function ghJson(args, opts = {}) {
  return jsonOut(run('gh', args, opts));
}

function jsonOut(r) {
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

/**
 * GitHub 가 GraphQL 요청(gh issue view·edit·comment)을 rate limit 으로 거부했다. 동시 배치에서 잔량이 남아도 큰 쿼리가 거부된다(#504).
 * 오류 문구로는 원격 쓰기가 안 됐다고 단정할 수 없다. 라벨처럼 반복해도 같은 결과인 쓰기만 REST 로 다시 보낸다.
 */
const graphqlRejected = (r) => r.code !== 0 && /API rate limit (already )?exceeded|secondary rate limit/i.test(r.err ?? '');

function githubRequests(root, repo) {
  const opts = { cwd: root };
  const repoArgs = (args) => (repo ? [...args, '--repo', repo] : args);
  let target;
  const restTarget = () => {
    if (target !== undefined) return target;
    const t = issueRepoTarget(root, repo);
    const host = t?.host ? ['--hostname', t.host] : [];
    const found = t && ghJson(['api', ...host, `repos/${t.nwo}`], opts);
    target = found && String(found.full_name).toLowerCase() === t.nwo.toLowerCase()
      ? { host, repo: t.host ? `${t.host}/${t.nwo}` : t.nwo, path: `repos/${t.nwo}` } : null;
    return target;
  };
  const restGet = (t, endpoint, ...extra) => run('gh', ['api', ...t.host, `${t.path}/${endpoint}`, ...extra], opts);
  const ghOrRest = (args, viaRest, viaGh = (r) => r) => {
    const r = run('gh', repoArgs(args), opts);
    if (!graphqlRejected(r)) return viaGh(r);
    const t = restTarget();
    return t ? viaRest(t) : viaGh({ code: r.code, err: `${r.err}\nREST 대체 대상(gh 와 같은 호스트·저장소)을 확인하지 못해 보내지 않음` });
  };
  return { opts, repoArgs, restTarget, restGet, ghOrRest };
}

function listResult(r, valid) {
  if (r.code !== 0) return { error: r.err || `exit ${r.code}` };
  let items;
  try {
    items = JSON.parse(r.out);
  } catch {
    return { error: '출력이 JSON 이 아님' };
  }
  if (!Array.isArray(items) || (valid && !items.every((item) => item && typeof item === 'object' && valid(item)))) {
    return { error: '응답이 예상한 모양이 아님' };
  }
  return { items };
}

function restList(get, endpoint, limit, convert, { excludePulls = false } = {}) {
  const items = [];
  const seen = new Set();
  for (let page = 1; items.length < limit; page += 1) {
    const result = listResult(get(`${endpoint}?state=all&sort=created&direction=desc&per_page=100&page=${page}`));
    if (result.error) return { error: `REST ${endpoint} page ${page}: ${result.error}` };
    for (const row of result.items) {
      if (!Number.isSafeInteger(row?.number) || row.number < 1) return { error: `REST ${endpoint} page ${page}: 응답에 번호가 없음` };
      if (seen.has(row.number)) return { error: `REST ${endpoint} page ${page}: 중복 번호 #${row.number}` };
      seen.add(row.number);
      if (excludePulls && Object.hasOwn(row, 'pull_request')) continue;
      const item = convert(row);
      if (!item) return { error: `REST ${endpoint} page ${page}: 응답이 예상한 모양이 아님` };
      items.push(item);
      if (items.length === limit) return { items };
    }
    if (result.items.length < 100) break;
  }
  return { items };
}

const issueState = (state) => state === 'open' ? 'OPEN' : state === 'closed' ? 'CLOSED' : null;
const validOverviewPr = (pr) => Number.isSafeInteger(pr.number) && pr.number > 0 && ['OPEN', 'CLOSED', 'MERGED'].includes(pr.state)
  && (typeof pr.url === 'string' || pr.url === null) && typeof pr.isDraft === 'boolean' && typeof pr.headRefName === 'string';
const namedLabels = (labels) => Array.isArray(labels) && labels.every((label) => typeof label?.name === 'string');
const labelNames = (labels) => labels.map(({ name }) => ({ name }));

/**
 * gh issue 가 고르는 저장소의 [HOST/]OWNER/REPO. -R 값, GH_REPO, gh 기본 저장소 remote(gh-resolved=base, 없으면 하나뿐인 remote) 순이다.
 * 정할 수 없으면 null 이다. HOST 가 없는 OWNER/REPO 는 -R 과 gh api 가 같은 기본 호스트로 보낸다.
 */
function issueRepoTarget(root, repo) {
  const spec = repo || process.env.GH_REPO || remoteRepoSpec(root);
  const m = /^(?:([^/\s]+)\/)?([^/\s]+)\/([^/\s]+)$/.exec(spec ?? '');
  return m ? { host: m[1] ?? null, nwo: `${m[2]}/${m[3]}` } : null;
}

function remoteRepoSpec(root) {
  const cwd = { cwd: root };
  const resolved = git(['config', '--get-regexp', '^remote\\..*\\.gh-resolved$'], cwd).out.split('\n').filter(Boolean);
  const remotes = resolved.length
    ? resolved.filter((l) => l.endsWith(' base')).map((l) => l.replace(/^remote\.(.*)\.gh-resolved base$/, '$1'))
    : git(['remote'], cwd).out.split('\n').filter(Boolean);
  if (remotes.length !== 1) return null;
  const url = git(['remote', 'get-url', remotes[0]], cwd).out;
  const m = /^(?:[a-z][a-z+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}/${m[3]}` : null;
}

/** 같은 보호를 두 출처에서 읽었을 때. 하나라도 켜져 있으면 enabled, 둘 다 없음이 확인돼야 none 이다. */
const anyEnabled = (...states) => {
  if (states.includes('enabled')) return 'enabled';
  return states.every((s) => s === 'none') ? 'none' : 'unknown';
};

/**
 * gh auth status 실패를 원인별로 가른다. null | 'NOT_INSTALLED' | 'TIMEOUT' | 'QUERY_FAILED' | 'AUTH_FAILED'
 * gh 는 연결이 안 돼도 "token is invalid" 라고 말한다. 그래서 인증 없이도 답하는 rate_limit 을
 * 한 번 더 물어 401·로그인 안내가 확인될 때만 AUTH_FAILED 로 본다. 나머지는 조회 실패다.
 */
function ghAuthError(r) {
  if (r.code === 0) return null;
  if (r.missing) return 'NOT_INSTALLED';
  if (r.timedOut || /Timeout trying to log in/i.test(r.err)) return 'TIMEOUT';
  const probe = run('gh', ['api', 'rate_limit']);
  if (probe.timedOut) return 'TIMEOUT';
  if (probe.code === 0 || /HTTP 40[13]|Bad credentials|gh auth login/i.test(`${probe.err}\n${probe.out}`)) return 'AUTH_FAILED';
  return 'QUERY_FAILED';
}

const GH_AUTH_HINT = {
  NOT_INSTALLED: 'gh-setup 스킬로 설치·로그인을 끝낸다.',
  AUTH_FAILED: 'gh-setup 스킬로 설치·로그인을 끝낸다.',
  TIMEOUT: '네트워크와 gh 상태를 확인한 뒤 다시 실행한다.',
  QUERY_FAILED: '네트워크와 gh 상태를 확인한 뒤 다시 실행한다.',
};

/**
 * PR 과 저장소 메타. 트래커가 Jira 여도 코드 호스트는 GitHub 이므로 분기하지 않는다.
 */
export const gitHost = {
  name: 'github',

  overviewPulls(root, { repo, limit }) {
    const { ghOrRest, restGet } = githubRequests(root, repo);
    const fields = 'number,state,url,isDraft,headRefName';
    const result = ghOrRest(['pr', 'list', '--state', 'all', '--limit', String(limit), '--json', fields],
      (t) => restList((...args) => restGet(t, ...args), 'pulls', limit, (row) => {
        let state = issueState(row.state);
        if (state === 'CLOSED' && row.merged_at !== null) {
          if (typeof row.merged_at !== 'string' || !row.merged_at) return null;
          state = 'MERGED';
        }
        const pr = { number: row.number, state, url: row.html_url, isDraft: row.draft, headRefName: row.head?.ref };
        return validOverviewPr(pr) ? pr : null;
      }),
      (r) => listResult(r, validOverviewPr));
    return result.items ?? null;
  },

  prStatusRollup(root, number, { repo } = {}) {
    const { repoArgs, opts } = githubRequests(root, repo);
    return ghJson(repoArgs(['pr', 'view', String(number), '--json', 'statusCheckRollup']), opts)?.statusCheckRollup;
  },

  issueStates(root) {
    const limit = 500;
    const { ghOrRest, restGet } = githubRequests(root);
    return ghOrRest(['issue', 'list', '--state', 'all', '--limit', String(limit), '--json', 'number,state,labels'],
      (t) => restList((...args) => restGet(t, ...args), 'issues', limit, (row) => {
        const state = issueState(row.state);
        return state && namedLabels(row.labels) ? { number: row.number, state, labels: labelNames(row.labels) } : null;
      }, { excludePulls: true }),
      (r) => listResult(r, (issue) => namedLabels(issue.labels)));
  },

  auth() {
    const r = run('gh', ['auth', 'status']);
    return { ok: r.code === 0, error: ghAuthError(r), detail: r.code === 0 ? redact(r.err || r.out) : r.err || null };
  },

  /** owner/name + private 여부. gh 실패 시 origin URL 파싱으로 낮춰 잡는다. */
  repoInfo(root) {
    const opts = root ? { cwd: root } : {};
    const j = ghJson(['repo', 'view', '--json', 'nameWithOwner,isPrivate,defaultBranchRef'], opts);
    if (j) return j;
    return repoSlugFromRemote(root);
  },

  duplicateStart(root, number, remote, current, trackerId) {
    const duplicate = (detail) => ({ code: 'DUPLICATE_START_HOLD', detail });
    const unverified = (detail) => ({ code: 'UNVERIFIED', detail });
    const url = git(['config', '--get', `remote.${remote}.url`], { cwd: root });
    const heads = git(['ls-remote', '--heads', remote], { cwd: root });
    if (heads.code !== 0) return unverified('원격 브랜치 조회 실패');
    const matchesBranch = (name) => name && name !== `evidence/issue-${number}` && name !== `issue-mirror/${number}`
      && Number(name.match(/(?:^|[/_])(?:issue-)?(\d{1,6})(?=$|[-_/])/)?.[1]) === Number(number);
    const branches = heads.out.split('\n').map((line) => line.split('\trefs/heads/')[1]);
    const other = branches.find((branch) => branch !== current && matchesBranch(branch));
    if (other) return duplicate(`원격 브랜치 ${other}`);
    const identity = codeIdentity(url.out);
    if (!identity) return unverified('PR 저장소 확인 실패');
    const web = (id) => new URL(id.includes('://') ? id : `https://${id}`);
    const repository = web(identity);
    const { pathname } = repository;
    const host = /^(?:ssh|git):\/\//i.test(url.out.trim()) ? repository.hostname : repository.host;
    const localRef = new RegExp(`(?<![\\w./-])(?:#|GH-)${number}\\b`);
    const jira = trackerId?.startsWith('jira:') && web(trackerId.slice(5));
    const github = trackerId?.startsWith('github:') && web(trackerId.slice(7));
    const jiraKey = jira && `${jira.pathname.split('/').pop()}-${number}`;
    const issuePath = github ? `${github.pathname}/issues/${number}` : jira && `${jira.pathname.slice(0, jira.pathname.lastIndexOf('/'))}/browse/${jiraKey}`;
    const qualifiedRef = new RegExp(`(?<![\\w./-])([\\w.-]+/[\\w.-]+)#${number}\\b`, 'gi');
    const matchesText = (text) => {
      let linked = false;
      const plain = text.replace(/\[[^\]\n]*\]\((https?:\/\/[^)\s]+)\)/gi, ' $1 ')
        .replace(/(?<![\w./-])(\*{1,2}|_{1,2})(?!\s)(.+?)(?<!\s)\1(?![\w/#-])/g, '$2')
        .replace(/https?:\/\/[^\s<>\])]+/gi, (value) => {
          const address = value.replace(/[.,;:!?]+$/, '');
          if (URL.canParse(address)) {
            const link = new URL(address);
            if (link.host === (github || jira)?.host && link.pathname.replace(/\/$/, '').toLowerCase() === issuePath.toLowerCase()) linked = true;
          }
          return ' ';
        });
      return linked || (jiraKey && new RegExp(`\\b${jiraKey}\\b`, 'i').test(plain))
        || (github && github.host === host && [...plain.matchAll(qualifiedRef)].some(([, slug]) => `/${slug}`.toLowerCase() === github.pathname.toLowerCase()))
        || (github?.host === host && github.pathname.toLowerCase() === pathname.toLowerCase() && localRef.test(plain));
    };
    for (let page = 1; ; page++) {
      const pulls = run('gh', ['api', '--hostname', host, `repos${pathname}/pulls?state=open&per_page=100&page=${page}`,
        '--jq', '.[] | [.number, .head.ref, .title, .body] | @json'], { cwd: root });
      if (pulls.code !== 0) return unverified('열린 PR 조회 실패');
      const lines = pulls.out.split('\n').filter(Boolean);
      for (const line of lines) {
        const [pr, branch, title, body] = JSON.parse(line);
        if (matchesBranch(branch) || matchesText(title || '') || matchesText(body || '')) return duplicate(`열린 PR #${pr}`);
      }
      if (lines.length < 100) {
        if ((!lines.length && page === 1) || github?.host !== host) return null;
        break;
      }
    }
    const [owner, repo] = github.pathname.slice(1).split('/');
    const query = `query($owner:String!,$repo:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$repo){issue(number:$number){closedByPullRequestsReferences(first:100,after:$endCursor){nodes{number repository{nameWithOwner}} pageInfo{hasNextPage endCursor}}}}}`;
    const linked = run('gh', ['api', '--hostname', host, 'graphql', '--paginate', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`, '--jq', `.data.repository.issue.closedByPullRequestsReferences.nodes[] | select((.repository.nameWithOwner | ascii_downcase) == ${JSON.stringify(pathname.slice(1).toLowerCase())}) | .number`], { cwd: root });
    if (linked.code !== 0) return unverified('연결된 PR 조회 실패');
    return linked.out.trim() ? duplicate(`열린 PR #${linked.out.trim().split('\n')[0]}`) : null;
  },

  /** 브랜치의 PR. { pr: PR | null(없음), error: null | 'TIMEOUT' | 'QUERY_FAILED' }. 조회 실패를 "PR 없음"과 섞지 않는다. */
  prLookup(branch, { state = 'all', ...opts } = {}) {
    const r = run('gh', ['pr', 'list', '--head', branch, '--state', state, '--json', 'number,state,url,isDraft,mergeable'], opts);
    if (r.code !== 0) return { pr: null, error: r.timedOut ? 'TIMEOUT' : 'QUERY_FAILED' };
    let list;
    try {
      list = JSON.parse(r.out);
    } catch {
      return { pr: null, error: 'QUERY_FAILED' };
    }
    if (!Array.isArray(list) || (list.length && !Number.isInteger(list[0]?.number))) return { pr: null, error: 'QUERY_FAILED' };
    return { pr: list[0] ?? null, error: null };
  },

  prForBranch(branch, opts) {
    return this.prLookup(branch, opts).pr;
  },

  /** 'pass' | 'fail' | 'pending' | 'none' | null(조회 실패) */
  prChecks(number, opts = {}) {
    return this.prCheckRuns(number, opts).summary;
  },

  /** prChecks 의 요약과 그 근거가 된 check 목록. 목록은 승인 레코드의 checks digest 에 쓴다. 조회 실패면 runs 가 null 이다. */
  prCheckRuns(number, opts = {}) {
    const r = run('gh', ['pr', 'checks', String(number), '--json', 'name,bucket'], opts);
    // gh 는 check 0개도 exit 1 로 알린다. 그 밖의 실패는 조회 실패라 "0개" 와 섞지 않는다.
    if (r.code !== 0) return /no checks reported/.test(r.err) ? { summary: 'none', runs: [] } : { summary: null, runs: null };
    let runs;
    try {
      runs = JSON.parse(r.out).map((c) => ({ name: c.name ?? null, bucket: c.bucket }));
    } catch {
      return { summary: null, runs: null };
    }
    // bucket 은 gh 가 state(TIMED_OUT·CANCELLED 등)를 pass/fail/pending/skipping/cancel 로 묶은 값이다.
    const buckets = runs.map((c) => c.bucket);
    if (buckets.some((b) => b === 'fail' || b === 'cancel')) return { summary: 'fail', runs };
    if (buckets.some((b) => b === 'pending')) return { summary: 'pending', runs };
    if (!buckets.every((b) => b === 'pass' || b === 'skipping')) return { summary: null, runs: null };
    return { summary: buckets.length ? 'pass' : 'none', runs };
  },

  /** matchHead 를 주면 그 커밋이 PR head 일 때만 merge 된다. 다르면 gh 가 거부한다. */
  prMerge(number, method = 'squash', opts = {}) {
    const { matchHead, ...runOpts } = opts;
    const args = ['pr', 'merge', String(number), `--${method}`];
    if (matchHead) args.push('--match-head-commit', matchHead);
    const r = run('gh', args, runOpts);
    return { ok: r.code === 0, uncertain: Boolean(r.uncertain), out: r.out, err: r.err };
  },

  /**
   * base 브랜치의 서버 측 보호(설계 19.6·19.7). 항목마다 'enabled' | 'none' | 'unknown'(조회 실패). 설정은 바꾸지 않는다.
   * classic protection 의 strict 는 관리자 권한이 있어야 읽힌다. 읽지 못하면 unknown 이다.
   */
  mergeGovernance(branch, opts = {}) {
    const api = (args) => {
      const r = run('gh', ['api', ...args], opts);
      if (r.code !== 0) return { ok: false, err: redact(r.err || r.out) };
      try {
        return { ok: true, body: JSON.parse(r.out) };
      } catch {
        return { ok: false, err: 'JSON 이 아님' };
      }
    };
    const flag = (value) => (value ? 'enabled' : 'none');
    const ref = encodeURIComponent(branch);

    const info = api([`repos/{owner}/{repo}/branches/${ref}`]);
    const branchProtection = info.ok && typeof info.body?.protected === 'boolean' ? flag(info.body.protected) : 'unknown';
    let classicStrict = branchProtection === 'none' ? 'none' : 'unknown';
    if (branchProtection === 'enabled') {
      const checks = api([`repos/{owner}/{repo}/branches/${ref}/protection/required_status_checks`]);
      if (checks.ok) classicStrict = flag(checks.body?.strict === true);
      else if (/required status checks not enabled/i.test(checks.err)) classicStrict = 'none';
    }

    const rules = api([`repos/{owner}/{repo}/rules/branches/${ref}`]);
    const ruleList = rules.ok && Array.isArray(rules.body) ? rules.body : null;
    const hasRule = (test) => (ruleList ? flag(ruleList.some(test)) : 'unknown');

    const query = 'query($owner:String!,$name:String!,$branch:String){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){id}}}';
    const graph = api(['graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `branch=${branch}`, '-f', `query=${query}`]);
    const repository = graph.ok && !graph.body?.errors ? graph.body?.data?.repository : undefined;
    const queueField = repository && 'mergeQueue' in repository ? flag(repository.mergeQueue) : 'unknown';

    return {
      branchProtection,
      rulesets: ruleList ? flag(ruleList.length > 0) : 'unknown',
      requiredUpToDate: anyEnabled(classicStrict, hasRule((r) => r.type === 'required_status_checks'
        && r.parameters?.strict_required_status_checks_policy === true)),
      mergeQueue: anyEnabled(queueField, hasRule((r) => r.type === 'merge_queue')),
    };
  },

  /** PR 이 merge queue 에 들어 있는지. gh pr view --json 에는 이 필드가 없어 GraphQL 로 읽는다. 조회 실패는 null. */
  prInMergeQueue(number, opts = {}) {
    const query = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){isInMergeQueue}}}';
    const r = run('gh', ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${query}`], opts);
    if (r.code !== 0) return null;
    try {
      const value = JSON.parse(r.out)?.data?.repository?.pullRequest?.isInMergeQueue;
      return typeof value === 'boolean' ? value : null;
    } catch {
      return null;
    }
  },

  hasPrHistory(opts = {}) {
    const r = run('gh', ['pr', 'list', '--state', 'all', '--limit', '1', '--json', 'number'], opts);
    return r.code === 0 && r.out.trim() !== '[]';
  },

  /** gh-attach 확장(sudosubin/gh-attach) 설치 여부. private 저장소 이미지 자동 업로드에 쓴다. */
  hasAttachExtension(opts = {}) {
    const r = run('gh', ['extension', 'list'], opts);
    return r.code === 0 && /\bsudosubin\/gh-attach\b/i.test(r.out);
  },

  /**
   * 로컬 파일을 GitHub user-attachments 로 올려 인라인 렌더링 가능한 URL 을 받는다.
   * gh-attach 는 gh 의 OAuth 토큰이 아니라 로그인된 브라우저의 세션 쿠키(또는
   * GH_ATTACH_SESSION_TOKEN)로 업로드한다. 로컬에 github.com 에 로그인된 브라우저가
   * 없으면 실패하는 게 정상이라 예외를 던지지 않고 ok:false 로 알려 호출부가
   * 기존 수동 업로드 안내로 조용히 폴백하게 한다.
   */
  uploadAttachment(filePath, repo, opts = {}) {
    if (!this.hasAttachExtension(opts)) return { ok: false, reason: 'gh-attach 확장이 설치되어 있지 않음' };
    const r = run('gh', ['attach', 'upload', filePath, '-R', repo, '--json', 'href,name'], opts);
    if (r.code !== 0) return { ok: false, reason: redact(r.err || r.out || 'gh attach 실패').split('\n')[0] };
    try {
      const [item] = JSON.parse(r.out);
      if (!item?.href) return { ok: false, reason: 'gh attach 응답에 href 없음' };
      return { ok: true, href: item.href };
    } catch {
      return { ok: false, reason: 'gh attach 응답 파싱 실패' };
    }
  },
};

/* ------------------------------------------------------- GitHub 트래커 */

/** parent·subIssues·blockedBy·blocking 을 이슈 조회와 따로 읽을 수 있는 최소 gh 버전. */
export const GH_RELATIONS_MIN_VERSION = '2.94.0';

const relationNode = (node) => Number.isInteger(node?.number) && typeof node.state === 'string';
const relationList = (list) => Array.isArray(list?.nodes) && list.nodes.every(relationNode) && Number.isInteger(list.totalCount);

function restRelationNode(row) {
  const state = issueState(row?.state);
  if (!state || !Number.isSafeInteger(row.number) || row.number < 1 || Object.hasOwn(row, 'pull_request')
    || typeof row.html_url !== 'string') return null;
  try { new URL(row.html_url); } catch { return null; }
  return { number: row.number, state, url: row.html_url };
}

const relationsFailed = (error, parent) => ({
  error, code: 'QUERY_FAILED', ...(parent?.state === 'CLOSED' ? { closedParent: parent } : {}),
});

/** 관계 응답 모양. 목록은 { nodes, totalCount }, parent 는 null 이거나 노드다. */
export function validRelations(r) {
  return Boolean(r) && (r.parent === null || relationNode(r.parent))
    && ['subIssues', 'blockedBy', 'blocking'].every((key) => relationList(r[key]));
}

/**
 * 진행 상태 라벨에 맞는 GitHub 이슈 상태의 category. 상태 이름은 바뀔 수 있어 저장소의 상태 목록에서 고른다.
 * open 과 close 는 두지 않는다. Done 으로 바꾸면 이슈가 닫혀 통합 검증 뒤 close 순서가 깨지고, 이슈를 닫으면 GitHub 가 Done 으로 바꾼다.
 */
const PLANNING_CATEGORY = { 'status:plan': 'planned', 'status:in-process': 'started', 'status:review': 'started' };

function githubTracker(root, cfg) {
  const { opts, repoArgs, restTarget, restGet, ghOrRest } = githubRequests(root, cfg.repo);
  const rest = (t, method, endpoint, ...fields) => run('gh', ['api', ...t.host, '-X', method, `${t.path}/issues/${endpoint}`, ...fields], opts);
  const restJson = (t, endpoint, ...extra) => jsonOut(restGet(t, `issues/${endpoint}`, ...extra));

  /** REST 이슈와 코멘트를 gh issue view --json 모양으로. 하나라도 읽지 못하면 null 이다. */
  const restIssue = (t, number) => {
    const issue = restJson(t, `${number}`);
    const pages = restJson(t, `${number}/comments`, '--paginate', '--slurp');
    if (!issue || !Array.isArray(pages)) return null;
    return {
      number: issue.number,
      title: issue.title,
      state: String(issue.state).toUpperCase(),
      body: issue.body ?? '',
      labels: (issue.labels ?? []).map((l) => ({ name: l.name })),
      assignees: (issue.assignees ?? []).map((a) => ({ login: a.login })),
      milestone: issue.milestone ? { title: issue.milestone.title } : null,
      comments: pages.flat().map((c) => ({ author: { login: c.user?.login }, body: c.body, createdAt: c.created_at })),
      url: issue.html_url,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
    };
  };

  const restLabels = (t, number, add, remove) => {
    if (add.length) {
      const r = rest(t, 'POST', `${number}/labels`, ...add.flatMap((l) => ['-f', `labels[]=${l}`]));
      if (r.code !== 0) return r;
    }
    for (const l of remove) {
      const r = rest(t, 'DELETE', `${number}/labels/${encodeURIComponent(l)}`);
      if (r.code === 0) continue;
      // 404 는 라벨이 없을 때도, 이슈에 닿지 못할 때도 온다. 같은 대상에서 다시 읽어 라벨이 없을 때만 지운 것과 같다
      const now = /HTTP 404/.test(r.err ?? '') ? restJson(t, `${number}/labels`, '--paginate', '--slurp') : null;
      if (!Array.isArray(now) || now.flat().some((x) => x?.name === l)) return r;
    }
    return { code: 0, err: '' };
  };

  const viewerId = (t) => {
    const id = ghJson(['api', ...t.host, 'user'], opts)?.id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  const findPostedAttempt = (t, number, marker, author, since) => {
    if (viewerId(t) !== author) return null;
    const pages = restJson(t, `${number}/comments?since=${since}`, '--paginate', '--slurp');
    if (!Array.isArray(pages) || !pages.every((page) => Array.isArray(page) && page.every((c) => typeof c?.body === 'string'))) return null;
    const matches = pages.flat().filter((c) => c.body.trimEnd().endsWith(`\n${marker}`));
    return matches.length === 1 && matches[0].user?.id === author ? matches[0] : null;
  };

  /** gh 이슈 JSON 을 정규화 모양으로. 번호나 라벨 이름이 없는 응답은 조회 실패(null)로 본다. */
  const normalize = (it) => (Number.isInteger(it?.number) && (it.labels === undefined || namedLabels(it.labels))
    ? { ...it, key: `#${it.number}` } : null);

  function restIssueRow(t, number) {
    const n = Number(number);
    if (!Number.isSafeInteger(n) || n < 1) return { error: '이슈 번호가 아니다' };
    const r = restGet(t, `issues/${n}`);
    const row = jsonOut(r);
    if (row?.number !== n) return { error: r.err || (r.code ? `gh exit ${r.code}` : 'REST 응답에 요청한 이슈 번호가 없음') };
    return { row };
  }

  function restLookup(t, number) {
    const { row, error } = restIssueRow(t, number);
    if (error) return { error };
    if (Object.hasOwn(row, 'pull_request') || isPullRequestUrl(row.html_url)) return { notIssue: true };
    const node = restRelationNode(row);
    if (!node || !namedLabels(row.labels) || (row.body !== null && typeof row.body !== 'string')) {
      return { error: 'REST 응답에 이슈 상태·URL·본문·라벨이 없음' };
    }
    return { issue: normalize({ ...node, title: row.title, body: row.body ?? '', labels: labelNames(row.labels) }) };
  }

  function restRelations(t, number) {
    const { row, error } = restIssueRow(t, number);
    if (error) return relationsFailed(error);
    const issue = restRelationNode(row);
    if (!issue) return relationsFailed('REST 관계를 조회할 이슈를 확인하지 못함');
    const prefix = `issues/${issue.number}`;
    const relations = { url: issue.url, parent: null };
    if (row.parent_issue_url !== null) {
      const r = restGet(t, `${prefix}/parent`);
      const parent = jsonOut(r);
      const none = !Object.hasOwn(row, 'parent_issue_url') && r.code !== 0 && r.err === 'gh: No parent issue found (HTTP 404)';
      if (!none) {
        relations.parent = restRelationNode(parent);
        if (!relations.parent || (Object.hasOwn(row, 'parent_issue_url') && parent.url !== row.parent_issue_url)) {
          return relationsFailed(`REST parent: ${r.err || '부모 이슈를 확인하지 못함'}`);
        }
      }
    }
    for (const [key, endpoint, total] of [
      ['subIssues', 'sub_issues', row.sub_issues_summary?.total],
      ['blockedBy', 'dependencies/blocked_by', row.issue_dependencies_summary?.total_blocked_by],
      ['blocking', 'dependencies/blocking', row.issue_dependencies_summary?.total_blocking],
    ]) {
      if (total !== undefined && (!Number.isSafeInteger(total) || total < 0)) {
        return relationsFailed(`REST ${endpoint}: 관계 건수 오류`, relations.parent);
      }
      if (total === 0) {
        relations[key] = { nodes: [], totalCount: 0 };
        continue;
      }
      const r = restGet(t, `${prefix}/${endpoint}?per_page=100`, '--paginate', '--slurp');
      const pages = jsonOut(r);
      if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) {
        return relationsFailed(`REST ${endpoint}: ${r.err || '관계 페이지를 읽지 못함'}`, relations.parent);
      }
      const nodes = pages.flat().map(restRelationNode);
      if (nodes.some((node) => !node) || (total !== undefined && nodes.length < total)
        || new Set(nodes.map((node) => node.url)).size !== nodes.length) {
        return relationsFailed(`REST ${endpoint}: 관계 목록이 불완전함`, relations.parent);
      }
      relations[key] = { nodes, totalCount: nodes.length };
    }
    return { relations };
  }

  return {
    provider: 'github',

    auth() {
      const r = run('gh', ['auth', 'status']);
      const error = ghAuthError(r);
      return {
        ok: r.code === 0,
        error,
        detail: r.code === 0 ? '로그인 상태' : redact(r.err || r.out || 'gh 인증 실패'),
        hint: GH_AUTH_HINT[error] ?? null,
      };
    },

    /** 이 트래커의 이슈 번호 표기. 워크트리·경로는 숫자를 쓰므로 표시용이다. */
    displayKey(number) {
      return `#${number}`;
    },

    hasIssueHistory() {
      const r = run('gh', repoArgs(['issue', 'list', '--state', 'all', '--limit', '1', '--json', 'number']), opts);
      return r.code === 0 && r.out.trim() !== '[]';
    },

    labelListResult(search) {
      const args = ['label', 'list', '--limit', search ? '1000' : '100', '--json', 'name,description'];
      if (search) args.push('--search', search);
      const r = run('gh', repoArgs(args), opts);
      if (r.code !== 0) return { labels: null, error: r.err || redact(r.out) || `gh 종료 코드 ${r.code}` };
      let labels;
      try { labels = JSON.parse(r.out); }
      catch { return { labels: null, error: '라벨 목록이 JSON이 아니다' }; }
      if (!Array.isArray(labels) || !labels.every(label => typeof label?.name === 'string')) return { labels: null, error: '저장소 라벨 목록이 불완전하다' };
      return { labels, error: null };
    },

    labelList(search) {
      return this.labelListResult(search).labels;
    },

    labelCreate(name, { color, description } = {}) {
      const args = repoArgs(['label', 'create', name, '--color', color ?? 'ededed']);
      if (description) args.push('--description', description);
      const r = run('gh', args, opts);
      return { created: r.code === 0, noop: false, err: r.err };
    },

    issueCreate({ title, bodyFile, labels = [], assignee }) {
      const args = repoArgs(['issue', 'create', '--title', title, '--body-file', bodyFile]);
      for (const l of labels) args.push('--label', l);
      if (assignee) args.push('--assignee', assignee);
      const r = run('gh', args, { ...opts, stdio: ['ignore', 'pipe', 'inherit'] });
      if (r.code !== 0) return { ok: false, uncertain: Boolean(r.uncertain), err: redact(r.err || r.out) };
      const url = (r.out.split('\n').find((l) => l.includes('/issues/')) ?? r.out).trim();
      const number = Number(url.match(/\/issues\/(\d+)/)?.[1]);
      return number ? { ok: true, number, url } : { ok: false, err: `이슈 번호 파싱 실패:\n${r.out}` };
    },

    issueView(number) {
      const fields = [
        'number', 'title', 'state', 'body', 'labels', 'assignees',
        'milestone', 'comments', 'url', 'createdAt', 'updatedAt',
      ].join(',');
      const r = run('gh', repoArgs(['issue', 'view', String(number), '--json', fields]), opts);
      const t = graphqlRejected(r) ? restTarget() : null;
      const issue = normalize(graphqlRejected(r) ? t && restIssue(t, number) : jsonOut(r));
      return typeof issue?.state === 'string' ? issue : null;
    },

    /** issueView 와 달리 없는 이슈({ missing }), 이슈가 아닌 PR 번호({ notIssue }), 조회 실패({ error })를 가른다. */
    issueLookup(number) {
      return ghOrRest(['issue', 'view', String(number), '--json', 'number,title,state,body,labels,url'], (t) => restLookup(t, number), (r) => {
        if (r.code !== 0) {
          return /Could not resolve to an issue/i.test(r.err) ? { missing: true, detail: r.err } : { error: r.err || `gh exit ${r.code}` };
        }
        let issue;
        try {
          issue = normalize(JSON.parse(r.out));
        } catch {
          return { error: 'gh 출력이 JSON 이 아님' };
        }
        if (typeof issue?.state !== 'string' || typeof issue.body !== 'string') {
          return { error: 'gh 응답에 이슈 번호·상태·본문·라벨이 없음' };
        }
        return isPullRequestUrl(issue.url) ? { notIssue: true } : { issue };
      });
    },

    /**
     * GitHub Relationships(parent·subIssues·blockedBy·blocking). issueView·issueLookup 과 섞지 않고 따로 부른다.
     * 섞으면 이 필드를 모르는 gh(2.94.0 미만)에서 이슈 조회까지 실패해 모든 스킬이 깨진다.
     * 반환: { relations } | { unsupported: true }(서버에 관계 필드가 없다 — GHES) | { error, code: 'GH_TOO_OLD' | 'QUERY_FAILED', closedParent? }
     */
    issueRelations(number) {
      return ghOrRest(['issue', 'view', String(number), '--json', 'url,parent,subIssues,blockedBy,blocking'], (t) => restRelations(t, number), (r) => {
        if (r.code !== 0) {
          if (/Unknown JSON field/i.test(r.err)) {
            return { error: `gh 가 관계 필드를 모른다(gh ${GH_RELATIONS_MIN_VERSION} 이상 필요): ${r.err}`, code: 'GH_TOO_OLD' };
          }
          if (/doesn't exist on type|Cannot query field/i.test(r.err)) return { unsupported: true, detail: r.err };
          return relationsFailed(r.err || `gh exit ${r.code}`);
        }
        let relations;
        try {
          relations = JSON.parse(r.out);
        } catch {
          return relationsFailed('gh 관계 출력이 JSON 이 아님');
        }
        return validRelations(relations) ? { relations } : relationsFailed('gh 응답에 parent·subIssues·blockedBy·blocking 이 없음');
      });
    },

    /**
     * Parent·Blocked by·Blocking 을 이미 있는 이슈에 연결한다. 결과는 issueRelations 로 되읽어 확인한다.
     * gh issue create 에 관계 플래그를 넘기면 연결 실패 때 URL 없이 끝나 중복 등록을 부르므로 생성과 나눠 부른다.
     */
    issueLink(number, { parent = null, blockedBy = [], blocking = [] } = {}) {
      const args = repoArgs(['issue', 'edit', String(number)]);
      if (parent) args.push('--parent', String(parent));
      if (blockedBy.length) args.push('--add-blocked-by', blockedBy.join(','));
      if (blocking.length) args.push('--add-blocking', blocking.join(','));
      const r = run('gh', args, opts);
      return { ok: r.code === 0, err: r.code === 0 ? null : redact(r.err || r.out || `gh exit ${r.code}`) };
    },

    issueList({ state = 'open', limit = 50, search, label, fields } = {}) {
      const f = fields ?? 'number,title,labels,url,createdAt';
      const args = repoArgs(['issue', 'list', '--state', state, '--limit', String(limit), '--json', f]);
      if (search) args.push('--search', search);
      if (label) args.push('--label', label);
      const j = ghJson(args, opts);
      const list = Array.isArray(j) ? j.map(normalize) : null;
      return list?.every(Boolean) ? list : null;
    },

    issueAddLabels(number, labels) {
      return this.issueUpdateLabels(number, { add: labels });
    },

    issueRemoveLabels(number, labels) {
      return this.issueUpdateLabels(number, { remove: labels });
    },

    issueUpdateLabels(number, { add = [], remove = [] }) {
      const args = ['issue', 'edit', String(number)];
      for (const label of add) args.push('--add-label', label);
      for (const label of remove) args.push('--remove-label', label);
      const r = ghOrRest(args, (t) => restLabels(t, number, add, remove));
      return { ok: r.code === 0, err: r.err };
    },

    /**
     * GitHub 이슈 상태(Todo·In progress·In review, public preview)를 진행 상태 라벨에 맞춘다. 반환: { ok, err? }
     * 상태를 쓰면 닫힌 이슈가 다시 열리므로 쓰기 직전에 읽은 이슈가 열려 있을 때만 보낸다.
     * GraphQL setIssueStatus 는 소유자 종류마다 목록 조회가 다르고 rate limit 도 이슈 조회와 함께 쓰므로 REST 로 보낸다.
     */
    issueSyncPlanningStatus(number, label) {
      const category = PLANNING_CATEGORY[label];
      if (!category) return { ok: true };
      const t = restTarget();
      if (!t) return { ok: false, err: '대상 저장소를 확인하지 못함' };
      const list = listResult(restGet(t, 'planning-statuses'), (s) => typeof s.name === 'string');
      if (list.error) return { ok: false, err: `상태 목록 조회 실패: ${list.error}` };
      const candidates = list.items.filter((s) => s.category === category);
      const target = candidates.find((s) => /review/i.test(s.name) === (label === 'status:review')) ?? candidates[0];
      if (!target) return { ok: false, err: `상태 목록에 ${category} 상태가 없음` };
      const { row, error } = restIssueRow(t, number);
      if (error) return { ok: false, err: error };
      if (row.state !== 'open' || row.status?.name === target.name) return { ok: true };
      const r = rest(t, 'PATCH', `${row.number}`, '-f', `status=${target.name}`);
      if (r.code !== 0) return { ok: false, err: r.err || `gh exit ${r.code}` };
      // 상태 기능을 쓸 수 없으면 GitHub 가 값을 무시하고 200 을 줄 수 있다.
      return jsonOut(r)?.status?.name === target.name ? { ok: true } : { ok: false, err: `${target.name} 로 바뀌지 않음` };
    },

    issueComment(number, bodyFile, { markAttempt = false } = {}) {
      const t = markAttempt && restTarget();
      const author = t && viewerId(t);
      if (markAttempt && !author) return { ok: false, err: '대상 저장소 또는 작성자를 확인하지 못해 게시하지 않음' };
      const marker = markAttempt ? `<!-- samsara-comment-attempt:${randomUUID()} -->` : null;
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      let input;
      if (marker) {
        try {
          input = `${readFileSync(path.resolve(root, bodyFile), 'utf8')}\n\n${marker}\n`;
        } catch (err) {
          return { ok: false, err: err.message };
        }
      }
      const args = ['issue', 'comment', String(number), '--body-file', marker ? '-' : bodyFile];
      const r = run('gh', t ? [...args, '--repo', t.repo] : repoArgs(args), { ...opts, input });
      if (!marker && r.code === 0) return { ok: true, err: r.err };
      const posted = marker && findPostedAttempt(t, number, marker, author, since);
      if (posted) return { ok: true, url: posted.html_url, err: '' };
      return { ok: false, uncertain: true, err: `코멘트 게시 여부가 모호해 재전송하지 않음. 이슈를 확인한다.\n${r.err}` };
    },

    issueClose(number) {
      const r = run('gh', repoArgs(['issue', 'close', String(number)]), opts);
      return { ok: r.code === 0, err: r.err };
    },

    /** 첨부 이미지를 받을 때 쓸 토큰. */
    attachmentAuth() {
      const token = run('gh', ['auth', 'token']).out;
      return token ? {
        scheme: 'Bearer',
        token,
        trustedHosts: ['github.com', 'api.github.com', 'raw.githubusercontent.com'],
      } : null;
    },
  };
}

/* --------------------------------------------------------- Jira 트래커 */

/** curl 이 --max-time 에 걸려 끝났는가(exit 28). 쓰기라면 서버 처리 여부가 불확실하다. */
const curlTimedOut = (r) => r.status === 0 && r.exit === 28;

/**
 * curl 로 동기 HTTP 를 친다.
 *
 * 이 저장소의 스크립트는 전부 동기(spawnSync) 다. fetch 를 쓰면 호출부를 전부
 * async 로 물들여야 해서, 이미 전제 조건에 들어 있는 curl 을 그대로 쓴다.
 */
export function curlJson({ method = 'GET', url, auth, body, timeout = 30 }) {
  const args = ['-sS', '--max-time', String(timeout), '-X', method, '-w', '\n%{http_code}', '-H', 'Accept: application/json'];
  const config = [];
  if (auth) config.push(['header', `Authorization: Basic ${auth}`]);
  if (body !== undefined) {
    args.push('-H', 'Content-Type: application/json');
    config.push(['data-binary', JSON.stringify(body)]);
  }
  if (config.length) args.push('-K', '-');
  args.push(url);

  const res = spawnSync('curl', args, { encoding: 'utf8', input: config.length ? curlConfig(config) : undefined });
  if (res.status !== 0) {
    return { ok: false, status: 0, exit: res.status, err: redact((res.stderr || '').trim()) || `curl exit ${res.status}` };
  }
  const out = (res.stdout || '').trim();
  const nl = out.lastIndexOf('\n');
  const status = Number(nl === -1 ? out : out.slice(nl + 1));
  const payload = nl === -1 ? '' : out.slice(0, nl);
  let json = null;
  try {
    json = payload ? JSON.parse(payload) : null;
  } catch {
    json = null;
  }
  return { ok: status >= 200 && status < 300, status, json, raw: payload };
}

/** Jira 라벨은 공백을 허용하지 않는다. 조용히 버리지 않고 바꾼 뒤 알린다. */
export function sanitizeJiraLabel(label) {
  const safe = String(label).trim().replace(/\s+/g, '-');
  return { label: safe, changed: safe !== String(label).trim() };
}

const adfText = (text, marks) => ({ type: 'text', text, ...(marks?.length ? { marks } : {}) });

/** 스킬 리포트에 필요한 Markdown 부분집합을 Jira REST v3 ADF로 바꾼다. */
export function markdownToAdf(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const content = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      content.push({ type: 'heading', attrs: { level: heading[1].length }, content: [adfText(heading[2])] });
      continue;
    }
    if (/^```/.test(line)) {
      const code = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      content.push({ type: 'codeBlock', content: code.length ? [adfText(code.join('\n'))] : [] });
      continue;
    }
    const list = line.match(/^([-*+] |\d+\. )(.+)$/);
    if (list) {
      const ordered = /^\d+\. /.test(line);
      const items = [];
      while (i < lines.length) {
        const item = lines[i].match(ordered ? /^\d+\.\s+(.+)$/ : /^[-*+]\s+(.+)$/);
        if (!item) break;
        items.push({ type: 'listItem', content: [{ type: 'paragraph', content: inlineToAdf(item[1]) }] });
        i += 1;
      }
      i -= 1;
      content.push({ type: ordered ? 'orderedList' : 'bulletList', content: items });
      continue;
    }
    content.push({ type: 'paragraph', content: inlineToAdf(line) });
  }
  return { version: 1, type: 'doc', content };
}

function inlineToAdf(text) {
  const nodes = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
  let at = 0;
  for (const hit of text.matchAll(re)) {
    if (hit.index > at) nodes.push(adfText(text.slice(at, hit.index)));
    nodes.push(adfText(hit[1], [{ type: 'link', attrs: { href: hit[2] } }]));
    at = hit.index + hit[0].length;
  }
  if (at < text.length) nodes.push(adfText(text.slice(at)));
  return nodes.length ? nodes : [];
}

/** Jira v3 ADF 응답을 스킬의 기존 문자열 body 계약으로 정규화한다. */
export function adfToMarkdown(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const text = (node) => (node?.content ?? []).map((child) => {
    if (child.type === 'text') {
      const link = child.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
      return link ? `[${child.text ?? ''}](${link})` : (child.text ?? '');
    }
    if (child.type === 'hardBreak') return '\n';
    return text(child);
  }).join('');
  const block = (node) => {
    const body = text(node);
    if (node.type === 'heading') return `${'#'.repeat(node.attrs?.level ?? 1)} ${body}`;
    if (node.type === 'codeBlock') return `\`\`\`\n${body}\n\`\`\``;
    if (node.type === 'bulletList') return (node.content ?? []).map((item) => `- ${text(item)}`).join('\n');
    if (node.type === 'orderedList') return (node.content ?? []).map((item, i) => `${i + 1}. ${text(item)}`).join('\n');
    return body;
  };
  return (value.content ?? []).map(block).filter(Boolean).join('\n\n');
}

function jiraTracker(cfg) {
  const base = String(cfg.baseUrl ?? '').replace(/\/+$/, '');
  const projectKey = cfg.projectKey;
  const email = cfg.email;
  const tokenEnv = cfg.tokenEnv ?? 'JIRA_API_TOKEN';
  const token = process.env[tokenEnv];
  const issueType = cfg.issueType ?? 'Task';
  const doneStatus = (Array.isArray(cfg.doneStatus) ? cfg.doneStatus : [cfg.doneStatus ?? 'Done']).filter(Boolean);

  const auth = email && token ? Buffer.from(`${email}:${token}`).toString('base64') : null;
  const api = (p) => `${base}/rest/api/3${p}`;
  const key = (n) => (/^[A-Za-z]/.test(String(n)) ? String(n) : `${projectKey}-${n}`);
  const numberOf = (k) => Number(String(k).split('-').pop());
  const browse = (k) => `${base}/browse/${k}`;

  const call = (method, p, body) => curlJson({ method, url: api(p), auth, body });

  const isDone = (statusName) => doneStatus.some((s) => String(s).toLowerCase() === String(statusName ?? '').toLowerCase());

  /** Jira 이슈를 gh JSON 과 같은 모양으로 맞춘다. 호출부를 안 고치기 위해서다. */
  const normalize = (it) => {
    if (!it) return null;
    const f = it.fields ?? {};
    return {
      number: numberOf(it.key),
      key: it.key,
      title: f.summary ?? '',
      state: isDone(f.status?.name) ? 'CLOSED' : 'OPEN',
      statusName: f.status?.name ?? null,
      body: adfToMarkdown(f.description),
      url: browse(it.key),
      labels: (f.labels ?? []).map((name) => ({ name })),
      assignees: f.assignee ? [{ login: f.assignee.displayName ?? f.assignee.accountId }] : [],
      milestone: null,
      comments: (f.comment?.comments ?? []).map((c) => ({
        author: { login: c.author?.displayName ?? 'unknown' },
        body: adfToMarkdown(c.body),
        createdAt: c.created ?? '',
      })),
      createdAt: f.created ?? null,
      updatedAt: f.updated ?? null,
    };
  };

  const missing = () => {
    const gaps = [];
    if (!base) gaps.push(`provider.jira.baseUrl (예: https://acme.atlassian.net)`);
    if (!projectKey) gaps.push('provider.jira.projectKey (예: ACME)');
    if (!email) gaps.push('provider.jira.email');
    if (!token) gaps.push(`환경변수 ${tokenEnv} (provider.jira.tokenEnv 로 이름을 바꿀 수 있다)`);
    return gaps;
  };

  return {
    provider: 'jira',
    projectKey,

    auth() {
      const gaps = missing();
      if (gaps.length) {
        return {
          ok: false,
          error: 'CONFIG_MISSING',
          detail: `Jira 설정이 비어 있다: ${gaps.join(', ')}`,
          hint: '~/.issue/settings.json 의 provider.jira 를 채우고 토큰을 환경변수로 내보낸다.',
        };
      }
      const r = call('GET', '/myself');
      if (r.ok) return { ok: true, error: null, detail: `${r.json?.displayName ?? email} 로 인증됨`, hint: null };
      if ([401, 403].includes(r.status)) {
        return {
          ok: false,
          error: 'AUTH_FAILED',
          detail: `Jira 인증 실패 (HTTP ${r.status})`,
          hint: `${base} 와 ${tokenEnv} 토큰이 유효한지 확인한다. Jira Cloud 는 계정 이메일 + API 토큰 조합이다.`,
        };
      }
      return {
        ok: false,
        error: curlTimedOut(r) ? 'TIMEOUT' : 'QUERY_FAILED',
        detail: r.status === 0 ? `Jira 응답 없음: ${r.err}` : `Jira 조회 실패 (HTTP ${r.status})`,
        hint: `${base} 에 닿는지 네트워크를 확인한 뒤 다시 실행한다.`,
      };
    },

    displayKey(number) {
      return key(number);
    },

    hasIssueHistory() {
      const r = call('GET', `/search?jql=${encodeURIComponent(`project = ${projectKey}`)}&maxResults=1&fields=key`);
      return r.ok && (r.json?.issues?.length ?? 0) > 0;
    },

    labelList() {
      const r = call('GET', '/label?maxResults=100');
      if (!r.ok) return null;
      return (r.json?.values ?? []).map((name) => ({ name, description: null }));
    },

    /**
     * Jira 에는 라벨을 미리 만드는 개념이 없다. 이슈에 붙이는 순간 생긴다.
     * 실패로 보고하면 호출부가 막히므로 성공 + noop 으로 알린다.
     */
    labelCreate() {
      return { created: false, noop: true, note: 'Jira 는 라벨을 미리 만들지 않는다. 부착 시 자동 생성된다.' };
    },

    issueCreate({ title, bodyFile, labels = [], assignee }) {
      const description = existsSync(bodyFile) ? readFileSync(bodyFile, 'utf8') : '';
      const clean = labels.map(sanitizeJiraLabel);
      for (const c of clean.filter((x) => x.changed)) {
        console.error(`! Jira 라벨은 공백을 허용하지 않아 "${c.label}" 로 바꿔 붙인다.`);
      }
      const fields = {
        project: { key: projectKey },
        summary: title,
        description: markdownToAdf(description),
        issuetype: { name: issueType },
        labels: clean.map((c) => c.label),
      };
      if (assignee) fields.assignee = { accountId: assignee };
      const r = call('POST', '/issue', { fields });
      if (curlTimedOut(r)) {
        return { ok: false, uncertain: true, err: `TIMEOUT_UNCERTAIN: Jira 이슈 생성 요청이 응답 없이 끝났다. 서버에서 이미 만들어졌을 수 있다: ${r.err}` };
      }
      if (!r.ok) return { ok: false, err: `Jira 이슈 생성 실패 (HTTP ${r.status}): ${r.raw ?? r.err ?? ''}` };
      return { ok: true, number: numberOf(r.json.key), key: r.json.key, url: browse(r.json.key) };
    },

    issueView(number) {
      const r = call('GET', `/issue/${key(number)}?fields=summary,description,status,labels,assignee,comment,created,updated`);
      return r.ok ? normalize(r.json) : null;
    },

    /**
     * Jira 는 볼 권한이 없는 이슈에도 없는 이슈와 같은 404 를 준다.
     * 그래서 404 는 프로젝트를 볼 수 있고 issue security level 이 보이지 않을 때만 missing 이다.
     * 사용자가 속한 level 이 없는 security scheme 은 관리자 권한 없이 알 수 없어 missing 으로 남는다.
     */
    issueLookup(number) {
      const k = key(number);
      const r = call('GET', `/issue/${k}?fields=summary,description,status,labels`);
      if (r.ok) return { issue: normalize(r.json) };
      if (r.status !== 404) return { error: `Jira 이슈 조회 실패 (HTTP ${r.status}): ${r.err ?? r.raw ?? ''}` };
      const levels = call('GET', `/project/${k.replace(/-\d+$/, '')}/securitylevel`);
      if (!levels.ok) {
        return { error: `Jira 이슈 ${k} 조회 실패 (HTTP 404): 프로젝트 security level 조회도 실패해 없는 이슈인지 가를 수 없음 (HTTP ${levels.status}): ${levels.err ?? levels.raw ?? ''}` };
      }
      if (levels.json?.levels?.length) return { error: `Jira 이슈 ${k} 조회 실패 (HTTP 404): issue security level 로 숨겨진 이슈일 수 있음` };
      return { missing: true };
    },

    /** Jira 는 GitHub Relationships 가 없다. 선행은 지금처럼 본문 `## 선행 이슈` 만 본다. */
    issueRelations() {
      return { unsupported: true, provider: 'jira' };
    },

    issueList({ state = 'open', limit = 50, search, label } = {}) {
      const clauses = [`project = ${projectKey}`];
      if (state === 'open') clauses.push('statusCategory != Done');
      else if (state === 'closed') clauses.push('statusCategory = Done');
      if (search) clauses.push(`text ~ ${JSON.stringify(search)}`);
      if (label) clauses.push(`labels = ${JSON.stringify(sanitizeJiraLabel(label).label)}`);
      const jql = `${clauses.join(' AND ')} ORDER BY created DESC`;
      const r = call(
        'GET',
        `/search?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=summary,status,labels,created`,
      );
      if (!r.ok) return null;
      return (r.json?.issues ?? []).map(normalize);
    },

    issueAddLabels(number, labels) {
      const clean = labels.map((l) => sanitizeJiraLabel(l).label);
      const r = call('PUT', `/issue/${key(number)}`, {
        update: { labels: clean.map((l) => ({ add: l })) },
      });
      return { ok: r.ok, err: r.ok ? null : `HTTP ${r.status}: ${r.raw ?? ''}` };
    },

    issueRemoveLabels(number, labels) {
      const clean = labels.map((l) => sanitizeJiraLabel(l).label);
      const r = call('PUT', `/issue/${key(number)}`, {
        update: { labels: clean.map((l) => ({ remove: l })) },
      });
      return { ok: r.ok, err: r.ok ? null : `HTTP ${r.status}: ${r.raw ?? ''}` };
    },

    issueComment(number, bodyFile) {
      const body = existsSync(bodyFile) ? readFileSync(bodyFile, 'utf8') : '';
      const r = call('POST', `/issue/${key(number)}/comment`, { body: markdownToAdf(body) });
      return { ok: r.ok, err: r.ok ? null : `HTTP ${r.status}: ${r.raw ?? ''}` };
    },

    /** Jira 는 상태를 직접 못 바꾼다. 완료 상태로 가는 전이를 찾아 실행한다. */
    issueClose(number) {
      const k = key(number);
      const list = call('GET', `/issue/${k}/transitions`);
      if (!list.ok) return { ok: false, err: `전이 목록 조회 실패 (HTTP ${list.status})` };
      const transitions = list.json?.transitions ?? [];
      const hit = transitions.find((t) => isDone(t.to?.name) || isDone(t.name));
      if (!hit) {
        const names = transitions.map((t) => t.name).join(', ') || '(없음)';
        return {
          ok: false,
          err: `완료 상태(${doneStatus.join(' / ')})로 가는 전이가 없다. 가능한 전이: ${names}`,
        };
      }
      const r = call('POST', `/issue/${k}/transitions`, { transition: { id: hit.id } });
      return { ok: r.ok, err: r.ok ? null : `전이 실행 실패 (HTTP ${r.status}): ${r.raw ?? ''}` };
    },

    /** Jira 첨부는 같은 Basic 인증을 쓴다. */
    attachmentAuth() {
      let hostname = null;
      try {
        hostname = new URL(base).hostname;
      } catch {
        hostname = null;
      }
      return auth ? {
        scheme: 'Basic',
        token: auth,
        trustedHosts: hostname ? [hostname] : [],
      } : null;
    },
  };
}

/** gate 작성기와 hook이 같은 사용자 설정으로 현재 대상 쌍을 계산한다. */
export function gateTarget(origin, { root, projectFile }) {
  const code = codeIdentity(origin);
  const cfg = resolveProviderConfig(undefined, { root, projectFile, persist: false });
  if (cfg.type === 'jira') return { code, tracker: jiraTrackerId(cfg.jira.baseUrl, cfg.jira.projectKey) };
  const links = cfg.github.trustedIssueRepos;
  const linked = code && links && Object.hasOwn(links, code);
  const expected = linked ? links[code] : code;
  if (typeof expected !== 'string' || (linked && (!/^(?:https?:\/\/)?[^/@?#\s]+\/[^/]+\/[^/]+$/.test(expected)
    || codeIdentity(expected.includes('://') ? expected : `https://${expected}`) !== expected))) return { code, tracker: null };
  const server = expected.split('/').slice(0, -2).join('/');
  const repo = cfg.github.repo
    ? codeIdentity(String(cfg.github.repo).split('/').length === 2
      ? `${server.includes('://') ? server : `https://${server}`}/${cfg.github.repo}` : `https://${cfg.github.repo}`) : expected;
  return { code, tracker: repo === expected ? `github:${expected}` : null };
}

/* ------------------------------------------------------------- 팩토리 */

export function createTracker(root, { settings, repo, persist } = {}) {
  const cfg = resolveProviderConfig(settings, { root, persist });
  if (cfg.type === 'jira') return jiraTracker(cfg.jira);
  return githubTracker(root, { ...cfg.github, repo: repo ?? cfg.github.repo });
}

/**
 * 트래커 인증을 확인하고, 실패하면 무엇을 채워야 하는지 함께 보고한다.
 * exit 코드로 막지 않고 결과만 돌려준다. 호출부가 상황에 맞게 정한다.
 */
export function checkTrackerAuth(tracker) {
  const r = tracker.auth();
  if (!r.ok) {
    console.error(`✗ ${tracker.provider} 인증 실패: ${r.detail}`);
    if (r.hint) console.error(`  ${r.hint}`);
  }
  return r;
}

/** issueView 는 실패 원인을 버린다. 실패했을 때만 issueLookup 으로 다시 물어 트래커가 낸 원인을 얻는다. */
function lookupFailure(tracker, number) {
  const key = tracker.displayKey(number);
  const lookup = tracker.issueLookup(number);
  if (lookup.error) return lookup.error;
  if (lookup.notIssue) return `${key} 는 이슈가 아니라 PR 이다`;
  if (lookup.missing) return `${key} 이슈를 찾지 못했다${lookup.detail ? `: ${lookup.detail}` : ''}`;
  return '다시 조회하니 읽혔다. 일시적인 조회 실패였을 수 있다';
}

/**
 * 진행 상태 라벨을 트래커 안에서만 교체한다. Jira도 labels 필드로 같은 메타데이터를 유지한다.
 * GitHub 는 이슈 상태도 라벨에 맞춘다. 라벨이 정본이라 이슈 상태를 맞추지 못해도 경고만 남기고 결과는 바꾸지 않는다.
 * 실패 원인(err)은 트래커 CLI 의 오류 문장과 받은 값을 담고 출력·기록으로 나가므로 가려서 돌려준다.
 */
export function setTrackerStatus(tracker, raw, status, opts) {
  const result = applyTrackerStatus(tracker, raw, status, opts);
  if (result.ok && !opts?.dryRun) {
    const synced = tracker.issueSyncPlanningStatus?.(parseIssueNumber(raw), result.status);
    if (synced && !synced.ok) console.error(`! GitHub 이슈 상태를 맞추지 못했다. 라벨 전환과 작업은 계속한다: ${redact(synced.err)}`);
  }
  return result.err ? { ...result, err: redact(result.err) } : result;
}

function applyTrackerStatus(tracker, raw, status, { dryRun = false, quiet = false } = {}) {
  const parsed = parseIssueNumber(raw);
  if (!parsed) return { ok: false, changed: false, status: null, previous: null, err: raw === undefined || raw === null || raw === '' ? '이슈 번호가 필요하다' : `이슈 번호가 아니다: ${raw}` };
  const target = resolveStatus(status);
  if (!target) {
    const allowed = Object.keys(STATUS_LABELS).map((label) => label.slice('status:'.length)).join('|');
    const err = status ? `모르는 상태: ${status} (가능: ${allowed})` : `상태가 필요하다 (가능: ${allowed})`;
    return { ok: false, changed: false, status: null, previous: null, err };
  }
  const number = JIRA_KEY.test(String(raw).trim()) ? String(raw).trim() : parsed;
  const issue = tracker.issueView(number);
  if (!issue) return { ok: false, changed: false, status: target, previous: null, err: `이슈 라벨을 읽지 못했다: ${lookupFailure(tracker, number)}` };
  const labels = (issue.labels ?? []).map((label) => label.name);
  const stale = labels.filter((label) => isStatusLabel(label) && label !== target);
  const previous = stale[0] ?? (labels.includes(target) ? target : null);
  if (labels.includes(target) && !stale.length) return { ok: true, changed: false, status: target, previous };
  if (dryRun) return { ok: true, changed: false, status: target, previous };
  if (!labels.includes(target) && tracker.provider === 'github') {
    // 이미 있는 라벨 생성은 GitHub가 거절하지만, 뒤의 issue edit은 그대로 성공한다.
    // 사전 목록 조회를 피하면 상태 전환이 한 번의 읽기와 쓰기로 끝난다.
    tracker.labelCreate(target, STATUS_LABELS[target]);
  }
  if (tracker.provider === 'github') {
    const update = tracker.issueUpdateLabels(number, { add: labels.includes(target) ? [] : [target], remove: stale });
    if (!update.ok) return { ok: false, changed: false, status: target, previous, err: update.err };
  } else {
    if (!labels.includes(target)) {
      const added = tracker.issueAddLabels(number, [target]);
      if (!added.ok) return { ok: false, changed: false, status: target, previous, err: added.err };
    }
    if (stale.length) {
      const removed = tracker.issueRemoveLabels(number, stale);
      if (!removed.ok) return { ok: false, changed: false, status: target, previous, err: removed.err };
    }
  }
  if (!quiet) console.log(`✓ ${tracker.displayKey(number)} ${previous ?? '(없음)'} → ${target}`);
  return { ok: true, changed: true, status: target, previous };
}

/**
 * 상태 전환 실패를 알린다. 전환은 비차단이라 exit 를 바꾸지 않고, 기계가 읽는 stdout `STATUS_FAILED=1` 은 그대로 두고
 * 사람이 읽을 원인 한 줄과 다음 행동을 stderr 에 더한다.
 */
export function reportStatusFailure(result) {
  const cause = String(result.err ?? '').split('\n').map((line) => line.trim()).filter(Boolean).join(' / ');
  console.log('STATUS_FAILED=1');
  console.error(`✗ 상태 전환 실패: ${cause || '원인을 받지 못했다'}`);
  console.error('  흐름은 막지 않았다. 이슈 번호와 트래커 로그인(github 는 gh auth status, jira 는 ~/.issue/settings.json 의 provider.jira 와 토큰)을 확인한 뒤 status 명령을 다시 실행한다.');
}

/* --------------------------------------------------------- 증거 URL */

/** 증거 파일들의 raw.githubusercontent URL 을 만든다. 코드 호스트 기준이라 gitHost 소관이다. */
export function evidenceUrls({ root, key, issue, branch, mirrorRef, base }) {
  const repo = gitHost.repoInfo(root);
  if (!repo?.nameWithOwner) fail('저장소 식별 실패. gh 로그인 상태 또는 origin 설정을 확인한다.');
  const ref = mirrorRef || detectBase(root, 'origin', base);
  const files = listEvidence(root, key);
  if (files.length === 0) fail(`증거 파일이 없다: ${evidenceRel(root, key)}`);
  // URL 은 원격 브랜치 이름을 가리킨다. 원격에 없는 ref(push 안 된 미러, `(local only)`)로 만든 URL 은 열리지 않는다.
  if (git(['ls-remote', '--exit-code', 'origin', `refs/heads/${ref}`], { cwd: root }).code !== 0) {
    fail(`미러 ref ${ref} 가 origin 에 없다. evidence-mirror --push 가 성공했는지 확인한 뒤 그 출력의 mirrorRef 로 다시 실행한다.`);
  }

  const raw = (r, p) => `https://raw.githubusercontent.com/${repo.nameWithOwner}/${r}/${p}`;
  // private 저장소는 GitHub 이 Sec-Fetch-Site 로 응답을 가른다.
  // 주소창으로 열면 서명 토큰이 붙어 보이지만, 코멘트의 <img> 요청에는 붙지 않아 무조건 깨진다.
  // 저장소 파일 URL 계열(raw / github.com/raw / release)은 전부 같은 제약을 받으므로
  // user-attachments URL 외에는 인라인 방법이 없다. gh-attach 확장이 있으면 그 URL을
  // 자동으로 만들고, 없거나(로컬에 로그인된 브라우저가 없어) 실패하면 사람이 웹 UI로
  // 직접 올리는 기존 경로로 이미지별로 폴백한다.
  const manual = Boolean(repo.isPrivate);
  const images = files.filter(isImageEvidence).map((p) => {
    const localPath = path.join(root, p);
    const entry = {
      path: p,
      localPath,
      phase: p.includes('/before/') ? 'before' : p.includes('/after/') ? 'after' : 'other',
      branchUrl: branch ? raw(branch, p) : null,
      mirrorUrl: raw(ref, p),
    };
    if (!manual) return { ...entry, inlineUrl: raw(ref, p), auxUrl: null, autoUploaded: false, autoUploadError: null };

    const uploaded = gitHost.uploadAttachment(localPath, repo.nameWithOwner, root ? { cwd: root } : {});
    return {
      ...entry,
      // 인라인 이미지로 써도 되는 URL. gh-attach 자동 업로드가 실패했으면 null.
      inlineUrl: uploaded.ok ? uploaded.href : null,
      // 이미지가 아닌 보조 링크로만 쓰는 URL.
      auxUrl: raw(ref, p),
      autoUploaded: uploaded.ok,
      autoUploadError: uploaded.ok ? null : uploaded.reason,
    };
  });
  const others = files.filter((p) => !isImageEvidence(p)).map((p) => ({ path: p, localPath: path.join(root, p), mirrorUrl: raw(ref, p) }));
  const pendingManual = manual ? images.filter((img) => !img.inlineUrl) : [];

  return {
    repo: repo.nameWithOwner,
    isPrivate: repo.isPrivate,
    issue,
    branch,
    mirrorRef: ref,
    renderMode: !manual ? 'raw' : pendingManual.length ? 'manual-upload' : 'auto-upload',
    uploadUrl: pendingManual.length && issue ? `https://github.com/${repo.nameWithOwner}/issues/${issue}` : null,
    note: !manual
      ? null
      : pendingManual.length
        ? 'private 저장소다. raw URL 은 <img> 로는 렌더링되지 않는다(주소창으로는 열린다). '
          + `gh-attach 자동 업로드로 안 된 ${pendingManual.length}장이 있다(${pendingManual.map((img) => `${img.path}: ${img.autoUploadError}`).join('; ')}). `
          + 'uploadUrl 의 이슈 코멘트 입력창에 해당 images[].localPath 의 webp 를 끌어다 놓아 user-attachments URL 을 얻은 뒤 '
          + 'comment.md 의 ![설명](...) 에 그 URL 을 넣는다. raw URL 은 이미지가 아닌 보조 링크 [파일명](auxUrl) 로만 남긴다.'
        : 'private 저장소다. 모든 이미지를 gh-attach 로 자동 업로드해 inlineUrl 을 채웠다. 그대로 comment.md 의 ![설명](inlineUrl) 에 쓴다.',
    images,
    others,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, number, bodyFile, ...extra] = process.argv.slice(2);
  if (command !== 'report-comment' || !/^[1-9]\d*$/.test(number ?? '') || !bodyFile || extra.length) {
    fail('사용법: issue-tracker.mjs report-comment <이슈 번호> <본문 파일>');
  }
  const tracker = createTracker(process.cwd(), { persist: false });
  if (tracker.provider !== 'github') fail('report-comment는 GitHub 이슈용이다. 설정된 트래커가 달라 게시하지 않음');
  const result = tracker.issueComment(number, bodyFile, { markAttempt: true });
  if (!result.ok) fail(result.err);
  if (result.url) console.log(result.url);
}
