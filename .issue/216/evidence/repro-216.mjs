#!/usr/bin/env node
/*
 * #216 재현. 임시 저장소, 로컬 bare remote, 상태 파일을 쓰는 가짜 gh 로 issue-merge merge 를 돌린다.
 * 가짜 gh 의 pr merge 는 GitHub 문서의 자동 종료 규칙을 흉내 낸다. squash·merge 는 제목·본문·커밋,
 * rebase 는 본문·커밋에 닫기 문구가 있으면 이슈를 닫는다.
 *
 *   node repro-216.mjs <issue-merge.mjs 경로>
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(process.argv[2]);

const FAKE_GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const file = process.env.GH_STATE;
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, argv.join(' ') + '\n');
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const out = (v) => process.stdout.write(JSON.stringify(v) + '\n');
const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#([0-9]+)\b/i;
const git = (...a) => execFileSync('git', ['-C', process.env.ORIGIN, ...a], { encoding: 'utf8' }).trim();
if (argv[0] === 'api') {
  const reply = (s.api || {})[argv[1]];
  if (!reply || reply.fail) { process.stderr.write((reply && reply.fail) || 'gh: Not Found (HTTP 404)\n'); process.exit(1); }
  out(reply.body);
  process.exit(0);
}
switch (argv.slice(0, 2).join(' ')) {
  case 'pr view': out(s.pr); break;
  case 'pr checks': out([{ name: 'test', bucket: 'pass' }]); break;
  case 'pr merge': {
    if (s.pr.state === 'MERGED') { process.stderr.write('Pull request #42 was already merged\n'); process.exit(1); }
    if (s.mergeMode === 'unobserved') break;
    if (s.mergeMode === 'queue') { process.stdout.write('! Pull request #42 will be added to the merge queue for main when ready\n'); break; }
    const method = argv[3].slice(2);
    const commits = s.pr.commits.map((c) => c.messageHeadline + '\n\n' + c.messageBody);
    const sources = [s.pr.body, ...commits, ...(method === 'rebase' ? [] : [s.pr.title])];
    if (sources.some((t) => closing.test(t)) || s.pr.closingIssuesReferences.length) s.issueState = 'CLOSED';
    const tree = git('rev-parse', s.pr.headRefOid + '^{tree}');
    const base = git('rev-parse', 'refs/heads/main');
    const oid = execFileSync('git', ['-C', process.env.ORIGIN, '-c', 'user.name=gh', '-c', 'user.email=gh@x', 'commit-tree', tree, '-p', base, '-m', s.pr.title + ' (#42)'], { encoding: 'utf8' }).trim();
    git('update-ref', 'refs/heads/main', oid);
    s.pr.state = 'MERGED'; s.pr.mergeCommit = { oid }; save();
    if (s.mergeMode === 'crash') process.kill(process.ppid, 'SIGKILL');
    break;
  }
  case 'issue view': out({ number: 7, state: s.issueState, labels: [], comments: [] }); break;
}
`;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function world({ title = 'feat: work', body = '작업 요약', commitMessage = 'work', linked = [] } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'repro-216-'));
  const bin = path.join(tmp, 'bin');
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  const wt = path.join(tmp, 'wt');
  mkdirSync(bin);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, repo);
  writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/7-x', wt);
  writeFileSync(path.join(wt, 'b.txt'), 'work\n');
  git(wt, 'add', 'b.txt');
  git(wt, 'commit', '-q', '-m', commitMessage);
  git(wt, 'push', '-q', 'origin', 'feat/7-x');
  mkdirSync(path.join(repo, '.issue', '7', 'evidence'), { recursive: true });
  writeFileSync(path.join(repo, '.issue', '7', 'evidence', 'comment.md'), '# report\n');
  writeFileSync(path.join(bin, 'gh'), FAKE_GH);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const stateFile = path.join(tmp, 'gh-state.json');
  const log = path.join(tmp, 'gh.log');
  const [headline, ...rest] = commitMessage.split('\n');
  const state = {
    pr: {
      number: 42, state: 'OPEN', headRefName: 'feat/7-x', baseRefName: 'main',
      headRefOid: git(wt, 'rev-parse', 'HEAD'), baseRefOid: git(repo, 'rev-parse', 'HEAD'),
      title, body, commits: [{ messageHeadline: headline, messageBody: rest.join('\n').trim() }], mergeCommit: null,
      closingIssuesReferences: linked.map((number) => ({ number })),
    },
    issueState: 'OPEN',
    mergeMode: 'normal',
  };
  writeFileSync(stateFile, JSON.stringify(state));
  const env = { ...process.env, HOME: tmp, GH_STATE: stateFile, GH_LOG: log, ORIGIN: origin, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const patch = (p) => writeFileSync(stateFile, JSON.stringify({ ...read(), ...p }));
  const cli = (...args) => {
    rmSync(log, { force: true });
    const r = spawnSync('node', [SCRIPT, ...args], { cwd: repo, env, encoding: 'utf8' });
    let calls = [];
    try { calls = readFileSync(log, 'utf8').split('\n').filter((c) => /^pr merge/.test(c)); } catch { /* 호출 없음 */ }
    return { code: r.status, signal: r.signal, stdout: r.stdout.trim(), stderr: r.stderr.trim(), merges: calls };
  };
  const approve = () => {
    const f = path.join(tmp, 'batch.txt');
    writeFileSync(f, `MERGE-BATCH pr=#42 head=${read().pr.headRefOid} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
    return cli('approve', '--operation', 'pr-merge', '--batch-file', f);
  };
  const merge = (method = 'squash') => cli('merge', '--pr', '42', '--head', read().pr.headRefOid, '--method', method);
  return { tmp, repo, origin, read, patch, approve, merge, done: () => rmSync(tmp, { recursive: true, force: true }) };
}

const pick = (r) => {
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* stderr 만 있는 실패 */ }
  const keep = json && Object.fromEntries(Object.entries(json).filter(([k]) => [
    'merged', 'held', 'holdCode', 'cause', 'mergeObserved', 'mergeCommit', 'reconciled', 'recoveryRequired',
    'triggerSources', 'issueState', 'issueAutoClosed', 'verifiedBase', 'baseAtMerge', 'baseRaced', 'governance',
  ].includes(k)));
  return { exit: r.code, signal: r.signal ?? undefined, ghMergeCalls: r.merges.length, out: keep ?? r.stderr.split('\n').at(-1) };
};

function scenario(name, opts, body) {
  const w = world(opts);
  try {
    const approved = w.approve();
    if (approved.code !== 0) throw new Error(`approve 실패: ${approved.stdout} ${approved.stderr}`);
    console.log(`\n## ${name}`);
    body(w);
  } finally {
    w.done();
  }
}

const show = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);

scenario('T60 gh pr merge 가 exit 0 인데 PR 이 MERGED 로 관측되지 않음', {}, (w) => {
  w.patch({ mergeMode: 'unobserved' });
  show('merge', pick(w.merge()));
});

scenario('T55 merge API 성공 직후 로컬 프로세스가 죽은 뒤 재실행', {}, (w) => {
  w.patch({ mergeMode: 'crash' });
  show('1차(kill)', pick(w.merge()));
  w.patch({ mergeMode: 'normal' });
  show('재실행', pick(w.merge()));
});

for (const method of ['squash', 'merge', 'rebase']) {
  scenario(`T61 ${method}: PR 제목에 닫기 문구`, { title: 'fix: closes #7' }, (w) => {
    show('merge', pick(w.merge(method)));
    show('이슈 상태', w.read().issueState);
  });
  scenario(`T61 ${method}: 커밋 메시지에 닫기 문구`, { commitMessage: 'work\n\nFixes #7' }, (w) => {
    show('merge', pick(w.merge(method)));
    show('이슈 상태', w.read().issueState);
  });
  scenario(`T61 ${method}: 닫기 문구 없음`, {}, (w) => {
    show('merge', pick(w.merge(method)));
    show('이슈 상태', w.read().issueState);
  });
}

scenario('T61 squash: 이슈를 PR 에 수동 연결(Development)', { linked: [7] }, (w) => {
  show('merge', pick(w.merge()));
  show('이슈 상태', w.read().issueState);
});

scenario('base race: gh 가 본 base 보다 원격 base 가 앞섬(앞선 PR merge, 충돌 없음)', {}, (w) => {
  git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'other merge');
  git(w.repo, 'push', '-q', 'origin', 'main');
  show('원격 base', git(w.origin, 'rev-parse', 'refs/heads/main'));
  show('merge', pick(w.merge()));
});

scenario('base race: 원격 base 가 이 PR 과 충돌하게 앞섬', {}, (w) => {
  writeFileSync(path.join(w.repo, 'b.txt'), 'other side\n');
  git(w.repo, 'add', 'b.txt');
  git(w.repo, 'commit', '-q', '-m', 'conflicting merge');
  git(w.repo, 'push', '-q', 'origin', 'main');
  show('merge', pick(w.merge()));
  show('원격 main 이 이 PR 을 포함', git(w.origin, 'log', '--format=%s', 'refs/heads/main').split('\n'));
});

scenario('merge queue·branch protection 조회', {}, (w) => {
  w.patch({ api: {
    'repos/{owner}/{repo}/branches/main': { body: { name: 'main', protected: true } },
    'repos/{owner}/{repo}/branches/main/protection/required_status_checks': { body: { strict: true, contexts: ['test'] } },
    'repos/{owner}/{repo}/rules/branches/main': { body: [] },
    graphql: { fail: 'HTTP 502: Bad Gateway\n' },
  } });
  show('merge', pick(w.merge()));
});

scenario('merge queue 가 켜진 저장소', {}, (w) => {
  w.patch({ mergeMode: 'queue', api: {
    'repos/{owner}/{repo}/branches/main': { body: { name: 'main', protected: false } },
    'repos/{owner}/{repo}/rules/branches/main': { body: [{ type: 'merge_queue', parameters: {} }, { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false } }] },
    graphql: { body: { data: { repository: { mergeQueue: { id: 'MQ_1' } } } } },
  } });
  show('merge', pick(w.merge()));
});
