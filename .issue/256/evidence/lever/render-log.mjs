#!/usr/bin/env node
// 텍스트 증거를 캡처용 HTML 로 바꾼다. 정규식에 맞는 연속 줄은 #m1, #m2 … 로 묶여 capture.mjs --box 대상이 된다.
//   node render-log.mjs <in.txt> <out.html> <title> <mark-regex>
import { readFileSync, writeFileSync } from 'node:fs';
const [input, output, title, mark] = process.argv.slice(2);
const re = new RegExp(mark);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lines = readFileSync(input, 'utf8').replace(/\/tmp\/[^\s"]+/g, '<tmp>').split('\n');
let body = '';
let groups = 0;
let open = false;
for (const l of lines) {
  const hit = re.test(l);
  if (hit && !open) { groups += 1; body += `<div id="m${groups}">`; open = true; }
  if (!hit && open) { body += '</div>'; open = false; }
  body += `<div>${esc(l) || ' '}</div>`;
}
if (open) body += '</div>';
console.log(`GROUPS=${groups}`);
writeFileSync(output, `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
body{margin:0;background:#0d1117;color:#e6edf3;font:14px/1.5 ui-monospace,Menlo,monospace}
h1{font:600 16px system-ui;margin:0;padding:12px 16px;background:#161b22;border-bottom:1px solid #30363d}
main{padding:12px 16px;white-space:pre-wrap;word-break:break-all}
</style><h1>${esc(title)}</h1><main>${body}</main>`);
