import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(process.argv[2]);
const script = path.join(root, 'skills/issue-merge/scripts/issue-merge.mjs');
const { canonicalJsonBytes } = await import(path.join(root, 'skills/issue-merge/scripts/issue-phase-contract.mjs'));
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'probe-230-')));
const repo = path.join(dir, 'repo');
const wts = path.join(dir, 'wts');
const target = path.join(wts, 'repo-issue-7');
const other = path.join(wts, 'repo-issue-8');
mkdirSync(repo); mkdirSync(wts);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
git('worktree', 'add', '-q', '-b', 'feat/7-x', target);
git('worktree', 'add', '-q', '-b', 'feat/8-y', other);
const head = git('rev-parse', 'HEAD');

const phase = (phaseId, data) => {
  const req = path.join(dir, 'req.json');
  writeFileSync(req, canonicalJsonBytes({ apiVersion: 'issue-phase/v1', contractId: 'issue-merge-phase-api-v1', phaseId, checkpoint: { id: 'probe', attempt: 1 }, data }));
  const r = spawnSync(process.execPath, [script, 'phase', '--request', req], { encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 3) return { exit: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
  const out = JSON.parse(r.stdout);
  return { exit: r.status, holdCode: out.data?.holdCode ?? null, classification: out.proposedEffect?.classification ?? null, approvalId: out.proposedEffect?.approvalId ?? null };
};

const show = (label, data, result) => console.log(`## ${label}\nrequest.data = ${JSON.stringify(data)}\nresult      = ${JSON.stringify(result)}\n`);

const push = { action: 'push', autoProceed: true, branch: 'feat/7-x', conflictAttempt: 1, criticBlocking: 0, criticVerdict: 'proceed', criticWarnings: 0, pathDecisions: 0, worktree: target };
show('1. critic PASS 자동 해소 push 의 효과 분류', push, phase('issue-merge.resolve-review', push));

const cleanup = { subcheckpoint: 'cleanup', issue: 7, integrationPassed: true, issueClosed: true, branch: 'feat/7-x', repositoryRoot: realpathSync(repo), worktreeRoot: wts, worktree: target, registeredWorktree: target, autoProceed: true };
const legacy = { ...cleanup, cleanupAuto: true };
show('2a. cleanupAuto: true (대상 정보 없는 판정)', legacy, phase('issue-merge.close-cleanup', legacy));
const otherJudgment = { ...cleanup, cleanupAuto: { auto: true, worktree: other, headSha: head } };
show('2b. 다른 워크트리(repo-issue-8)의 dry-run 판정을 repo-issue-7 정리에 붙임', otherJudgment, phase('issue-merge.close-cleanup', otherJudgment));
const staleHead = { ...cleanup, cleanupAuto: { auto: true, worktree: target, headSha: '0'.repeat(40) } };
show('2c. 같은 워크트리지만 판정 이후 HEAD 가 바뀐 판정', staleHead, phase('issue-merge.close-cleanup', staleHead));
const matching = { ...cleanup, cleanupAuto: { auto: true, worktree: target, headSha: head } };
show('2d. 대상 워크트리·HEAD 와 일치하는 판정', matching, phase('issue-merge.close-cleanup', matching));

const dry = spawnSync(process.execPath, [script, 'cleanup', '--worktree', target, '--branch', 'feat/7-x', '--dry-run'], { cwd: repo, encoding: 'utf8' });
let keys = null; try { keys = Object.keys(JSON.parse(dry.stdout)); } catch {}
console.log(`## 3. cleanup --dry-run 출력 필드\n${JSON.stringify(keys)}\n`);
rmSync(dir, { recursive: true, force: true });
