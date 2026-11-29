import { mkdtempSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const scripts = path.join(process.argv[2], 'skills/issue-merge/scripts');
const bin = mkdtempSync(path.join(tmpdir(), 'probe-gh-'));
writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$PROBE_CASE" in
  zero) echo "no checks reported on the 'feat/x' branch" >&2; exit 1 ;;
  fail) echo '[{"state":"FAILURE","bucket":"fail"},{"state":"SUCCESS","bucket":"pass"}]'; exit 0 ;;
  timeout) echo '[{"state":"TIMED_OUT","bucket":"fail"}]'; exit 0 ;;
  error) echo "error connecting to api.github.com" >&2; exit 1 ;;
esac
`);
chmodSync(path.join(bin, 'gh'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;

const { gitHost } = await import(pathToFileURL(path.join(scripts, 'issue-tracker.mjs')));
const ciFile = path.join(scripts, 'issue-merge-ci.mjs');
const ci = existsSync(ciFile) ? await import(pathToFileURL(ciFile)) : null;

console.log(`ciGate 모듈: ${ci ? 'issue-merge-ci.mjs 있음' : '없음 (check 0개 판정 규칙이 스크립트에 없다)'}`);
for (const c of ['zero', 'fail', 'timeout', 'error']) {
  process.env.PROBE_CASE = c;
  const checks = gitHost.prChecks(1);
  const gates = ci ? [true, false, null].map((n) => `noCi=${n}→${ci.ciGate(checks, n)}`).join('  ') : '-';
  console.log(`${c.padEnd(7)}  prChecks=${String(checks).padEnd(4)}  ${gates}`);
}
