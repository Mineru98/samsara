## 작업 요약

`hooks/start-gate.mjs`와 `hooks/issue-create.mjs`가 stdin을 `readFileSync(0)`로 읽어서, 입력이 늦게 오면 `EAGAIN`으로 실패했습니다. start-gate는 이때 명령을 거부했고, issue-create는 검사를 건너뛰었습니다.
두 hook 모두 `check-cli.mjs`와 같은 방식(`node:stream/consumers`의 `text(process.stdin)`)으로 바꿔 stdin을 끝까지 비동기로 읽게 했습니다. 이제 입력이 언제 들어오든 같은 명령은 같은 판정을 받습니다. 읽기 실패나 깨진 JSON일 때의 기존 동작은 그대로입니다.

## 측정 비교

같은 PreToolUse 입력(`git status`)을 전달 방식별로 20회씩 넣어 판정을 셌습니다.

| hook | 전달 방식 | 전 (허용) | 후 (허용) | 변화 |
| --- | --- | ---: | ---: | ---: |
| start-gate | pipe | 20/20 | 20/20 | 0 |
| start-gate | redirect | 20/20 | 20/20 | 0 |
| start-gate | 50ms 지연 pipe | 0/20 (inspection failed 20) | 20/20 | **+20** |
| issue-create | pipe | 20/20 | 20/20 | 0 |
| issue-create | redirect | 20/20 | 20/20 | 0 |
| issue-create | 50ms 지연 pipe | 0/20 (inspection failed 20) | 20/20 | **+20** |

측정: `sh .issue/602/evidence/repro.sh <repo> 20`, node v26.15.0, Linux. 원본은 `.issue/602/evidence/before/stdin-delay.txt`, `.issue/602/evidence/after/stdin-delay.txt`. 판정 횟수는 실행마다 같아서 중앙값 대신 20회 전체를 셌습니다.

## 변경 파일

- `hooks/start-gate.mjs` — stdin을 `await text(process.stdin)`으로 읽습니다. 실패하면 이전과 똑같이 deny합니다.
- `hooks/issue-create.mjs` — 직접 실행될 때의 진입부만 같은 방식으로 바꿨고, 쓰지 않게 된 `readFileSync` import를 지웠습니다.
- `hooks/start-gate-fail-closed.test.mjs` — 지연 입력 판정을 5회 반복 검사하고, 빈 입력·깨진 JSON·읽기 실패(디렉터리를 stdin으로 넘겨 EISDIR)가 deny되는지 확인합니다.
- `hooks/issue-create.test.mjs` — 지연 입력 판정을 5회 반복 검사하고, 깨진 JSON일 때 `invalid JSON` 안내가 나오는지 확인합니다.

## 검증

- 새 지연 입력 테스트는 수정 전 코드에서 2건 모두 실패하고, 수정 후에는 통과합니다.
- `node --test hooks/*.test.mjs`: 613개 통과, 실패 0
- `sh scripts/release-check.sh`: `RELEASE_CHECK=pass` (pass 12 · fail 0 · not-run 2. macOS·Windows·pwsh 경로는 Linux 장비라 돌리지 못함)
- hook 진입점(`hooks/*.mjs`)에 `readFileSync(0)`가 남아 있지 않습니다. 남은 것은 주석과 테스트용 shim뿐입니다.
- 코드 리뷰(`issue-review`, 독립 서브에이전트): critical 0 / high 0 / medium 0 / low 1

## 남은 이슈

- (low, 리뷰) 지연 입력 테스트 헬퍼 `runDelayed`가 두 테스트 파일에 똑같이 들어 있습니다. 동작 문제는 아니고, 필요하면 `tests/` 아래 공용 헬퍼로 옮길 수 있습니다.
- `issue-create.mjs`는 읽기 실패나 깨진 JSON일 때 예전처럼 거부하지 않고 안내만 남깁니다. 요구사항이 "기존 동작 유지"여서 바꾸지 않았습니다.
