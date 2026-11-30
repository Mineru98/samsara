// usage: node dag-parity.mjs <worktree root> <backlog md> <backlog-dag-check.mjs>
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [root, backlog, checker] = process.argv.slice(2);
const { analyzeDependencies, dependencyGraph } = await import(path.join(root, 'skills/issue-merge/scripts/issue-common.mjs'));
const { createTracker } = await import(path.join(root, 'skills/issue-merge/scripts/issue-tracker.mjs'));

const text = readFileSync(backlog, 'utf8');
const block = text.split('<!-- backlog-dag:start -->')[1].split('<!-- backlog-dag:end -->')[0];
const table = new Map();
for (const line of block.split('\n')) {
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  if (!/^#\d+$/.test(cells[0] ?? '')) continue;
  table.set(Number(cells[0].slice(1)), cells[5] === '-' ? [] : cells[5].split(',').map((d) => Number(d.trim().slice(1))));
}
const ids = [...table.keys()];
const edgeSet = (get) => new Set(ids.flatMap((n) => get(n).filter((p) => table.has(p)).map((p) => `${p}->${n}`)));
const respects = (order, edges) => { const at = new Map(order.map((n, i) => [n, i])); return [...edges].every((e) => { const [p, n] = e.split('->').map(Number); return at.get(p) < at.get(n); }); };

const live = dependencyGraph(createTracker(root), ids);
const r = analyzeDependencies(live, ids);
const tableEdges = edgeSet((n) => table.get(n));
const liveEdges = edgeSet((n) => live.get(n).predecessors);
const docOrder = text.match(/topological order: (.*)/)[1].split(' ').map((s) => Number(s.slice(1)));
const ours = r.order.filter((n) => table.has(n));
console.log(`[live tracker] backlog issues=${ids.length} graph nodes=${r.nodes} edges=${r.edges}`);
console.log(`cycles=${JSON.stringify(r.cycles)} missing=${JSON.stringify(r.missing)} unknown=${JSON.stringify(r.unknown)}`);
console.log(`edges among backlog: table=${tableEdges.size} live=${liveEdges.size} only-table=${[...tableEdges].filter((e) => !liveEdges.has(e)).join(' ') || 'none'} only-live=${[...liveEdges].filter((e) => !tableEdges.has(e)).join(' ') || 'none'}`);
console.log(`deps order respects table edges=${respects(ours, tableEdges)} live edges=${respects(ours, liveEdges)}`);
console.log(`12-backlog order respects live edges=${respects(docOrder, liveEdges)}`);
console.log(`deps order (backlog only): ${ours.map((n) => `#${n}`).join(' ')}`);

// 순환 입력: 표에 #194 -> #221 을 하나 더 넣어 #194 와 #221 이 서로를 기다리게 한다.
const cyclic = text.replace(/(\| #194 \|(?:[^|]*\|){4}) - \|/, '$1 #221 |');
const dir = mkdtempSync(path.join(tmpdir(), 'dag-parity-'));
writeFileSync(path.join(dir, 'cyclic.md'), cyclic);
const check = spawnSync('node', [checker, path.join(dir, 'cyclic.md')], { encoding: 'utf8' });
const graph = new Map(ids.map((n) => [n, { status: 'open', predecessors: [...table.get(n), ...(n === 194 ? [221] : [])].filter((p) => table.has(p)) }]));
const cyc = analyzeDependencies(graph);
console.log('\n[cyclic fixture] #194 lists #221 as predecessor');
console.log(`backlog-dag-check exit=${check.status} ${check.stdout.split('\n').find((l) => l.startsWith('cycle:'))}`);
console.log(`analyzeDependencies cycles=${JSON.stringify(cyc.cycles)} order=${cyc.order}`);
