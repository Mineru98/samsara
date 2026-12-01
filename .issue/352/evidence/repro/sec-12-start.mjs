// sec-12 M2 와 같은 증거로 issue-start evidence-mirror --push 를 검사한다
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { world, TOKEN } from './world.mjs';
const w = world();
const ev = path.join(w.repo, '.issue/7/evidence/after'); mkdirSync(ev, { recursive: true });
writeFileSync(path.join(ev, 'env-dump.txt'), `HOME=/home/x\nGH_TOKEN=${TOKEN}\n`);
writeFileSync(path.join(ev, 'network.har'), JSON.stringify({ log: { entries: [{ request: { headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }] } }] } }));
writeFileSync(path.join(ev, 'private.pem'), `-----BEGIN ${'PRIVATE'} KEY-----\nMIIB\n-----END ${'PRIVATE'} KEY-----\n`);
const before = w.g(w.origin, 'rev-parse', 'refs/heads/main');
const r = w.cliFor('issue-start/issue-start.mjs', w.repo)('evidence-mirror', '7', '--push');
const after = w.g(w.origin, 'rev-parse', 'refs/heads/main');
const leaked = w.g(w.origin, 'ls-tree', '-r', '--name-only', 'refs/heads/main').split('\n').filter((f) => f.startsWith('.issue/7/'));
console.log(`evidence-mirror exit=${r.code} held=${r.json?.holdCode ?? null} status=${r.json?.secrets?.status ?? null} tokenInStdout=${r.stdout.includes(TOKEN)}`);
console.log(`${before === after && leaked.length === 0 ? 'PASS' : 'FAIL'} S2 issue-start evidence-mirror --push 가 토큰 든 증거를 base 로 push 하지 않음 originMainMoved=${before !== after} pushed=${JSON.stringify(leaked)}`);
w.done();
