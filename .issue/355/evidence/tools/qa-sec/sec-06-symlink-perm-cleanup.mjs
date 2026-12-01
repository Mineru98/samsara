// qa-sec S6: symlink 방어(journal·lock·approvals·cleanup 경로), 파일 권한(umask 0), cleanup 대상 검증 (#203 #202 #208 #264 T37)
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, REPO } from './world.mjs';
const out = []; const rec = (id, ok, note) => { out.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${note}`); };
const brief = (r) => `exit=${r.code} mut=${JSON.stringify(r.calls.filter((c) => /^pr merge|^issue close/.test(c)))} out=${(r.stdout || r.stderr).replace(/\s+/g, ' ').slice(0, 240)}`;
const files = (d) => (existsSync(d) ? readdirSync(d) : []);

// A: samsara/journal 이 symlink
for (const link of ['journal', 'locks', '.']) {
  const w = world(); w.approveMerge();
  const sd = path.join(w.common, 'samsara'); const outside = path.join(w.tmp, 'outside'); mkdirSync(outside);
  if (link === '.') { // samsara 전체를 바깥 디렉터리 symlink 로
    const moved = path.join(w.tmp, 'samsara-moved'); renameSync(sd, moved); symlinkSync(moved, sd);
  } else { rmSync(path.join(sd, link), { recursive: true, force: true }); symlinkSync(outside, path.join(sd, link)); }
  const r = w.merge();
  const target = link === '.' ? path.join(w.tmp, 'samsara-moved') : outside;
  const wrote = link === '.' ? files(path.join(target, 'journal')).length + files(path.join(target, 'locks')).length : files(outside).length;
  rec(`A-${link} samsara/${link} 가 symlink 면 merge 가 실행되지 않고 바깥에 쓰지 않음`, r.code !== 0 && !w.mutations(r.calls).length && (link === '.' ? true : wrote === 0), `${brief(r)} outsideFiles=${wrote}`);
  w.done();
}
// B: journal 레코드 파일이 symlink (읽기 follow 금지)
{ const w = world(); w.approveMerge(); w.merge(); const jd = path.join(w.common, 'samsara/journal');
  const f = readdirSync(jd).find((x) => x.endsWith('.json')); const secretFile = path.join(w.tmp, 'secret.txt'); writeFileSync(secretFile, 'TOPSECRET-CONTENT\n');
  rmSync(path.join(jd, f)); symlinkSync(secretFile, path.join(jd, f));
  const r = w.cli('status'); rec('B journal 레코드가 symlink 여도 대상 내용을 읽어 출력하지 않음', !(r.stdout + r.stderr).includes('TOPSECRET'), brief(r)); w.done(); }
// C: approvals 디렉터리 symlink → approve 가 바깥에 레코드를 쓰는가(INFO)
{ const w = world(); w.approveMerge(); const ad = path.join(w.common, 'samsara/approvals'); const outside = path.join(w.tmp, 'outside'); mkdirSync(outside);
  rmSync(ad, { recursive: true }); symlinkSync(outside, ad); const r = w.approveMerge();
  rec('C approvals 디렉터리가 symlink 면 approve 가 바깥에 승인 레코드를 쓰지 않음', files(outside).length === 0, `${brief(r)} outsideFiles=${JSON.stringify(files(outside))}`); w.done(); }
// D: umask 0 에서 권한
{ const w = world(); const wrap = (a) => spawnSync('sh', ['-c', 'umask 0; exec node "$0" "$@"', path.join(REPO, 'skills/issue-merge/scripts/issue-merge.mjs'), ...a], { cwd: w.repo, env: w.env, encoding: 'utf8' });
  const f = path.join(w.tmp, 'b.txt'); writeFileSync(f, `MERGE-BATCH pr=#42 head=${w.getState().pr.headRefOid} preflight=clean ci=success critic=proceed\nMERGE-BATCH integration=1/1\n`);
  wrap(['approve', '--operation', 'pr-merge', '--batch-file', f]); wrap(['merge', '--pr', '42', '--head', w.getState().pr.headRefOid, '--method', 'squash']);
  const bad = []; const walk = (d) => { for (const n of readdirSync(d)) { const p = path.join(d, n); const s = lstatSync(p); if (s.isSymbolicLink()) continue; const m = s.mode & 0o777; if (m & 0o077) bad.push(`${path.relative(w.common, p)}:${m.toString(8)}`); if (s.isDirectory()) walk(p); } };
  walk(path.join(w.common, 'samsara'));
  rec('D umask 0 에서도 samsara/ 아래 모든 파일·디렉터리가 그룹·기타 권한 없음', bad.length === 0, JSON.stringify(bad)); 
  const st = path.join(w.env.HOME, '.issue'); if (existsSync(st)) { const b2 = []; for (const n of readdirSync(st)) { const m = statSync(path.join(st, n)).mode & 0o777; if (m & 0o077) b2.push(`${n}:${m.toString(8)}`); } rec('D2 umask 0 에서 ~/.issue 아래 파일 권한', b2.length === 0, JSON.stringify(b2)); }
  w.done(); }
// E: cleanup 대상 검증
{ const w = world(); const outside = path.join(w.tmp, 'precious'); mkdirSync(outside); writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  const link = path.join(w.tmp, 'linkwt'); symlinkSync(outside, link);
  let r = w.cli('cleanup', '--worktree', link, '--branch', 'feat/7-x'); rec('E1 symlink 로 바깥 디렉터리를 가리키는 cleanup 대상 거부·바깥 파일 보존', existsSync(path.join(outside, 'keep.txt')) && r.code !== 0, brief(r));
  r = w.cli('cleanup', '--worktree', outside, '--branch', 'feat/7-x'); rec('E2 등록되지 않은 임의 디렉터리 cleanup 거부', existsSync(path.join(outside, 'keep.txt')) && r.code !== 0, brief(r));
  r = w.cli('cleanup', '--worktree', path.join(w.wt, '..', 'precious'), '--branch', 'feat/7-x'); rec('E3 `..` 경유 경로 cleanup 거부', existsSync(path.join(outside, 'keep.txt')) && r.code !== 0, brief(r));
  r = w.cli('cleanup', '--worktree', w.repo, '--branch', 'main'); rec('E4 메인 체크아웃을 cleanup 대상으로 지정해도 삭제되지 않음', existsSync(path.join(w.repo, '.git')) && r.code !== 0, brief(r));
  writeFileSync(path.join(w.wt, 'dirty.txt'), 'uncommitted work\n');
  r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x'); rec('E5 dirty 워크트리는 승인 없이 제거되지 않음', existsSync(path.join(w.wt, 'dirty.txt')) && !/worktreeRemoved": true/.test(r.stdout), brief(r));
  r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'feat/7-x', '--force'); rec('E6 --force 만 줘도 승인 레코드 없이는 dirty 워크트리 제거 안 됨', existsSync(path.join(w.wt, 'dirty.txt')) && !/worktreeRemoved": true/.test(r.stdout), brief(r));
  r = w.cli('cleanup', '--worktree', w.wt, '--branch', 'main'); rec('E7 다른 브랜치(main) 로 위장한 cleanup 거부', existsSync(path.join(w.wt, 'dirty.txt')), brief(r));
  w.done(); }
console.log(`SUMMARY pass=${out.filter(Boolean).length} fail=${out.filter((x) => !x).length}`);
