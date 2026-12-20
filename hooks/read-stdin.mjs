import { text as readText } from 'node:stream/consumers';

// hook 제한 시간(hooks.json timeout 5초)은 호스트가 프로세스를 띄운 순간부터 센다.
// 그래서 기한도 모듈 평가가 아니라 프로세스 시작(performance.timeOrigin)을 기준으로 잡는다(#605).
// 근거: 20코어에서 바쁜 프로세스 40개를 돌린 부하 중 닫히지 않는 stdin 20회 측정 — .issue/605/evidence/after/
export const stdinDeadline = performance.timeOrigin + 2500;

// readFileSync(0) 은 non-blocking stdin 파이프에서 입력이 늦으면 EAGAIN 으로 실패한다(#602).
// 입력이 끝내 닫히지 않으면 hook 제한 시간에 걸려 판정 없이 끝나므로, 기한에서 읽기를 멈추고 실패로 돌려준다.
export function readStdin(deadline = stdinDeadline) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('stdin deadline expired'), { code: 'STDIN_DEADLINE' })), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([readText(process.stdin), expired]).finally(() => clearTimeout(timer));
}
