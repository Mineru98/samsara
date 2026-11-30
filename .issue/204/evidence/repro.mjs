#!/usr/bin/env node
/**
 * #204 settings write repro. Runs every scenario against the given checkout and prints one row each.
 *
 *   node .issue/204/evidence/repro.mjs <checkout-root>
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '.');
const COMMON = pathToFileURL(path.join(root, 'tools/shared/issue-common.mjs')).href;
const GH_SETUP = path.join(root, 'skills/gh-setup/scripts');
const WRITERS = 6;
const WRITES_EACH = 25;
const KILL_TRIALS = 30;

const rows = [];
const record = (id, scenario, ok, detail) => rows.push({ id, scenario, ok, detail });

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'settings-repro-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
  writeFileSync(path.join(repo, '.gitignore'), '.issue/**\n');
  spawnSync('git', ['add', '-A'], { cwd: repo, env });
  spawnSync('git', ['commit', '-qm', 'init'], { cwd: repo, env });
  return { dir, home, repo, env, user: path.join(home, '.issue', 'settings.json'), project: path.join(repo, '.issue', 'settings.json') };
}

function node(env, code, extra = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', ...extra });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

const writeUser = (patch) => `const m = await import(${JSON.stringify(COMMON)}); m.writeIssueSettings(${JSON.stringify(patch)});`;
const writeProject = (repo, patch) => `const m = await import(${JSON.stringify(COMMON)}); m.writeProjectSettings(${JSON.stringify(repo)}, ${JSON.stringify(patch)});`;

function parallel(env, scriptFor) {
  return Promise.all(Array.from({ length: WRITERS }, (_, i) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', scriptFor(i)], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, err }));
  })));
}

const loop = (body) => `for (let j = 0; j < ${WRITES_EACH}; j++) { ${body} }`;

async function t51User() {
  const s = sandbox();
  const results = await parallel(s.env, (i) => `const m = await import(${JSON.stringify(COMMON)}); ${loop(`m.writeIssueSettings({ w${i}: { ['k' + j]: j } });`)}`);
  const file = readJson(s.user);
  const expected = WRITERS * WRITES_EACH;
  const kept = file.ok ? Array.from({ length: WRITERS }, (_, i) => Object.keys(file.value[`w${i}`] ?? {}).length).reduce((a, b) => a + b, 0) : 0;
  const failed = results.filter((r) => r.code !== 0).length;
  record('T51', `user settings, ${WRITERS} processes x ${WRITES_EACH} nested writes`, file.ok && kept === expected && failed === 0,
    `kept ${kept}/${expected}, parse ${file.ok ? 'ok' : `FAIL (${file.error})`}, failed writers ${failed}`);
  rmSync(s.dir, { recursive: true, force: true });
}

async function t51Project() {
  const s = sandbox();
  const results = await parallel(s.env, (i) => `const m = await import(${JSON.stringify(COMMON)}); ${loop(`m.writeProjectSettings(${JSON.stringify(s.repo)}, { w${i}: { ['k' + j]: j } });`)}`);
  const file = readJson(s.project);
  const expected = WRITERS * WRITES_EACH;
  const kept = file.ok ? Array.from({ length: WRITERS }, (_, i) => Object.keys(file.value[`w${i}`] ?? {}).length).reduce((a, b) => a + b, 0) : 0;
  const failed = results.filter((r) => r.code !== 0).length;
  record('T51', `project settings, ${WRITERS} processes x ${WRITES_EACH} nested writes`, file.ok && kept === expected && failed === 0,
    `kept ${kept}/${expected}, parse ${file.ok ? 'ok' : `FAIL (${file.error})`}, failed writers ${failed}`);
  rmSync(s.dir, { recursive: true, force: true });
}

function t50() {
  const s = sandbox();
  mkdirSync(path.dirname(s.user), { recursive: true });
  writeFileSync(s.user, JSON.stringify({ git: { defaultBaseBranch: 'main' }, merge: { autoProceed: false, x: { y: 1 } } }));
  node(s.env, writeUser({ git: { decidedAt: 't' }, merge: { x: { z: 2 } } }));
  const u = readJson(s.user).value ?? {};
  const userOk = u.git?.defaultBaseBranch === 'main' && u.git?.decidedAt === 't' && u.merge?.autoProceed === false && u.merge?.x?.y === 1 && u.merge?.x?.z === 2;
  record('T50', 'user settings, sibling nested keys under the same top-level key', userOk, JSON.stringify({ git: u.git, merge: u.merge }));

  mkdirSync(path.dirname(s.project), { recursive: true });
  writeFileSync(s.project, JSON.stringify({ git: { baseBranch: 'main', detectedAt: 'd' }, merge: { noCi: true } }));
  node(s.env, writeProject(s.repo, { git: { note: 'n' } }));
  const p = readJson(s.project).value ?? {};
  const projectOk = p.git?.baseBranch === 'main' && p.git?.detectedAt === 'd' && p.git?.note === 'n' && p.merge?.noCi === true;
  record('T50', 'project settings, sibling nested keys under the same top-level key', projectOk, JSON.stringify({ git: p.git, merge: p.merge }));
  rmSync(s.dir, { recursive: true, force: true });
}

function corrupt() {
  const s = sandbox();
  const broken = '{"worktree":{"layout":"sibling"},"provider":{"type":"gi';
  mkdirSync(path.dirname(s.user), { recursive: true });
  writeFileSync(s.user, broken);
  const r = node(s.env, writeUser({ issue: { createMode: 'direct' } }));
  const kept = readFileSync(s.user, 'utf8') === broken;
  record('corrupt', 'user settings write over truncated JSON', kept && r.code !== 0,
    `original ${kept ? 'preserved' : 'OVERWRITTEN'}, exit ${r.code}${r.err.trim() ? `, stderr: ${r.err.trim().split('\n')[0]}` : ''}`);

  mkdirSync(path.dirname(s.project), { recursive: true });
  writeFileSync(s.project, broken);
  const p = node(s.env, writeProject(s.repo, { merge: { noCi: true } }));
  const pKept = readFileSync(s.project, 'utf8') === broken;
  record('corrupt', 'project settings write over truncated JSON', pKept && p.code !== 0,
    `original ${pKept ? 'preserved' : 'OVERWRITTEN'}, exit ${p.code}${p.err.trim() ? `, stderr: ${p.err.trim().split('\n')[0]}` : ''}`);

  if (existsSync(path.join(GH_SETUP, 'gh-env.mjs'))) {
    writeFileSync(s.user, broken);
    const g = spawnSync(process.execPath, [path.join(GH_SETUP, 'gh-env.mjs'), 'detect'], { env: s.env, encoding: 'utf8' });
    const gKept = readFileSync(s.user, 'utf8') === broken;
    record('corrupt', 'gh-env.mjs detect over truncated JSON', gKept && g.status !== 0,
      `original ${gKept ? 'preserved' : 'OVERWRITTEN'}, exit ${g.status}`);
  }
  rmSync(s.dir, { recursive: true, force: true });
}

async function killMidWrite() {
  const s = sandbox();
  mkdirSync(path.dirname(s.user), { recursive: true });
  const blob = 'x'.repeat(8 * 1024 * 1024);
  let torn = 0;
  for (let trial = 0; trial < KILL_TRIALS; trial++) {
    const code = `const m = await import(${JSON.stringify(COMMON)}); for (let j = 0; ; j++) m.writeIssueSettings({ blob: ${JSON.stringify('')} + '${'x'}'.repeat(${blob.length}) + j });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: s.env, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 250)));
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
    if (existsSync(s.user) && !readJson(s.user).ok) torn += 1;
  }
  record('kill', `SIGKILL during ${blob.length / 1024 / 1024}MB settings writes, ${KILL_TRIALS} trials`, torn === 0, `torn files ${torn}/${KILL_TRIALS}`);
  rmSync(s.dir, { recursive: true, force: true });
}

function legacy() {
  const s = sandbox();
  const legacyFile = path.join(s.home, '.issue-plugin', 'settings.json');
  mkdirSync(path.dirname(legacyFile), { recursive: true });
  const value = { worktree: { layout: 'children' }, git: { defaultBaseBranch: 'master' } };
  writeFileSync(legacyFile, JSON.stringify(value));
  const dry = node(s.env, `const m = await import(${JSON.stringify(COMMON)}); console.log(JSON.stringify(m.readIssueSettings({ persist: false })));`);
  const dryOk = dry.out.includes('"layout":"children"') && !existsSync(s.user);
  const r = node(s.env, `const m = await import(${JSON.stringify(COMMON)}); console.log(m.getWorktreeLayout(), m.getDefaultBaseBranch());`);
  record('legacy', 'legacy ~/.issue-plugin/settings.json is read and migrated once', dryOk && r.out.trim() === 'children master' && readJson(s.user).value?.worktree?.layout === 'children',
    `persist:false ${dryOk ? 'reads without migrating' : 'WRONG'}, getters -> ${r.out.trim()}${r.err.trim() ? `, stderr ${r.err.trim().split('\n').at(-1)}` : ''}`);

  const t = sandbox();
  mkdirSync(path.dirname(t.user), { recursive: true });
  const current = { version: 1, platform: { os: 'linux' }, terminals: ['kitty'], worktree: { layout: 'sibling' }, provider: { type: 'github' }, merge: { autoProceed: false }, issue: { createMode: 'direct' } };
  writeFileSync(t.user, `${JSON.stringify(current, null, 2)}\n`);
  const c = node(t.env, `const m = await import(${JSON.stringify(COMMON)}); const s = m.readIssueSettings(); console.log(m.getWorktreeLayout(), s.provider.type, s.merge.autoProceed, s.issue.createMode, s.terminals[0]);`);
  record('current', 'current-format user settings read as-is', c.out.trim() === 'sibling github false direct kitty', c.out.trim() || c.err.trim().split('\n').at(-1));
  rmSync(s.dir, { recursive: true, force: true });
  rmSync(t.dir, { recursive: true, force: true });
}

function ghSetupCompat() {
  const s = sandbox();
  mkdirSync(path.dirname(s.user), { recursive: true });
  const issueKeys = { worktree: { layout: 'sibling' }, provider: { type: 'github' }, merge: { autoProceed: false }, issue: { createMode: 'direct' } };
  writeFileSync(s.user, JSON.stringify(issueKeys));
  const g = spawnSync(process.execPath, [path.join(GH_SETUP, 'gh-env.mjs'), 'detect'], { env: s.env, encoding: 'utf8' });
  const afterGh = readJson(s.user).value ?? {};
  const kept = afterGh.worktree?.layout === 'sibling' && afterGh.provider?.type === 'github' && afterGh.merge?.autoProceed === false && afterGh.issue?.createMode === 'direct';
  node(s.env, writeUser({ worktree: { decidedAt: 'z' } }));
  const afterIssue = readJson(s.user).value ?? {};
  const back = Array.isArray(afterIssue.terminals) && afterIssue.platform?.os && afterIssue.version === 1 && afterIssue.worktree?.layout === 'sibling';
  record('gh-setup', 'gh-env.mjs detect then issue-common write keep each other\'s keys', g.status === 0 && kept && back,
    `gh-env exit ${g.status}, issue keys after gh-env ${kept ? 'kept' : 'LOST'}, gh keys after issue write ${back ? 'kept' : 'LOST'}`);

  writeFileSync(s.user, JSON.stringify(issueKeys));
  const py = spawnSync('python3', [path.join(GH_SETUP, 'gh_env.py'), 'detect'], { env: { ...s.env, PATH: process.env.PATH }, encoding: 'utf8' });
  const afterPy = readJson(s.user).value ?? {};
  record('gh-setup', 'gh_env.py detect keeps issue-* keys', py.status === 0 && afterPy.worktree?.layout === 'sibling' && afterPy.merge?.autoProceed === false,
    `exit ${py.status}, worktree ${JSON.stringify(afterPy.worktree)}, merge ${JSON.stringify(afterPy.merge)}`);

  const bin = path.join(s.dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['sh', 'uname', 'grep', 'cat', 'mkdir', 'cp', 'mv', 'rm', 'mktemp', 'date', 'sed', 'tr', 'head', 'dirname', 'chmod', 'env', 'printf', 'cut', 'od']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found) symlinkSync(found, path.join(bin, tool));
  }
  writeFileSync(s.user, JSON.stringify(issueKeys));
  const fb = spawnSync(path.join(bin, 'sh'), [path.join(GH_SETUP, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  const afterSh = readJson(s.user);
  const shKept = afterSh.ok && afterSh.value.worktree?.layout === 'sibling' && afterSh.value.provider?.type === 'github' && afterSh.value.merge?.autoProceed === false;
  const runtime = (fb.stdout.match(/^RUNTIME=(.*)$/m) ?? [])[1];
  record('R-07', 'gh-env.sh fallback (no node/python) keeps worktree/provider/merge', runtime === 'sh' && shKept,
    `runtime ${runtime}, exit ${fb.status}, after ${afterSh.ok ? JSON.stringify({ worktree: afterSh.value.worktree, provider: afterSh.value.provider, merge: afterSh.value.merge }) : `parse FAIL`}`);

  rmSync(path.join(s.home, '.issue'), { recursive: true, force: true });
  const fresh = spawnSync(path.join(bin, 'sh'), [path.join(GH_SETUP, 'gh-env.sh'), 'detect'], { env: { HOME: s.home, PATH: bin }, encoding: 'utf8' });
  const freshFile = readJson(s.user);
  record('R-07', 'gh-env.sh fallback still creates settings when none exist', fresh.status === 0 && freshFile.ok && freshFile.value.runtime === 'sh',
    `exit ${fresh.status}, ${freshFile.ok ? `runtime ${freshFile.value.runtime}` : 'no file'}`);
  rmSync(s.dir, { recursive: true, force: true });
}

t50();
await t51User();
await t51Project();
corrupt();
await killMidWrite();
legacy();
ghSetupCompat();

const width = Math.max(...rows.map((r) => r.scenario.length));
console.log(`checkout ${root}`);
console.log(`node ${process.version} / ${process.platform}`);
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(8)} ${r.scenario.padEnd(width)}  ${r.detail}`);
console.log(`RESULT ${rows.filter((r) => r.ok).length}/${rows.length} pass`);
