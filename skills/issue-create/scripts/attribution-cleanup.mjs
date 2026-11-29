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
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { stripAttribution } from './issue-media.mjs';

function gh(args, input) {
  const res = spawnSync('gh', args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) {
    console.error(`✗ gh ${args.join(' ')} 실패: ${(res.stderr || res.error?.message || '').trim()}`);
    process.exit(1);
  }
  return res.stdout;
}

function listJson(path, jq) {
  return gh(['api', '--paginate', path, '--jq', `.[] | ${jq}`])
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function collectTargets(repo) {
  const issues = listJson(`repos/${repo}/issues?state=all&per_page=100`, '{number, url: .html_url, pr: (.pull_request != null), body}')
    .map((item) => ({
      kind: item.pr ? 'pr' : 'issue',
      ref: `#${item.number}`,
      url: item.url,
      apiPath: `repos/${repo}/issues/${item.number}`,
      body: item.body,
    }));
  const comments = listJson(`repos/${repo}/issues/comments?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'comment',
      ref: `comment ${item.id}`,
      url: item.url,
      apiPath: `repos/${repo}/issues/comments/${item.id}`,
      body: item.body,
    }));
  const reviews = issues
    .filter((target) => target.kind === 'pr')
    .flatMap((pr) => listJson(`repos/${repo}/pulls/${pr.ref.slice(1)}/reviews?per_page=100`, '{id, url: .html_url, body}')
      .map((item) => ({
        kind: 'review',
        ref: `review ${item.id}`,
        url: item.url,
        apiPath: `repos/${repo}/pulls/${pr.ref.slice(1)}/reviews/${item.id}`,
        method: 'PUT',
        body: item.body,
      })));
  const reviewComments = listJson(`repos/${repo}/pulls/comments?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'review-comment',
      ref: `review-comment ${item.id}`,
      url: item.url,
      apiPath: `repos/${repo}/pulls/comments/${item.id}`,
      body: item.body,
    }));
  const releases = listJson(`repos/${repo}/releases?per_page=100`, '{id, url: .html_url, body}')
    .map((item) => ({
      kind: 'release',
      ref: `release ${item.id}`,
      url: item.url,
      apiPath: `repos/${repo}/releases/${item.id}`,
      body: item.body,
    }));
  return [...issues, ...comments, ...reviews, ...reviewComments, ...releases]
    .map((target) => ({ ...target, ...stripAttribution(target.body ?? '') }))
    .filter((target) => target.removed.length);
}

function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const repoIndex = argv.indexOf('--repo');
  const repo = repoIndex >= 0 ? argv[repoIndex + 1] : '{owner}/{repo}';
  const unknown = argv.filter((arg, index) => arg !== '--apply' && (repoIndex < 0 || (index !== repoIndex && index !== repoIndex + 1)));
  if (unknown.length || !repo || repo.startsWith('--')) {
    console.error('Usage: node attribution-cleanup.mjs [--apply] [--repo owner/name]');
    process.exit(1);
  }

  const targets = collectTargets(repo);
  for (const target of targets) {
    console.log(`${target.kind.padEnd(7)} ${target.ref}  ${target.url}`);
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
