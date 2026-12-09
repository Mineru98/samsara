import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { checkPrSnapshot, githubRequest, parsePrTarget } from './pr-snapshot.mjs';
import { collectLinkedIssues } from './linked-issues.mjs';

const exec = promisify(execFile);
const managed = new Set(['risk:low', 'risk:medium', 'risk:high', 'review:human', 'review:blocked', 'review:stale']);
const sha = /^[a-f0-9]{40}$/i;
const canonical = value => JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const sorted = values => [...values].sort();

async function mutate({ target, action, label }) {
  const endpoint = `repos/${target.repo}/issues/${target.number}/labels`;
  const args = action === 'add'
    ? ['api', '--method', 'POST', endpoint, '-f', `labels[]=${label}`]
    : ['api', '--method', 'DELETE', `${endpoint}/${encodeURIComponent(label)}`];
  args.push('--hostname', target.host);
  await exec('gh', args, { timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
}

async function postEvidence({ target, body }) {
  await exec('gh', ['api', '--method', 'POST', `repos/${target.repo}/issues/${target.number}/comments`, '-f', `body=${body}`, '--hostname', target.host], { timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
}

function validComment(c) {
  return Number.isSafeInteger(c?.id) && c.id > 0 && Number.isSafeInteger(c?.user?.id) && c.user.id > 0 && typeof c?.body === 'string';
}

export function judgeLabelEvidence({ head, base, baseRef, labels, comments, commentsComplete, trustedAuthorId } = {}) {
  const unknown = { status: 'undetermined' };
  if (!sha.test(head ?? '') || !sha.test(base ?? '') || typeof baseRef !== 'string' || !baseRef.trim() || !Array.isArray(labels) || labels.some(x => typeof x !== 'string') || !Array.isArray(comments) || commentsComplete !== true || !Number.isSafeInteger(trustedAuthorId) || trustedAuthorId <= 0) return unknown;
  if (comments.some(c => !validComment(c))) return unknown;
  const candidates = comments.filter(c => c.user.id === trustedAuthorId && c.body.includes('<!-- samsara-pr-labels:'));
  if (!candidates.length || new Set(candidates.map(c => c.id)).size !== candidates.length) return unknown;
  candidates.sort((a, b) => b.id - a.id);
  const match = /^<!-- samsara-pr-labels:v1 (\{[^\n]*\}) -->$/.exec(candidates[0].body);
  if (!match) return unknown;
  try {
    const evidence = JSON.parse(match[1]);
    if (Object.keys(evidence).sort().join(',') !== 'base,baseRef,head,labels' || evidence.head !== head || evidence.base !== base || evidence.baseRef !== baseRef || !Array.isArray(evidence.labels) || evidence.labels.some(x => !managed.has(x)) || canonical(evidence.labels) !== canonical(sorted(new Set(evidence.labels)))) return unknown;
    if (canonical(evidence.labels) !== canonical(sorted(new Set(labels.filter(x => managed.has(x))))) || evidence.labels.filter(x => x.startsWith('review:')).length !== 1 || evidence.labels.filter(x => x.startsWith('risk:')).length > 1) return unknown;
    return { status: 'determined', labels: evidence.labels };
  } catch { return unknown; }
}

async function current(target, request) {
  const pr = await request({ path: `repos/${target.repo}/pulls/${target.number}` });
  if (pr?.number !== target.number || !['open', 'closed'].includes(pr.state) || pr.base?.repo?.full_name?.toLowerCase() !== target.repo.toLowerCase() || !sha.test(pr.base?.sha ?? '') || typeof pr.base?.ref !== 'string' || !pr.base.ref.trim() || !sha.test(pr.head?.sha ?? '') || typeof pr.title !== 'string' || (pr.body !== null && typeof pr.body !== 'string') || !Number.isSafeInteger(pr.changed_files) || pr.changed_files < 0) throw new Error('Invalid PR response');
  const labels = [];
  for (let page = 1; ; page++) {
    if (page > 100) throw new Error('Too many label pages');
    const items = await request({ path: `repos/${target.repo}/issues/${target.number}/labels?per_page=100&page=${page}` });
    if (!Array.isArray(items) || items.length > 100 || items.some(item => typeof item?.name !== 'string')) throw new Error('Invalid label response');
    labels.push(...items.map(item => item.name));
    if (items.length < 100) break;
  }
  return { state: pr.state, base: pr.base.sha, baseRef: pr.base.ref, head: pr.head.sha, title: pr.title, body: pr.body, changedFiles: pr.changed_files, labels: new Set(labels.filter(label => managed.has(label))) };
}

function desired(report, stale) {
  const labels = [];
  const risk = report.risk;
  if (!stale && report.completeness === 'complete' && report.reviewScope === 'full' && Array.isArray(report.verification?.missing) && report.verification.missing.length === 0 && Array.isArray(report.verification.executed) && report.verification.executed.length > 0 && report.verification.executed.every(item => typeof item?.source === 'string' && item.source.trim() && typeof item?.command === 'string' && item.command.trim() && typeof item?.result === 'string' && item.result.trim().toLowerCase() === 'passed') && typeof risk?.basis === 'string' && risk.basis.trim() && risk.basis.trim().toLowerCase() !== 'unknown' && ['low', 'medium', 'high'].includes(risk.level)) labels.push(`risk:${risk.level}`);
  labels.push(stale ? 'review:stale' : report.blocking?.status === 'present' ? 'review:blocked' : 'review:human');
  return labels;
}

export async function previewLabels(report, { request = githubRequest } = {}) {
  const target = { ...parsePrTarget(report?.target?.number, report?.target?.repo), host: 'github.com' };
  const originalRequest = request;
  request = args => originalRequest({ ...args, host: target.host });
  if (!sha.test(report.base?.sha ?? '') || !sha.test(report.head?.sha ?? '')) throw new Error('Invalid report SHA');
  const snapshot = report.snapshot;
  if (!snapshot || snapshot.target?.repo?.toLowerCase() !== target.repo.toLowerCase() || snapshot.target?.number !== target.number || snapshot.base?.sha !== report.base.sha || typeof snapshot.base?.ref !== 'string' || !snapshot.base.ref.trim() || snapshot.base.ref !== report.base.ref || snapshot.head?.sha !== report.head.sha || typeof snapshot.title !== 'string' || (snapshot.body !== null && typeof snapshot.body !== 'string') || !Number.isSafeInteger(snapshot.changedFiles) || snapshot.linkedIssues?.status !== 'complete') throw new Error('Report snapshot unavailable');
  const live = await current(target, request);
  if (live.state !== 'open') throw new Error('PR is not open');
  const linkedIssues = await collectLinkedIssues(target, request);
  if (linkedIssues.status !== 'complete') throw new Error('Linked issues unavailable');
  const baseline = { target, base: { sha: live.base, ref: live.baseRef }, head: { sha: live.head }, title: live.title, body: live.body, changedFiles: live.changedFiles, linkedIssues };
  const snapshotChanged = snapshot.base.sha !== baseline.base.sha || snapshot.base.ref !== baseline.base.ref || snapshot.head.sha !== baseline.head.sha || snapshot.title !== baseline.title || snapshot.body !== baseline.body || snapshot.changedFiles !== baseline.changedFiles || canonical(snapshot.linkedIssues) !== canonical(baseline.linkedIssues);
  const freshness = await checkPrSnapshot(snapshot, { request });
  if (freshness.status === 'unavailable' || (!snapshotChanged && freshness.status !== 'stale' && !['current', 'stale'].includes(report.freshness?.status))) throw new Error('Report freshness unavailable');
  const baselineStatus = (await checkPrSnapshot(baseline, { request })).status;
  if (baselineStatus !== 'current') throw new Error(`Preview freshness ${baselineStatus}`);
  const goal = new Set(desired(report, snapshotChanged || report.freshness?.status === 'stale' || freshness.status === 'stale'));
  const preview = { version: 3, target, base: live.base, head: live.head, snapshot: baseline, before: sorted(live.labels), add: sorted([...goal].filter(label => !live.labels.has(label))), remove: sorted([...live.labels].filter(label => !goal.has(label))) };
  return { preview, approval: digest(preview) };
}

function validatePreview(preview, approval) {
  if (!preview || typeof approval !== 'string' || !/^[a-f0-9]{64}$/.test(approval) || digest(preview) !== approval || preview.version !== 3 || preview.target?.host !== 'github.com') throw new Error('Invalid approval');
  const target = { ...parsePrTarget(preview.target?.number, preview.target?.repo), host: preview.target.host };
  if (!sha.test(preview.base ?? '') || !sha.test(preview.head ?? '') || preview.snapshot?.target?.repo !== target.repo || preview.snapshot?.target?.number !== target.number || preview.snapshot?.base?.sha !== preview.base || typeof preview.snapshot?.base?.ref !== 'string' || !preview.snapshot.base.ref.trim() || preview.snapshot?.head?.sha !== preview.head || typeof preview.snapshot?.title !== 'string' || (preview.snapshot.body !== null && typeof preview.snapshot.body !== 'string') || !Number.isSafeInteger(preview.snapshot.changedFiles) || preview.snapshot.linkedIssues?.status !== 'complete') throw new Error('Invalid preview snapshot');
  for (const key of ['before', 'add', 'remove']) {
    const list = preview[key];
    if (!Array.isArray(list) || list.some(label => !managed.has(label)) || canonical(list) !== canonical(sorted(new Set(list)))) throw new Error('Invalid preview labels');
  }
  const before = new Set(preview.before);
  if (preview.add.some(label => before.has(label)) || preview.remove.some(label => !before.has(label))) throw new Error('Invalid preview difference');
  const goal = new Set([...before].filter(label => !preview.remove.includes(label)).concat(preview.add));
  if ([...goal].filter(label => label.startsWith('risk:')).length > 1 || [...goal].filter(label => label.startsWith('review:')).length !== 1) throw new Error('Invalid preview goal');
  return { target, before, goal };
}

export async function applyLabels(preview, approval, { request = githubRequest, write = mutate, postComment = postEvidence, lockRoot = path.join(os.homedir(), '.cache', 'samsara', 'pr-labels') } = {}) {
  const { target, before, goal } = validatePreview(preview, approval);
  const originalRequest = request;
  request = args => originalRequest({ ...args, host: target.host });
  await mkdir(lockRoot, { recursive: true, mode: 0o700 });
  const lock = path.join(lockRoot, digest({ repo: target.repo.toLowerCase(), number: target.number }));
  try { await mkdir(lock, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') return { status: 'busy', applied: [] }; throw error; }
  const applied = [];
  let attempted = false;
  try {
    let live = await current(target, request);
    const stale = async () => {
      if (live.state !== 'open' || live.base !== preview.base || live.baseRef !== preview.snapshot.base.ref || live.head !== preview.head) return true;
      const freshness = await checkPrSnapshot(preview.snapshot, { request });
      if (freshness.status === 'unavailable') throw new Error('Preview freshness unavailable');
      return freshness.status === 'stale';
    };
    if (await stale()) return { status: 'stale', applied };
    const sameLabels = (left, right) => canonical(sorted(left)) === canonical(sorted(right));
    const expected = new Set(sameLabels(live.labels, goal) ? goal : before);
    const conflict = () => !sameLabels(live.labels, expected);
    if (conflict()) return { status: 'conflict', applied };
    for (const label of preview.add) {
      const item = await request({ path: `repos/${target.repo}/labels/${encodeURIComponent(label)}` });
      if (item?.name !== label) throw new Error('Required label unavailable');
    }
    live = await current(target, request);
    if (await stale()) return { status: 'stale', applied };
    if (conflict()) return { status: 'conflict', applied };
    for (const [action, list] of [['remove', preview.remove], ['add', preview.add]]) {
      for (const label of list) {
        if (live.labels.has(label) === (action === 'add')) continue;
        attempted = true;
        await write({ target, action, label });
        applied.push({ action, label });
        if (action === 'add') expected.add(label); else expected.delete(label);
        live = await current(target, request);
        if (await stale()) return { status: 'stale', applied };
        if (sameLabels(live.labels, goal)) break;
        if (conflict()) return { status: 'conflict', applied };
      }
    }
    live = await current(target, request);
    if (await stale()) return { status: 'stale', applied };
    if (canonical(sorted(live.labels)) !== canonical(sorted(goal))) return { status: 'conflict', applied };
    let evidenced = false;
    if (applied.length === 0) {
      const user = await request({ path: 'user' });
      if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw new Error('Invalid authenticated user');
      let comments = [];
      for (let pass = 0; pass < 2; pass++) {
        const scanned = [];
        for (let page = 1; ; page++) {
          const items = await request({ path: `repos/${target.repo}/issues/${target.number}/comments?per_page=100&page=${page}` });
          if (!Array.isArray(items) || items.length > 100 || items.some(c => !validComment(c))) throw new Error('Cannot safely inspect comments');
          for (const item of items) {
            if (scanned.length && item.id <= scanned.at(-1).id) throw new Error('Cannot safely inspect comments');
            scanned.push({ id: item.id, user: { id: item.user.id }, body: item.body });
          }
          if (items.length < 100) break;
        }
        if (pass === 1 && canonical(scanned) !== canonical(comments)) throw new Error('Comments changed during inspection');
        comments = scanned;
        if (comments.length < 100) break;
      }
      evidenced = judgeLabelEvidence({ head: preview.head, base: preview.base, baseRef: preview.snapshot.base.ref, labels: sorted(goal), comments, commentsComplete: true, trustedAuthorId: user.id }).status === 'determined';
    }
    if (!evidenced) {
      live = await current(target, request);
      if (await stale()) return { status: 'stale', applied };
      if (!sameLabels(live.labels, goal)) return { status: 'conflict', applied };
      attempted = true;
      await postComment({ target, body: `<!-- samsara-pr-labels:v1 ${canonical({ head: preview.head, base: preview.base, baseRef: preview.snapshot.base.ref, labels: sorted(goal) })} -->` });
    }
    live = await current(target, request);
    if (await stale()) return { status: 'stale', applied };
    if (!sameLabels(live.labels, goal)) return { status: 'conflict', applied };
    return { status: 'success', applied };
  } catch {
    return { status: attempted ? 'partial_failure' : 'failure', applied, uncertain: attempted };
  } finally {
    await rmdir(lock);
  }
}

async function main() {
  const [command, file, approval] = process.argv.slice(2);
  if (!file || !['preview', 'apply'].includes(command) || (command === 'preview' && approval) || (command === 'apply' && !approval)) throw new Error('Usage: pr-labels.mjs preview REPORT | apply PREVIEW APPROVAL');
  const input = JSON.parse(await readFile(file, 'utf8'));
  const result = command === 'preview' ? await previewLabels(input) : await applyLabels(input.preview, approval);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (command === 'apply' && result.status !== 'success') process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
