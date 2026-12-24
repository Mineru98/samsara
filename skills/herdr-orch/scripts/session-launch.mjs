/**
 * session-launch.mjs — 저장소에 저장한 하위 세션 규칙(`session.*`)을 tab 실행 명령과 첫 프롬프트로 바꾼다(#621).
 *
 *   node session-launch.mjs launch <start|merge>       설정한 실행 명령 한 줄. `session.<역할>` 이 비었으면 아무것도 내지 않는다
 *   node session-launch.mjs prompt <실행 명령> <프롬프트>   공통 지시 파일·기준 브랜치·CI 유무를 끝에 한 번 붙인 프롬프트
 *   node session-launch.mjs no-ci                      저장소 설정의 merge.noCi (true|false, 없으면 빈 줄)
 *
 * 설정값이 잘못됐거나 공통 지시 파일을 쓸 수 없으면 stderr 에 `✗ <원인>` 을 내고 exit 1 이다.
 * 실행 명령은 셸에서 실행되므로 값은 스키마의 허용 문자로 제한하고, 셸이 해석할 문자가 있으면 작은따옴표로 감싼다.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { redact } from './issue-redact.mjs';
import { readFailureReason, readSettingsFile, repoSettingsLocation, resolveSettingValue } from './issue-settings.mjs';

/** 역할과 도구를 정했을 때 비워 둔 값. start-tab.sh 의 기본 명령, merge-launch.sh 사다리의 1단계와 같다. */
const DEFAULTS = {
  start: { cc: { mode: 'dev', model: 'opus' }, cx: { mode: 'dev', model: 'gpt-6.1-terra', effort: 'high' } },
  merge: { cc: { mode: 'dev', model: 'opus', effort: 'high' }, cx: { model: 'gpt-6.1-terra', effort: 'high' } },
};

const quote = (word) => (/^[A-Za-z0-9._:/=-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

function repoLocation() {
  try {
    return repoSettingsLocation();
  } catch {
    return null; // git 저장소 밖(merge-launch.sh 단독 실행). 저장소 설정이 없는 것과 같다
  }
}

function launchCommand(role) {
  const repo = repoLocation();
  const user = path.join(os.homedir(), '.issue', 'settings.json');
  const sources = [
    ...(repo ? [{ source: 'repo', file: repo.file, settings: readSettingsFile(repo.file) }] : []),
    { source: 'user', file: user, settings: readSettingsFile(user) },
  ];
  const set = {};
  for (const key of ['runner', 'mode', 'model', 'effort']) {
    const { value } = resolveSettingValue(`session.${role}.${key}`, { sources });
    if (value != null) set[key] = value;
  }
  if (Object.keys(set).length === 0) return '';
  const runner = set.runner ?? (process.env.ORCH === 'codex' ? 'cx' : 'cc');
  const { mode, model, effort } = { ...DEFAULTS[role][runner], ...set };
  const words = [runner];
  if (mode) words.push(`--mode=${mode}`);
  if (runner === 'cx') words.push('--model', model, '-c', `model_reasoning_effort=${effort}`);
  else words.push(`--model=${model}`, ...(effort ? [`--effort=${effort}`] : []));
  return words.map(quote).join(' ');
}

/** 저장소 설정에 이미 있는 기준 브랜치와 CI 유무. 형식이 틀린 값은 다른 reader 처럼 없는 것으로 보고 tab 을 막지 않는다. */
function repoFacts(repo) {
  const { git, merge } = repo ? readSettingsFile(repo.file) : {};
  return {
    base: typeof git?.baseBranch === 'string' ? git.baseBranch : '',
    noCi: typeof merge?.noCi === 'boolean' ? merge.noCi : null,
  };
}

/** 저장소 안의 일반 파일이면 절대 경로. 파일은 저장소마다 다르므로 저장소 설정에서만 읽는다. 링크를 푼 실제 위치가 밖이면 거절한다. */
function instructionsFile(repo) {
  if (!repo) return null;
  const { value: relative } = resolveSettingValue('session.instructions', { sources: [{ source: 'repo', file: repo.file, settings: readSettingsFile(repo.file) }] });
  if (relative == null) return null;
  const fail = (why) => { throw new Error(`공통 지시 파일을 쓸 수 없다: ${relative} — ${why}. ${repo.file} 의 session.instructions 를 고친다`); };
  if (path.isAbsolute(relative)) fail('저장소 루트 기준 상대 경로여야 한다');
  const root = fs.realpathSync(repo.checkout ?? execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).replace(/\n$/, ''));
  const inside = (file) => file.startsWith(root + path.sep);
  const file = path.resolve(root, relative);
  if (!inside(file)) fail('저장소 밖이다');
  let real;
  try {
    real = fs.realpathSync(file);
    if (!inside(real)) fail('심볼릭 링크가 저장소 밖을 가리킨다');
    if (!fs.statSync(real).isFile()) fail('일반 파일이 아니다');
    fs.accessSync(real, fs.constants.R_OK);
  } catch (error) {
    if (!error.code) throw error;
    fail(readFailureReason(error));
  }
  return file;
}

function sessionPrompt(command, prompt) {
  const repo = repoLocation();
  const facts = [];
  const { base, noCi } = repoFacts(repo);
  if (base) facts.push(`기준 브랜치 ${base}`);
  if (noCi != null) facts.push(noCi ? 'GitHub CI 없음(merge.noCi=true)' : 'GitHub CI 있음(merge.noCi=false)');
  const file = instructionsFile(repo);
  // 설정이나 LAUNCH 가 도구를 바꾸면 스킬을 부르는 첫 글자도 그 도구에 맞춘다: cc 는 /, cx 는 $
  const sigil = { cc: '/', cx: '$' }[command.split(' ')[0]];
  const text = sigil ? prompt.replace(/^[/$](?=(?:samsara:)?issue-)/, () => sigil) : prompt;
  const notes = [
    ...(facts.length ? [`저장소 설정: ${facts.join(', ')}.`] : []),
    ...(file ? [`착수 전에 공통 지시 파일 ${file} 을 끝까지 읽고 따른다.`] : []),
  ];
  return notes.length ? `${text} — ${notes.join(' ')}` : text;
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'launch' && Object.hasOwn(DEFAULTS, args[0] ?? '')) console.log(launchCommand(args[0]));
  else if (command === 'prompt' && args.length === 2) console.log(sessionPrompt(...args));
  else if (command === 'no-ci') console.log(repoFacts(repoLocation()).noCi ?? '');
  else throw new Error('사용법: session-launch.mjs launch <start|merge> | prompt <실행 명령> <프롬프트> | no-ci');
} catch (error) {
  console.error(`✗ ${redact(error.message)}`);
  process.exit(1);
}
