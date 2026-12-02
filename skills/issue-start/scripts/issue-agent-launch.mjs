/**
 * issue-agent-launch.mjs — herdr agent 를 띄우는 명령을 그 agent 이름의 lock 아래에서 실행한다(#257, 설계 13장·23.6).
 *
 *   node issue-start.mjs agent-launch <name> [--observed-at <epoch-ms>] [--wait-ms <n>] -- <command> [args...]
 *
 * herdr 의 agent 이름은 살아 있는 agent 사이에서 하나다. 같은 이름을 띄우는 실행 주체(herdr-orch start-tab, issue-create 의
 * herdr 착수, watchdog 의 교체 오케스트레이터)는 이 명령으로 감싸 확인과 생성을 한 lock 구간에 넣는다.
 * 겹치는 agent 가 있는지는 감싼 명령이 lock 안에서 정한다. 이 명령은 구간을 직렬화하고 기록만 남긴다.
 *
 * --observed-at 은 호출자가 "띄워야 한다" 고 판단한 관측 시각이다. 그 뒤에 같은 이름의 launch 기록이 갱신됐으면
 * 관측이 낡은 것이라 실행하지 않는다. watchdog 둘이 같은 회차에 같은 판단을 해도 교체가 한 번만 일어나는 근거다.
 *
 * 기록은 Operation Journal 의 `agent-launch` 작업이다(idempotencyKey `agent-launch:<name>`). 정본은 herdr 의 실제 agent 목록이다.
 * 기록은 언제 띄우려 했고 감싼 명령이 어떤 exit 로 끝났는지(errorCode `EXIT_<n>`)만 남긴다. 중간에 죽으면 running 으로 남는다.
 *
 * exit  감싼 명령의 exit · 75 실행하지 않음(다른 실행이 lock 을 쥠, 관측 뒤 다른 launch)
 *       76 lock·Journal 오류(herdr 이름 규칙에 맞지 않는 이름 포함) · 2 옵션·명령 누락
 * stdout·stderr 는 감싼 명령의 것이다. 실행하지 않았거나 실패했을 때만 stderr 에 `AGENT_LAUNCH=<skipped|error> …` 한 줄을 더한다.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { beginOperation, listOperations, transition } from './issue-journal.mjs';
import { LockError, withLocks } from './issue-lock.mjs';
import { redact } from './issue-redact.mjs';

export const OPERATION_TYPE = 'agent-launch';
export const EXIT_SKIPPED = 75;
export const EXIT_FAILED = 76;
const DEFAULT_WAIT_MS = 1000;

export const launchKey = (name) => `${OPERATION_TYPE}:${name}`;

/** 관측 시각 뒤에 갱신된 같은 이름의 launch 기록. 끝난 것도 센다. 관측 뒤에 누군가 띄웠거나 띄우려 했다는 뜻이다. */
export function launchedSince(root, name, observedAt) {
  return listOperations(root)
    .map((item) => item.record)
    .find((op) => op?.operationType === OPERATION_TYPE && op.idempotencyKey === launchKey(name)
      && Date.parse(op.updatedAt) >= observedAt) ?? null;
}

/**
 * name 의 agent lock 안에서 run 을 부른다. run 은 감싼 명령의 exit code 를 돌려준다. lock 을 쥔 채 부르므로 자식은 lock token 을 물려받는다.
 * 돌려주는 값: { status: 'skipped', reason: 'busy' | 'launched-since', operationId? } | { status: 'ran', code, operationId }
 */
export function launchAgent(root, name, run, { observedAt = null, waitMs = DEFAULT_WAIT_MS } = {}) {
  try {
    return withLocks([{ scope: 'agent', id: name }], () => {
      if (observedAt !== null) {
        const newer = launchedSince(root, name, observedAt);
        if (newer) return { status: 'skipped', reason: 'launched-since', operationId: newer.operationId };
      }
      const op = transition(transition(beginOperation({ cwd: root, operationType: OPERATION_TYPE, idempotencyKey: launchKey(name) }), 'prepared'), 'running');
      const code = run();
      // 감싼 명령은 이미 끝났다(tab 을 만들었을 수 있다). 기록을 닫지 못해도 그 결과를 lock 오류로 바꾸지 않는다.
      try {
        transition(op, 'completed', code === 0 ? {} : { errorCode: `EXIT_${code}` });
      } catch (error) {
        console.error(`AGENT_LAUNCH=warn code=${error.code ?? 'INTERNAL_ERROR'} 기록 ${op.operationId} 를 닫지 못했다: ${redact(error.message)}`);
      }
      return { status: 'ran', code, operationId: op.operationId };
    }, { cwd: root, operation: `agent-launch ${name}`, timeoutMs: waitMs });
  } catch (error) {
    if (error instanceof LockError && error.code === 'LOCK_TIMEOUT') return { status: 'skipped', reason: 'busy' };
    throw error;
  }
}

const USAGE = '사용법: node issue-start.mjs agent-launch <name> [--observed-at <epoch-ms>] [--wait-ms <n>] -- <command> [args...]';

export function runAgentLaunchCli(argv, root) {
  const split = argv.indexOf('--');
  const head = split < 0 ? argv : argv.slice(0, split);
  const [name, ...options] = head;
  const command = split < 0 ? [] : argv.slice(split + 1);
  if (head.includes('--help') || head.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  const opts = {};
  const numeric = { '--observed-at': ['observedAt', 'epoch 밀리초'], '--wait-ms': ['waitMs', '밀리초'] };
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    const value = options[i + 1];
    if (!numeric[option]) return usageError(`알 수 없는 옵션: ${option}`);
    const [key, unit] = numeric[option];
    if (value === undefined || value === '') return usageError(`${option} 에 값이 필요하다 (0 이상의 정수, ${unit})`);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return usageError(`${option} 는 0 이상의 정수(${unit})다: ${value}`);
    opts[key] = Number(value);
    i += 1;
  }
  if (!name || name.startsWith('-') || command.length === 0) return usageError('agent 이름과 -- 뒤의 명령이 필요하다');
  if (!root) {
    console.error('AGENT_LAUNCH=error code=INVALID_REPOSITORY git 저장소 안에서 실행한다');
    return EXIT_FAILED;
  }

  let result;
  try {
    result = launchAgent(root, name, () => {
      const r = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
      if (r.error) console.error(`AGENT_LAUNCH=error code=SPAWN_FAILED ${redact(r.error.message)}`);
      return r.status ?? 1;
    }, opts);
  } catch (error) {
    console.error(`AGENT_LAUNCH=error code=${error.code ?? 'INTERNAL_ERROR'} ${redact(error.message)}`);
    return EXIT_FAILED;
  }
  if (result.status === 'skipped') {
    console.error(`AGENT_LAUNCH=skipped reason=${result.reason} name=${name}${result.operationId ? ` operation=${result.operationId}` : ''}`);
    return EXIT_SKIPPED;
  }
  return result.code;
}

function usageError(message) {
  console.error(`AGENT_LAUNCH=error code=INVALID_REQUEST ${redact(message)}\n\n${USAGE}`);
  return 2;
}
