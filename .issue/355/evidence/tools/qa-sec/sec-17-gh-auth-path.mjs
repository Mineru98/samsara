// qa-sec S17: gh 인증 경로 — gh 없음·미인증·인증 만료 시 fail-closed, 원자적 쓰기 실패 시 임시 파일 정리 (#219)
import { existsSync, mkdirSync, readdirSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { world, REPO, TOKEN } from './world.mjs';
const out = []; const rec = (id, ok, note) => { out.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${note}`); };
const brief = (r) => `exit=${r.code} mut=${JSON.stringify(r.calls.filter((c) => /^pr merge|^issue close/.test(c)))} out=${(r.stdout || r.stderr).replace(/\s+/g, ' ').slice(0, 200)}`;
{ const w = world(); w.approveMerge(); const saved = w.env.PATH; w.env.PATH = '/usr/bin:/bin:' + path.dirname(process.execPath); const r = w.merge();
  rec('A1 gh 가 PATH 에 없으면 merge 하지 않고 오류', r.code !== 0 && !/"merged": true/.test(r.stdout), brief(r)); w.env.PATH = saved; w.done(); }
{ const w = world(); w.approveMerge(); w.setState({ mergeFails: 'gh: To use GitHub CLI in automation, set the GH_TOKEN environment variable. (HTTP 401: Bad credentials)' }); const r = w.merge();
  rec('A2 인증 오류로 merge 실패 시 merged:false 로 보고', r.code !== 0 && /"merged": false/.test(r.stdout), brief(r)); w.done(); }
{ const w = world(); w.approveMerge(); w.merge(); w.setState({ issueState: 'OPEN' });
  // issue close 실패 시뮬레이션: fake gh 의 issue close 는 항상 성공이므로 gh 제거로 대체
  const saved = w.env.PATH; w.env.PATH = '/usr/bin:/bin:' + path.dirname(process.execPath); const r = w.cli('close', '--issue', '7', '--integration', 'passed');
  rec('A3 gh 없이 close → closed:true 로 보고하지 않음', !/"closed": true/.test(r.stdout), brief(r)); w.env.PATH = saved; w.done(); }
{ const w = world(); const r = spawnSync('node', [path.join(REPO, 'skills/gh-setup/scripts/gh-env.mjs')], { cwd: w.repo, env: { ...w.env, PATH: '/usr/bin:/bin:' + path.dirname(process.execPath) }, encoding: 'utf8' });
  rec('A4 gh 미설치 환경에서 gh-env 가 오류 없이 안내하고 토큰 값을 출력하지 않음', !(r.stdout + r.stderr).includes(TOKEN), `exit=${r.status} ${(r.stdout).replace(/\s+/g, ' ').slice(0, 220)}`); w.done(); }
// 원자적 쓰기 실패 정리
{ const w = world(); const d = path.join(w.tmp, 'atomic'); mkdirSync(path.join(d, 'target-dir/child'), { recursive: true });
  const r = spawnSync('node', ['--input-type=module', '-e', `import { writeFileAtomic } from '${REPO}/tools/shared/issue-lock.mjs'; try { writeFileAtomic('${path.join(d, 'target-dir')}', 'x'); console.log('NO-ERROR'); } catch (e) { console.log('ERR', e.code); }`], { encoding: 'utf8' });
  const left = readdirSync(d).filter((n) => n.endsWith('.tmp'));
  rec('A5 rename 실패 시 임시 파일(.tmp)이 남지 않음', /ERR/.test(r.stdout) && left.length === 0, `${r.stdout.trim()} leftover=${JSON.stringify(left)}`);
  const r2 = spawnSync('sh', ['-c', `umask 0; node --input-type=module -e "import { writeFileAtomic } from '${REPO}/tools/shared/issue-lock.mjs'; writeFileAtomic('${path.join(d, 'f.json')}', 'x');"; stat -c %a '${path.join(d, 'f.json')}'`], { encoding: 'utf8' });
  rec('A6 writeFileAtomic 기본 권한 0600 (umask 0)', r2.stdout.trim() === '600', `mode=${r2.stdout.trim()}`); w.done(); }
console.log(`SUMMARY pass=${out.filter(Boolean).length} fail=${out.filter((x) => !x).length}`);
