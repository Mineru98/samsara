// Usage: node guard-probe.mjs <plugin-root> [label]
// Copies the plugin's git-tracked skills/ and tools/ (no node_modules, like the marketplace cache),
// runs the start and merge guards from an unrelated cwd, and prints what each guard returned.
import { cpSync, mkdtempSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const source = path.resolve(process.argv[2] ?? '.');
const label = process.argv[3] ?? source;
const work = mkdtempSync(path.join(tmpdir(), 'guard-probe-'));
const plugin = path.join(work, 'plugin');
const cwd = path.join(work, 'user-repo');
mkdirSync(cwd);

let files;
try {
  files = execFileSync('git', ['ls-files', '--', 'skills', 'tools'], { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
} catch {
  files = null;
}
if (files) {
  for (const rel of files) {
    mkdirSync(path.dirname(path.join(plugin, rel)), { recursive: true });
    cpSync(path.join(source, rel), path.join(plugin, rel));
  }
} else {
  cpSync(path.join(source, 'skills'), path.join(plugin, 'skills'), { recursive: true });
  cpSync(path.join(source, 'tools'), path.join(plugin, 'tools'), { recursive: true });
}

let ajv = 'absent';
try { createRequire(path.join(plugin, 'tools/issue-ontology/validate.mjs')).resolve('ajv'); ajv = 'present'; } catch {}

const cases = [
  ['start', 'issue-start', { action: 'start', observed: { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: false, readyChecked: false } }, 'closed issue'],
  ['start', 'issue-start', { action: 'start', observed: { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: true, ready: false } }, 'predecessor not done'],
  ['start', 'issue-start', { action: 'start', observed: { gitRepo: true, trackerAuth: true, issueExists: true, trackerStateOpen: true, readyChecked: false } }, 'valid'],
  ['merge', 'issue-merge', { action: 'merge', observed: { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: false } }, 'evidence incomplete'],
  ['merge', 'issue-merge', { action: 'merge', observed: { gitRepo: true, trackerAuth: true, issueExists: true, evidenceComplete: true } }, 'valid'],
];

const runner = `
const [adapter, doc] = process.argv.slice(1);
const { gateAction } = await import(adapter);
const r = gateAction(JSON.parse(doc));
console.log(JSON.stringify({ ok: r.ok, skipped: r.skipped, reason: r.reason ?? r.error ?? null }));
`;

console.log(`source: ${label}`);
console.log(`node_modules in copy: ${existsSync(path.join(plugin, 'tools/issue-ontology/node_modules')) ? 'yes' : 'no'}`);
console.log(`ajv resolvable from copy: ${ajv}`);
for (const [where, dir] of [['cwd = unrelated user repo', cwd], ['cwd = plugin root', plugin]]) {
  console.log('');
  console.log(where);
  for (const [action, skill, doc, name] of cases) {
    const adapter = path.join(plugin, 'skills', skill, 'scripts', 'issue-ontology.mjs');
    const env = { ...process.env };
    delete env.ISSUE_ONTOLOGY_ROOT;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', runner, adapter, JSON.stringify(doc)], { cwd: dir, env, encoding: 'utf8' });
    const out = (r.stdout || r.stderr).trim().split('\n').pop();
    console.log(`  ${action.padEnd(5)} ${name.padEnd(22)} -> ${out}`);
  }
}
rmSync(work, { recursive: true, force: true });
