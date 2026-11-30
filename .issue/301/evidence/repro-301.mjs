#!/usr/bin/env node
/**
 * #301 재현: 비 Linux(macOS 흉내)에서 설정 쓰기 도중 강제 종료된 뒤의 다음 설정 쓰기와 check-cli 훅.
 *
 *   node repro-301.mjs <plugin-root>
 *
 * process.platform 을 'darwin' 으로 바꾼 자식 프로세스로 돌린다. Linux procps 의 `ps -o lstart=` 가
 * macOS 와 같은 경로를 타고, /proc 자식 스캔은 비 Linux 분기대로 꺼진다.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const pluginRoot = path.resolve(process.argv[2] ?? '.');
const settingsUrl = pathToFileURL(path.join(pluginRoot, 'skills/issue-start/scripts/issue-settings.mjs')).href;
const asDarwin = `data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})`;

function freshHome(name) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `repro-301-${name}-`));
  fs.mkdirSync(path.join(home, '.issue'));
  return home;
}

function runDarwin(code, home, extraArgs = []) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--import', asDarwin, ...extraArgs, '--input-type=module', '-e', code], {
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_ROOT: '' }, encoding: 'utf8',
  });
  return { ms: Date.now() - started, out: `${r.stdout}${r.stderr}`.trim() };
}

const writeOnce = `
const { updateSettingsFile } = await import(${JSON.stringify(settingsUrl)});
const file = process.env.HOME + '/.issue/settings.json';
try {
  updateSettingsFile(file, { probe: Date.now() }, [{ scope: 'global-user-settings' }], { home: process.env.HOME });
  console.log('write ok');
} catch (error) {
  console.log('write failed: ' + error.message);
}`;

/** 설정 쓰기 lock 을 쥔 채 SIGKILL 로 죽은 프로세스를 만든다. */
async function crashInsideSettingsWrite(home) {
  const marker = path.join(home, 'inside');
  const code = `
const { updateSettingsFile } = await import(${JSON.stringify(settingsUrl)});
const fs = await import('node:fs');
updateSettingsFile(process.env.HOME + '/.issue/settings.json', () => {
  fs.writeFileSync(${JSON.stringify(marker)}, '');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  return {};
}, [{ scope: 'global-user-settings' }], { home: process.env.HOME });`;
  const proc = spawn(process.execPath, ['--import', asDarwin, '--input-type=module', '-e', code], {
    env: { ...process.env, HOME: home }, stdio: 'ignore',
  });
  while (!fs.existsSync(marker)) await new Promise((r) => setTimeout(r, 20));
  proc.kill('SIGKILL');
  await new Promise((r) => proc.on('exit', r));
}

function lockFiles(home) {
  const dir = path.join(home, '.issue', 'locks');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

function report(title, result, home) {
  console.log(`## ${title}`);
  console.log(`elapsed_ms=${result.ms}`);
  console.log(`locks_after=${JSON.stringify(lockFiles(home))}`);
  console.log(result.out.split('\n').map((l) => `> ${l}`).join('\n'));
  console.log('');
}

console.log(`platform=darwin (simulated on ${process.platform}), node=${process.version}, root=${pluginRoot}`);
console.log(`commit=${spawnSync('git', ['-C', pluginRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()}\n`);

{
  const home = freshHome('baseline');
  report('A0 lock 없이 설정 쓰기(기준)', runDarwin(writeOnce, home), home);
}
{
  const home = freshHome('crash');
  await crashInsideSettingsWrite(home);
  console.log(`crash left: ${JSON.stringify(lockFiles(home))}`);
  report('A1 강제 종료 직후 다음 설정 쓰기', runDarwin(writeOnce, home), home);
  report('A2 그다음 설정 쓰기', runDarwin(writeOnce, home), home);
}
{
  const home = freshHome('hook-clean');
  report('B0 lock 없이 check-cli 훅(기준)', runDarwin(`await import(${JSON.stringify(pathToFileURL(path.join(pluginRoot, 'hooks/check-cli.mjs')).href)})`, home), home);
}
{
  const home = freshHome('hook-crash');
  await crashInsideSettingsWrite(home);
  const hook = `await import(${JSON.stringify(pathToFileURL(path.join(pluginRoot, 'hooks/check-cli.mjs')).href)})`;
  report('B1 강제 종료 뒤 첫 세션 check-cli 훅', runDarwin(hook, home), home);
  report('B2 그다음 세션 check-cli 훅', runDarwin(hook, home), home);
}
function plantUnverifiable(home) {
  const dir = path.join(home, '.issue', 'locks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'global-user-settings.lock');
  fs.writeFileSync(file, JSON.stringify({
    version: 2, scope: 'global-user-settings', id: null, operation: 'settings .issue/settings.json',
    pid: process.pid, thread: 0, host: os.hostname(), startToken: null, acquiredAt: new Date(Date.now() - 600_000).toISOString(), token: 'stale-unverifiable',
  }));
  const old = new Date(Date.now() - 600_000);
  fs.utimesSync(file, old, old);
}
{
  const home = freshHome('unverifiable');
  plantUnverifiable(home);
  report('C1 확인할 수 없는 소유자(살아 있는 PID·시작 시각 없음, 10분 전 기록)', runDarwin(writeOnce, home), home);
}
{
  const home = freshHome('hook-unverifiable');
  plantUnverifiable(home);
  report('C2 확인할 수 없는 소유자가 남긴 lock 에서 check-cli 훅', runDarwin(`await import(${JSON.stringify(pathToFileURL(path.join(pluginRoot, 'hooks/check-cli.mjs')).href)})`, home), home);
}
