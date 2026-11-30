import { readFileSync } from 'node:fs';

const file = process.argv[2];
const text = readFileSync(file, 'utf8');
const block = text.split('<!-- backlog-dag:start -->')[1]?.split('<!-- backlog-dag:end -->')[0];
if (!block) throw new Error('backlog-dag markers not found');

const PHASE_RANK = { '0': 0, '1A': 1, '1B': 2, '1C': 3, '2': 4, '3': 5, '4': 6, 'M': 7 };
const externalBlock = text.split('<!-- backlog-external-done:start -->')[1]?.split('<!-- backlog-external-done:end -->')[0] ?? '';
const externalDone = new Set(externalBlock.match(/#\d+/g) ?? []);
const nodes = new Map();
for (const line of block.split('\n')) {
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  if (!/^#\d+$/.test(cells[0] ?? '')) continue;
  const [id, , , phase, , deps] = cells;
  if (!(phase in PHASE_RANK)) throw new Error(`unknown phase ${phase} on ${id}`);
  nodes.set(id, { phase, deps: deps === '-' ? [] : deps.split(',').map((d) => d.trim()) });
}

const edges = [...nodes.values()].reduce((n, v) => n + v.deps.length, 0);
const unknown = [];
const phaseViolations = [];
for (const [id, { phase, deps }] of nodes) {
  for (const d of deps) {
    if (!nodes.has(d)) { if (!externalDone.has(d)) unknown.push(`${id} -> ${d}`); }
    else if (PHASE_RANK[nodes.get(d).phase] > PHASE_RANK[phase]) phaseViolations.push(`${id}(${phase}) <- ${d}(${nodes.get(d).phase})`);
  }
}

const indeg = new Map([...nodes.keys()].map((k) => [k, nodes.get(k).deps.filter((d) => nodes.has(d)).length]));
const order = [];
const ready = [...indeg].filter(([, n]) => n === 0).map(([k]) => k);
while (ready.length) {
  ready.sort((a, b) => PHASE_RANK[nodes.get(a).phase] - PHASE_RANK[nodes.get(b).phase] || Number(a.slice(1)) - Number(b.slice(1)));
  const k = ready.shift();
  order.push(k);
  for (const [id, v] of nodes) {
    if (v.deps.includes(k)) {
      indeg.set(id, indeg.get(id) - 1);
      if (indeg.get(id) === 0) ready.push(id);
    }
  }
}
const cyclic = [...nodes.keys()].filter((k) => !order.includes(k));

console.log(`nodes=${nodes.size} edges=${edges} external-done=${[...externalDone].join(' ') || 'none'}`);
console.log(`unknown predecessors: ${unknown.length ? unknown.join(', ') : 'none'}`);
console.log(`phase order violations: ${phaseViolations.length ? phaseViolations.join(', ') : 'none'}`);
console.log(`cycle: ${cyclic.length ? cyclic.join(' ') : 'none'}`);
console.log(`topological order: ${order.join(' ')}`);
process.exit(unknown.length || phaseViolations.length || cyclic.length ? 1 : 0);
