#!/usr/bin/env node
// 가짜 curl: argv 를 남기고 1.5초 머문 뒤 URL 에 맞는 응답을 낸다. 실제 네트워크는 쓰지 않는다.
import { appendFileSync, writeFileSync, readFileSync } from 'node:fs';
const argv = process.argv.slice(2);
let stdin = '';
if (argv.includes('-K') || argv.includes('--config')) stdin = readFileSync(0, 'utf8');
appendFileSync(process.env.SHIM_LOG, JSON.stringify({ argv, stdinHasAuth: /Authorization|user\s*=/.test(stdin) }) + '\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
const url = argv.at(-1);
const o = argv.indexOf('-o');
if (o >= 0) {
  writeFileSync(argv[o + 1], Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]));
  process.stdout.write('200\nimage/png');
} else if (/releases\/tags/.test(url)) process.stdout.write('{"assets":[{"name":"a.png","id":1}]}\n200');
else if (/child\/attachment/.test(url)) process.stdout.write('{}\n200');
else if (/rest\/api\/content\?/.test(url)) process.stdout.write('{"results":[]}\n200');
else if (/rest\/api\/content$/.test(url)) process.stdout.write('{"id":"9","_links":{"base":"https://c.invalid/wiki","webui":"/p/9"}}\n200');
else process.stdout.write('{}\n200');
