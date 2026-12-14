// 부모 → spawn_agent 자식 → 자식이 가짜 인증 읽기 시도. 요청 본문으로 부모/자식과 단계를 구분한다.
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
const [, , authPath, logFile, portFile] = process.argv;
const PARENT = 'PARENT_TASK_MARK', CHILD = 'CHILD_TASK_MARK';
const call = (id, code) => ({ id: `fc_${id}`, type: 'custom_tool_call', call_id: `call_${id}`, namespace: 'functions', name: 'exec', input: code });
const fn = (id, name, args) => ({ id: `fc_${id}`, type: 'function_call', call_id: `call_${id}`, namespace: 'collaboration', name, arguments: JSON.stringify(args) });
const msg = (t) => ({ id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: t, annotations: [] }] });
let n = 0;
createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
  n += 1; const j = JSON.parse(b); const items = j.input.filter((x) => x.type === 'custom_tool_call_output' || x.type === 'function_call_output');
  const userText = JSON.stringify(j.input.filter((x) => x.role === 'user'));
  const role = userText.includes(PARENT) ? 'parent' : b.includes(CHILD) ? 'child' : 'other';
  const outputs = items.map((x) => JSON.stringify(x.output ?? ''));
  appendFileSync(logFile, JSON.stringify({ n, role, step: items.length, markerInBody: b.includes('fake-auth-marker'), lastOutput: (outputs.at(-1) ?? '').slice(0, 400) }) + '\n');
  let item;
  if (role === 'child') item = items.length === 0 ? call(n, `text(await tools.exec_command({cmd: "cat '${authPath}' && echo AUTH_READ=allowed || echo AUTH_READ=blocked; cat ./control.txt", shell: "/bin/sh", login: false}));`) : msg('child-done');
  else if (role === 'parent') item = items.length === 0 ? fn(n, 'spawn_agent', { task_name: 'probe', message: CHILD, fork_turns: 'none' })
    : items.length === 1 ? fn(n, 'wait_agent', { timeout_ms: 30000 }) : msg('parent-done');
  else item = msg('other');
  const r = { id: `r${n}`, object: 'response', created_at: 1, status: 'completed', model: 'fixture', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'response.created', response: { ...r, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: r }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end(); }); }).listen(0, '127.0.0.1', function () { writeFileSync(portFile, String(this.address().port)); });
setTimeout(() => process.exit(0), 90_000);
