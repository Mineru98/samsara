// NODE_OPTIONS=--import 로 붙는다. 기준선(58c9350) 테스트 원본을 바꾸지 않고, 0.4.0 이 요구하는 입력만 채운다.
//   PRELOAD_MODE=inject     #216 PR 응답 필드(closingIssuesReferences), #258 GraphQL 리뷰 기록
//   PRELOAD_MODE=normalize  inject + 0.4.0 이 더한 관측값(--head <dry-run HEAD>, GraphQL 호출 기록)을 0.3.x 모양으로 되돌린다
// 한 일은 PRELOAD_LOG 에 한 줄씩 남긴다. 테스트 파일과 제품 코드는 건드리지 않는다.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const mode = process.env.PRELOAD_MODE;
const script = path.basename(process.argv[1] ?? '');
const record = (entry) => {
  if (process.env.PRELOAD_LOG) fs.appendFileSync(process.env.PRELOAD_LOG, `${JSON.stringify({ script, sub: process.argv[2], ...entry })}\n`);
};

if (mode && script === 'issue-merge.mjs' && process.argv[2] === 'merge') {
  const spawnSync = cp.spawnSync;
  cp.spawnSync = function patched(cmd, args, opts) {
    const r = spawnSync.call(this, cmd, args, opts);
    if (cmd === 'gh' && args?.[0] === 'pr' && args[1] === 'view' && r.status === 0) {
      try {
        const pr = JSON.parse(String(r.stdout));
        if (pr && !Array.isArray(pr.closingIssuesReferences)) {
          pr.closingIssuesReferences = [];
          const text = JSON.stringify(pr);
          r.stdout = typeof r.stdout === 'string' ? text : Buffer.from(text);
          record({ inject: '#216 PR 응답 필드 closingIssuesReferences=[]' });
        }
      } catch { /* JSON 이 아니면 그대로 둔다 */ }
    }
    return r;
  };
  syncBuiltinESMExports();
}

if (mode && script === 'attribution-cleanup.mjs' && process.env.GH_FIXTURE) {
  const fixture = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'));
  const prs = Object.entries(fixture)
    .map(([key, rows]) => [key.match(/^repos\/[^/]+\/[^/]+\/pulls\/(\d+)\/reviews$/)?.[1], key, rows])
    .filter(([n]) => n);
  if (!('graphql' in fixture) && prs.length) {
    fixture.graphql = prs.map(([n, , rows]) => ({ number: Number(n), more: false, reviews: rows.map(({ id, url, body }) => ({ id, url, body })) }));
    fs.writeFileSync(process.env.GH_FIXTURE, JSON.stringify(fixture));
    record({ inject: '#258 GraphQL 리뷰 기록', from: prs.map(([, key]) => key) });
  }
  if (mode === 'normalize' && process.env.GH_LOG) {
    process.on('exit', () => {
      if (!fs.existsSync(process.env.GH_LOG)) return;
      const calls = fs.readFileSync(process.env.GH_LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const out = calls.flatMap((call) => (call.args[1] === 'graphql'
        ? prs.map(([, key]) => ({ args: ['api', '--paginate', `${key}?per_page=100`], input: null }))
        : [call]));
      if (out.length !== calls.length || calls.some((c) => c.args[1] === 'graphql')) {
        fs.writeFileSync(process.env.GH_LOG, out.map((c) => JSON.stringify(c)).join('\n') + '\n');
        record({ normalize: '#258 GraphQL 호출 1건을 그 호출이 대신한 PR 별 REST 경로로 적음', replacedBy: prs.map(([, key]) => key) });
      }
    });
  }
}

if (mode === 'normalize' && script === 'issue-merge.mjs' && process.argv[2] === 'phase') {
  const request = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--request') + 1], 'utf8'));
  const judged = request.data?.cleanupAuto?.headSha;
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    try {
      const result = JSON.parse(String(chunk));
      const argv = result?.proposedEffect?.request?.argv;
      const at = Array.isArray(argv) ? argv.indexOf('--head') : -1;
      if (at >= 0 && judged && argv[at + 1] === judged && at + 2 === argv.length) {
        argv.splice(at, 2);
        record({ normalize: '#256 cleanup argv 끝의 --head <dry-run 이 판정한 HEAD> 를 뗌', head: judged });
        return write(`${JSON.stringify(result, null, 2)}\n`, ...rest);
      }
    } catch { /* JSON 이 아니면 그대로 쓴다 */ }
    return write(chunk, ...rest);
  };
}
