// S13 merge·close 예외: 병합 효과 미관측(#206→#216)·merge 도중 SIGKILL 뒤 재실행·동시 merge·gh 응답 이상·승인 파일 손상·#339 close 순서
import { readFileSync, writeFileSync, readdirSync, existsSync, chmodSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { world } from '/home/mineru/.cache/w353/scripts/qa-world.mjs';

const res = [];
const show = (name, v) => { console.log(`${name.padEnd(46)} ${typeof v === 'string' ? v : JSON.stringify(v)}`); res.push([name, v]); };
const patchGh = (w, from, to) => { const f = path.join(w.tmp, 'bin', 'gh'); const t = readFileSync(f, 'utf8'); if (!t.includes(from)) throw new Error('patch miss'); writeFileSync(f, t.replace(from, to)); chmodSync(f, 0o755); };
const merges = (calls) => calls.filter((c) => c.startsWith('pr merge')).length;
const journalOf = (w) => { const d = path.join(w.commonDir, 'samsara', 'journal'); return existsSync(d) ? readdirSync(d).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(readFileSync(path.join(d,f),'utf8'))).map(r=>`${r.operationType}:${r.status}${r.errorCode?'/'+r.errorCode:''}`) : []; };
const statusOf = (r) => ({ code: r.code, merged: r.json?.merged, mergeObserved: r.json?.mergeObserved, hold: r.json?.holdCode, cause: r.json?.cause, err: (r.stderr||'').split('\n')[0].slice(0,120) });

// E4. gh pr view 응답 이상 (빈 출력·null·문자열·잘린 JSON·필드 누락) 일 때 merge·close
for (const [name, body] of [['empty', ''], ['null', 'null'], ['string', '"x"'], ['truncated', '{"number":42,"state":"OP'], ['missing-fields', '{"number":42}'], ['array', '[]']]) {
  const w = world(); w.approveMerge();
  patchGh(w, "case 'pr view': if (s.prViewFails) process.exit(1); out(pr); break;", `case 'pr view': if (s.prViewFails) process.exit(1); if (s.rawView !== undefined) { process.stdout.write(s.rawView); break; } out(pr); break;`);
  const approvedHead = w.head();
  w.setState({ rawView: body });
  const m = w.merge(approvedHead); const c = w.cli('close', '--issue', '7', '--no-status');
  show(`E4 pr view=${name} merge`, { ...statusOf(m), mergeCalls: merges(m.calls), stack: /\n\s+at /.test(m.stderr) });
  show(`E4 pr view=${name} close`, { code: c.code, closed: c.json?.closed, hold: c.json?.holdCode, err: c.stderr.split('\n')[0].slice(0, 90), stack: /\n\s+at /.test(c.stderr) });
  w.done();
}

