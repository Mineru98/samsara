import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';

const exec = promisify(execFile);
const sha = /^[a-f0-9]{40}$/i;
const ghRepo = process.env.GH_REPO?.replace(/^github\.com\//, '');

async function request(endpoint, includeHeaders = false) {
  const { stdout } = await exec('gh', ['api', endpoint, '--hostname', 'github.com', ...(includeHeaders ? ['--include'] : [])], { timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  if (!includeHeaders) return JSON.parse(stdout);
  const separator = /\r?\n\r?\n/.exec(stdout);
  if (!separator || !/^HTTP\/\S+ 2\d\d\b/.test(stdout)) throw new Error('invalid response headers');
  const headers = stdout.slice(0, separator.index);
  const links = headers.split(/\r?\n/).filter(line => /^link:/i.test(line));
  const next = [];
  for (const link of links) {
    for (const part of link.replace(/^link:\s*/i, '').split(',')) {
      const match = /^\s*<([^>]+)>\s*;\s*rel="([^"]+)"\s*$/i.exec(part);
      if (!match) throw new Error('invalid pagination link');
      if (match[2].toLowerCase().split(/\s+/).includes('next')) next.push(match[1]);
    }
  }
  if (next.length > 1) throw new Error('duplicate next link');
  return { items: JSON.parse(stdout.slice(separator.index + separator[0].length)), next: next[0] };
}

async function pages(endpoint, valid) {
  const scan = async () => {
    const all = [];
    for (let page = 1; page <= 100; page++) {
      const { items, next } = await request(`${endpoint}?per_page=100&page=${page}`, true);
      if (!Array.isArray(items) || items.length > 100 || !items.every(valid)) throw new Error('invalid page');
      all.push(...items);
      if (!next) {
        if (items.length === 100) {
          const continuation = await request(`${endpoint}?per_page=100&page=${page + 1}`, true);
          if (!Array.isArray(continuation.items) || continuation.items.length !== 0 || continuation.next) throw new Error('incomplete pages');
          return { all, page, probed: true };
        }
        return { all, page, probed: false };
      }
      const url = new URL(next);
      if (url.protocol !== 'https:' || url.host !== 'api.github.com' || url.username || url.password || url.hash || url.pathname !== `/${endpoint}` || [...url.searchParams.keys()].length !== 2 || url.searchParams.getAll('per_page').length !== 1 || url.searchParams.get('per_page') !== '100' || url.searchParams.getAll('page').length !== 1 || url.searchParams.get('page') !== String(page + 1)) throw new Error('invalid next page');
    }
    throw new Error('incomplete pages');
  };
  const first = await scan();
  if ((first.page > 1 || first.probed) && JSON.stringify(first) !== JSON.stringify(await scan())) throw new Error('pages changed');
  return first.all;
}

async function snapshot(repo, number) {
  const pr = await request(`repos/${repo}/pulls/${number}`);
  if (pr.number !== number || pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() || !sha.test(pr.head?.sha ?? '') || !sha.test(pr.base?.sha ?? '') || typeof pr.base?.ref !== 'string' || !pr.base.ref.trim()) throw new Error('invalid PR');
  return { head: pr.head.sha, base: pr.base.sha, baseRef: pr.base.ref };
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const validOwned = value => Array.isArray(value) && value.length > 0 && value.every(positive) && new Set(value).size === value.length;

async function additional(batch, expectedPath, claimPath) {
  try {
    const expected = JSON.parse(await readFile(expectedPath, 'utf8'));
    const claim = JSON.parse(await readFile(claimPath, 'utf8'));
    if (expected.repo !== batch.repo || claim.repo !== expected.repo || claim.base !== expected.base || typeof expected.base !== 'string' || !expected.base || typeof expected.correlationId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(expected.correlationId) || claim.correlationId !== expected.correlationId || !validOwned(expected.owned) || !validOwned(claim.reviewOwned) || JSON.stringify(claim.reviewOwned) !== JSON.stringify(expected.owned) || !Array.isArray(claim.rows) || !Array.isArray(claim.entries) || (process.env.GH_REPO && ghRepo !== batch.repo)) throw new Error('context mismatch');
    const rows = claim.rows.filter(row => row.kind === 'pr' && row.baseRef === expected.base && expected.owned.includes(row.issue));
    const result = [];
    for (const row of rows) {
      if (!positive(row.pr) || rows.filter(other => other.issue === row.issue || other.pr === row.pr).length !== 1) {
        process.stderr.write('동일 base 후보 중복 또는 잘못된 PR: 미확인\n');
        continue;
      }
      if (batch.prs.includes(row.pr) || !['MERGE', 'HOLD'].includes(row.verdict)) continue;
      const entries = claim.entries.filter(entry => entry.issue === row.issue && entry.pr === row.pr);
      if (entries.length !== 1 || !['waiting', 'blocked', 'ready', 'analyzing', 'preflight', 'resolving', 'reviewing', 'awaiting-approval', 'failed', 'recovery-required'].includes(entries[0].status)) continue;
      const details = [entries[0].holdReason, entries[0].statusReason, ...(Array.isArray(row.reasons) ? row.reasons : [])].filter(value => typeof value === 'string' && value.trim()).map(value => value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300));
      result.push({ number: row.pr, expectedBase: expected.base, batchReason: `배치 이슈 #${row.issue} ${entries[0].status}${details.length ? `: ${details.join(' / ')}` : ''}` });
    }
    return result;
  } catch {
    process.stderr.write('승인표 밖 배치 PR 범위 미확인: claim 대조 실패\n');
    return [];
  }
}

async function main() {
  if (![3, 5].includes(process.argv.length)) throw new Error('Usage: review-display.mjs BATCH.json [EXPECTED.json CLAIM.json]');
  const batch = JSON.parse(await readFile(process.argv[2], 'utf8'));
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(batch.repo ?? '') || batch.repo.split('/').some(part => part === '.' || part === '..') || !Array.isArray(batch.prs) || batch.prs.some(n => !Number.isSafeInteger(n) || n <= 0) || new Set(batch.prs).size !== batch.prs.length) throw new Error('Invalid batch');
  let judge;
  try { ({ judgeLabelEvidence: judge } = await import('../../pr-review/scripts/pr-labels.mjs')); } catch {}
  let trustedAuthorId = null;
  try {
    const { repoSettingsLocation } = await import('../../issue-merge/scripts/issue-settings.mjs');
    const { checkout } = repoSettingsLocation(process.cwd());
    const trust = JSON.parse(await readFile(join(checkout, '.issue', 'review-trust.json'), 'utf8'));
    if (trust.repo === batch.repo && (!process.env.GH_REPO || ghRepo === batch.repo) && positive(trust.trustedAuthorId)) trustedAuthorId = trust.trustedAuthorId;
  } catch {}
  const rows = [];
  const extra = process.argv.length === 5 ? await additional(batch, process.argv[3], process.argv[4]) : [];
  if (process.argv.length === 3) process.stderr.write('승인표 밖 배치 PR 범위 미확인: 독립 배치 정보 없음\n');
  for (const { number, batchReason, expectedBase } of [...batch.prs.map(number => ({ number, batchReason: '승인표 대상' })), ...extra]) {
    const prefix = `repos/${batch.repo}`;
    const row = { number, batchReason, head: null, base: null, baseRef: null, labels: null, comments: [], commentsComplete: false, trustedAuthorId, judgment: { status: 'undetermined' }, reason: '' };
    const failures = [];
    try {
      Object.assign(row, await snapshot(batch.repo, number));
      if (expectedBase && row.baseRef !== expectedBase) failures.push('배치 base 변경');
    } catch { failures.push('PR 조회 실패'); }
    try {
      const labels = await pages(`${prefix}/issues/${number}/labels`, item => typeof item?.name === 'string');
      if (new Set(labels.map(x => x.name)).size !== labels.length) throw new Error('duplicate labels');
      row.labels = labels.map(x => x.name);
    } catch { failures.push('라벨 조회 불완전'); }
    try {
      row.comments = await pages(`${prefix}/issues/${number}/comments`, c => Number.isSafeInteger(c?.id) && c.id > 0 && Number.isSafeInteger(c.user?.id) && c.user.id > 0 && typeof c.body === 'string');
      if (row.comments.some((c, i) => i > 0 && c.id <= row.comments[i - 1].id)) throw new Error('unordered comments');
      row.commentsComplete = true;
    } catch { row.commentsComplete = false; failures.push('댓글 조회 불완전'); }
    if (row.head) {
      try {
        const current = await snapshot(batch.repo, number);
        if (current.head !== row.head || current.base !== row.base || current.baseRef !== row.baseRef) failures.push('수집 중 PR 변경');
        Object.assign(row, current);
      } catch { failures.push('PR 재조회 실패'); }
    }
    if (!trustedAuthorId) failures.push('신뢰 계정 확인 실패');
    if (!judge) failures.push('판정 모듈 없음');
    if (judge && failures.length === 0) row.judgment = judge(row);
    if (row.judgment.status === 'undetermined') row.reason = `미판정: ${failures.join(', ') || '검토 근거 없음 또는 현재 상태와 불일치'}`;
    else if (row.judgment.labels.includes('review:human')) row.reason = 'review:human 사람 검토 필요';
    else if (row.judgment.labels.includes('review:blocked')) row.reason = 'review:blocked 검토 보류 (상세 사유 확인 불가)';
    else row.reason = 'review:stale 오래된 검토';
    rows.push(row);
  }
  rows.sort((a, b) => Number(b.judgment.status === 'determined' && b.judgment.labels.includes('review:human')) - Number(a.judgment.status === 'determined' && a.judgment.labels.includes('review:human')));
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
