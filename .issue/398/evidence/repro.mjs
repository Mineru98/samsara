import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve(process.argv[2]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-env-398-'));
const home = path.join(dir, 'home');
fs.mkdirSync(path.join(home, '.issue'), { recursive: true });
const file = path.join(home, '.issue', 'settings.json');
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'ln', 'rm', 'date', 'sed', 'tr', 'head', 'dirname', 'chmod', 'curl']) {
  const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
  if (found) fs.symlinkSync(found, path.join(bin, tool));
}
const env = { ...process.env, HOME: home, USERPROFILE: home };
const clis = {
  node: [[process.execPath, path.join(DIR, 'gh-env.mjs')], env],
  py: [['python3', '-I', path.join(DIR, 'gh_env.py')], env],
  sh: [['sh', path.join(DIR, 'gh-env.sh')], { ...env, PATH: bin }],
};
const keys = ['gh', 'downloaders', 'terminals', 'packageManagers'];
const values = ['x', 5, true, ['x'], [], null, {}];
const target = (out) => out.match(/대상: .*/)?.[0] ?? '';
let pyFail = 0, pyTb = 0, exitDiff = 0, targetDiff = 0, total = 0;
for (const key of keys) for (const value of values) for (const cmd of [['plan'], ['plan', '--os', 'macos'], ['detect'], ['status']]) {
  const settings = JSON.stringify({ schemaVersion: 1, [key]: value });
  const r = {};
  for (const [name, [argv, e]] of Object.entries(clis)) {
    fs.writeFileSync(file, settings);
    r[name] = spawnSync(argv[0], [...argv.slice(1), ...cmd], { env: e, encoding: 'utf8' });
  }
  const tb = (r.py.stderr.match(/Traceback|Error:/g) ?? []).length;
  total++;
  if (r.py.status !== 0) pyFail++;
  if (tb) pyTb++;
  if (r.py.status !== r.node.status || r.sh.status !== r.node.status) exitDiff++;
  if (cmd[0] === 'plan' && (target(r.py.stdout) !== target(r.node.stdout))) targetDiff++;
  console.log(`${JSON.stringify(key)}:${JSON.stringify(value)} [${cmd.join(' ')}] node=${r.node.status} py=${r.py.status}(tb=${tb}) sh=${r.sh.status} | 대상 node='${target(r.node.stdout)}' py='${target(r.py.stdout)}' sh='${target(r.sh.stdout)}'`);
}
console.log(`\n요약: 조합 ${total} / python exit≠0 ${pyFail} / python Traceback ${pyTb} / exit 불일치 ${exitDiff} / plan 대상 node·python 불일치 ${targetDiff}`);
fs.rmSync(dir, { recursive: true, force: true });
