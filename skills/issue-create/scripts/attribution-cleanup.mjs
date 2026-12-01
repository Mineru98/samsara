#!/usr/bin/env node
/**
 * attribution-cleanup.mjs — 이미 GitHub 에 올라간 이슈·PR 본문, 이슈·PR 코멘트,
 * PR 리뷰 본문, 리뷰 코멘트, 릴리즈 노트에서 Claude Code attribution 푸터·세션 링크 줄만 찾아 지운다.
 *
 *   node attribution-cleanup.mjs                    # 검색·dry-run. 아무것도 바꾸지 않는다
 *   node attribution-cleanup.mjs --apply            # 사용자 승인 뒤. 해당 줄만 지워 다시 올린다
 *   node attribution-cleanup.mjs --repo owner/name  # 다른 저장소
 *
 * PR 본문까지 다뤄야 해서 GitHub 전용이다. gh 로그인이 필요하다.
 */
import process from 'node:process';
import { run } from './issue-common.mjs';
import { redact } from './issue-redact.mjs';
import { stripAttribution } from './issue-media.mjs';

// --paginate 는 저장소 크기에 비례해 오래 걸리므로 gh 기본 상한보다 넉넉히 둔다.
const PAGINATE_TIMEOUT_MS = 10 * 60_000;

function gh(args, input) {
  const timeout = args.includes('--paginate') ? PAGINATE_TIMEOUT_MS : undefined;
  const res = run('gh', args, { input, maxBuffer: 256 * 1024 * 1024, timeout });
  if (res.code !== 0) {
    console.error(`✗ gh ${args.join(' ')} 실패: ${res.err || `exit ${res.code}`}`);
    process.exit(1);
  }
  return res.out;
}

function jsonLines(args) {
  return gh(args)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      let item;
      try { item = JSON.parse(line); } catch { item = null; }
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        console.error(`✗ gh ${args.slice(0, 3).join(' ')} 응답이 예상한 객체 모양이 아니다: ${line.slice(0, 80)}`);
        process.exit(1);
      }
      return item;
    });
}

function listJson(path, jq) {
  return jsonLines(['api', '--paginate', path, '--jq', `.[] | ${jq}`]);
}

const REVIEW_FIELDS = '{id, url: .html_url, body}';
const REVIEWS_QUERY = `query($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number reviews(first: 100) { pageInfo { hasNextPage } nodes { databaseId url body } } }
    }
  }
}`;

// PR 마다 REST 로 리뷰를 부르면 PR 수만큼 호출이 늘어난다. GraphQL 로 PR 100개씩 리뷰를 함께 받고,
// 리뷰가 100개를 넘는 PR 만 REST 로 다시 받는다.
function listReviews(repo) {
  const [owner, name] = repo.split('/');
  const field = (key, value) => [value?.startsWith('{') ? '-F' : '-f', `${key}=${value}`];
  return jsonLines([
    'api', 'graphql', '--paginate', ...field('owner', owner), ...field('repo', name), '-f', `query=${REVIEWS_QUERY}`,
    '--jq', '.data.repository.pullRequests.nodes[] | {number, more: .reviews.pageInfo.hasNextPage, reviews: [.reviews.nodes[] | {id: .databaseId, url, body}]}',
  ]).flatMap((pr) => {
    if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || !Array.isArray(pr.reviews)) {
      console.error(`✗ gh api graphql 응답의 PR 항목에 number·reviews 가 없다: ${JSON.stringify(pr).slice(0, 80)}`);
      process.exit(1);
    }
    return (pr.more === true ? listJson(`repos/${repo}/pulls/${pr.number}/reviews?per_page=100`, REVIEW_FIELDS) : pr.reviews)
      .map((review) => ({ ...review, number: pr.number }));
  });
}

function collectTargets(repo) {
  const issues = listJson(`repos/${repo}/issues?state=all&per_page=100`, '{number, url: .html_url, pr: (.pull_request != null), body}')
    .map((item) => ({
      kind: item.pr ? 'pr' : 'issue',
      id: item.number,
      url: item.url,
      collectionPath: `repos/${repo}/issues`,
      body: item.body,
    }));
  const comments = listJson(`repos/${repo}/issues/comments?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'comment',
      id: item.id,
      url: item.url,
      collectionPath: `repos/${repo}/issues/comments`,
      body: item.body,
    }));
  const reviews = listReviews(repo)
    .map((item) => ({
      kind: 'review',
      id: item.id,
      url: item.url,
      collectionPath: `repos/${repo}/pulls/${item.number}/reviews`,
      method: 'PUT',
      body: item.body,
    }));
  const reviewComments = listJson(`repos/${repo}/pulls/comments?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'review-comment',
      id: item.id,
      url: item.url,
      collectionPath: `repos/${repo}/pulls/comments`,
      body: item.body,
    }));
  const releases = listJson(`repos/${repo}/releases?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'release',
      id: item.id,
      url: item.url,
      collectionPath: `repos/${repo}/releases`,
      body: item.body,
    }));
  return [...issues, ...comments, ...reviews, ...reviewComments, ...releases]
    .map((target) => ({ ...target, ...stripAttribution(target.body ?? '') }))
    .filter((target) => {
      if (!target.removed.length) return false;
      if (Number.isSafeInteger(target.id) && target.id > 0) return true;
      const id = target.id && typeof target.id === 'object'
        ? JSON.stringify(target.id).slice(0, 80)
        : (target.id ?? '없음');
      console.error(`! ${target.kind} 건너뜀: id(${id})가 올바르지 않아 수정할 경로를 만들 수 없다 ${target.url ?? ''}`.trimEnd());
      return false;
    })
    .map((target) => {
      const refPrefix = target.kind === 'issue' || target.kind === 'pr' ? '#' : `${target.kind} `;
      return { ...target, ref: `${refPrefix}${target.id}`, apiPath: `${target.collectionPath}/${target.id}` };
    });
}

const KIND_WIDTH = 'review-comment'.length;

const USAGE = `사용법: node attribution-cleanup.mjs [--apply] [--repo owner/name]

  (옵션 없음)  attribution 줄을 찾아 보여 주기만 한다 (dry-run)
  --apply      사용자 승인 뒤 해당 줄만 지워 다시 올린다
  --repo       다른 저장소 (기본: 현재 디렉터리의 origin)`;

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const apply = argv.includes('--apply');
  const repoIndex = argv.indexOf('--repo');
  const repo = repoIndex >= 0 ? argv[repoIndex + 1] : '{owner}/{repo}';
  const unknown = argv.filter((arg, index) => arg !== '--apply' && (repoIndex < 0 || (index !== repoIndex && index !== repoIndex + 1)));
  if (unknown.length || !repo || repo.startsWith('--')) {
    console.error(`✗ ${unknown.length ? `알 수 없는 인자: ${redact(unknown.join(' '))}` : '--repo 에 owner/name 이 필요하다'}\n\n${USAGE}`);
    process.exit(2);
  }

  const targets = collectTargets(repo);
  for (const target of targets) {
    console.log(`${target.kind.padEnd(KIND_WIDTH)} ${target.ref}  ${target.url}`);
    for (const item of target.removed) console.log(`    ${item.line}행: ${item.text}`);
  }
  console.log(`FOUND=${targets.length}`);
  if (!apply) {
    console.log('(dry-run) 아무것도 바꾸지 않았다. 승인받은 뒤 --apply 로 다시 실행한다.');
    return;
  }
  for (const target of targets) {
    gh(['api', '-X', target.method ?? 'PATCH', target.apiPath, '--input', '-', '--silent'], JSON.stringify({ body: target.text }));
    console.log(`✓ ${target.ref} 정리`);
  }
  console.log(`APPLIED=${targets.length}`);
}

main();
