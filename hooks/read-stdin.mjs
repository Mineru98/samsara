import { text as readText } from 'node:stream/consumers';

// hook 제한 시간(hooks.json timeout 5초)은 호스트가 프로세스를 띄운 순간부터 센다.
// 그래서 기한도 모듈 평가가 아니라 프로세스 시작(performance.timeOrigin)부터 잰 ms 로 잡는다(#605).
// 근거: 20코어에서 바쁜 프로세스 40·100개를 돌린 부하 중 닫히지 않는 stdin 20회 측정 — .issue/605/evidence/after/
export const stdinBudget = 2500;
// 기동이 기한을 넘길 만큼 늦어도 이미 들어온 입력은 읽을 수 있게, 기한 타이머에 최소 여유를 둔다(#605 리뷰).
const minimumWait = 200;

// readFileSync(0) 은 non-blocking stdin 파이프에서 입력이 늦으면 EAGAIN 으로 실패한다(#602).
// 입력이 끝내 닫히지 않으면 hook 제한 시간에 걸려 판정 없이 끝나므로, 기한에서 읽기를 멈추고 STDIN_DEADLINE 으로 실패시킨다.
// 기한이 지나도 stdin 읽기는 남아 있으니 호출자는 끝낼 때 process.stdin.destroy() 를 불러야 프로세스가 종료된다.
export function readStdin() {
  let timer;
  const expired = new Promise((_, reject) => {
    // performance.now() 는 timeOrigin 부터 잰 단조 시계라 시스템 시계 조정에 흔들리지 않는다.
    timer = setTimeout(() => reject(Object.assign(new Error('stdin deadline expired'), { code: 'STDIN_DEADLINE' })), Math.max(minimumWait, stdinBudget - performance.now()));
  });
  return Promise.race([readText(process.stdin), expired]).finally(() => clearTimeout(timer));
}
