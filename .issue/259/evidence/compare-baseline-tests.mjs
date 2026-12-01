import { execFileSync } from 'node:child_process';
const repo = process.argv[2];
const ref = process.argv[3] ?? 'HEAD';
const PRS = { 189: '#184', 192: '#185', 200: '#186', 197: '#187', 228: '#191', 226: '#193', 227: '#201' };
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 });
const blocks = (text) => {
  const lines = text.split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (/^(test|  test)\(/.test(l) || /^for \(.*\)\s*\{?$/.test(l) && /test\(/.test(lines[i + 1] ?? '')) starts.push(i); });
  const out = new Map();
  starts.forEach((s, k) => {
    const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    let body = lines.slice(s, end);
    while (body.length && !/^\S*[)}];?\s*$|^\}\);?$|^  \}\);?$/.test(body.at(-1))) body.pop();
    const name = (lines.slice(s, s + 2).join(' ').match(/test\((['`])(.*?)\1/) ?? [])[2] ?? lines[s];
    out.set(name, body.join('\n'));
  });
  return out;
};
const rows = [];
for (const [pr, issue] of Object.entries(PRS)) {
  const c = git('log', '--format=%H', `--grep=(#${pr})`, '-1').trim();
  const files = git('show', '--format=', '--name-only', c).split('\n').filter((f) => /\.test\.mjs$/.test(f));
  for (const f of files) {
    const diff = git('show', '--format=', '-U0', c, '--', f);
    const added = [...diff.matchAll(/^\+\s*test\((['`])(.*?)\1/gm)].map((m) => m[2]);
    const then = blocks(git("show", `${process.argv[4] ?? c}:${f}`));
    let now;
    try { now = blocks(git('show', `${ref}:${f}`)); } catch { now = new Map(); }
    for (const name of added) {
      const a = then.get(name);
      const b = now.get(name);
      rows.push({ issue, pr: `#${pr}`, file: f, test: name, state: b === undefined ? 'missing' : a === b ? 'unchanged' : 'modified' });
    }
  }
}
console.log(JSON.stringify(rows, null, 1));
const bad = rows.filter((r) => r.state !== 'unchanged');
console.error(`total=${rows.length} unchanged=${rows.length - bad.length} other=${bad.length}`);
