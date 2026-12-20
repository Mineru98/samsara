## 작업 요약 (보완판)

`hooks/start-gate.mjs`와 `hooks/issue-create.mjs`가 stdin을 `readFileSync(0)`로 읽어서, 입력이 늦게 오면 `EAGAIN`으로 실패했습니다. start-gate는 이때 명령을 거부했고, issue-create는 검사를 건너뛰었습니다.
두 hook 모두 `check-cli.mjs`와 같은 방식(`node:stream/consumers`의 `text(process.stdin)`)으로 stdin을 끝까지 비동기로 읽게 바꿨습니다.
merge 전 비판 검토에서 "stdin이 끝내 닫히지 않으면 새 start-gate가 거부하지 않고 hook 제한 시간(5초)까지 멈춘다"는 지적이 나왔고, 재현해서 확인했습니다. 그래서 start-gate는 원래 있던 판정 기한(4초)이 지나면 읽기를 끊고 거부하도록 보완했습니다(`fb98ec33`).

이 코멘트는 앞선 리포트를 대신합니다. 앞선 리포트의 `release-check` 통과 기록은 커밋 전에 돌린 것이었습니다. `release-check`는 HEAD 사본을 검사하므로 그 기록은 수정 전 코드에 대한 결과였고, 아래에 커밋된 코드로 다시 잰 결과를 적었습니다.

## 측정 비교

같은 PreToolUse 입력(`git status`)을 전달 방식별로 넣어 판정을 셌습니다. allow는 exit 0이면서 출력이 비어 있는 경우만 셉니다. 크래시나 시간 초과는 other로 따로 셉니다.

| hook | 전달 방식 | 전 | 후 | 변화 |
| --- | --- | ---: | ---: | ---: |
| start-gate | pipe | allow 20/20 | allow 20/20 | 0 |
| start-gate | redirect | allow 20/20 | allow 20/20 | 0 |
| start-gate | 50ms 지연 pipe | allow 0/20 (inspection failed 20) | allow 20/20 | **+20** |
| start-gate | 닫히지 않는 입력 (5초 제한) | 거부 3/3 | 거부 3/3 (약 4초) | 0 (fail-closed 유지) |
| issue-create | pipe | allow 20/20 | allow 20/20 | 0 |
| issue-create | redirect | allow 20/20 | allow 20/20 | 0 |
| issue-create | 50ms 지연 pipe | allow 0/20 (inspection failed 20) | allow 20/20 | **+20** |

측정: `sh .issue/602/evidence/repro.sh <repo> 20`, node v26.15.0, Linux aarch64. 실행마다 판정이 같아서 중앙값 대신 전체 횟수를 셌습니다.
원본: 전 `.issue/602/evidence/before/stdin-delay-v2.txt`(수정 전 코드인 main 체크아웃에서 측정), 처음 파일을 고치기 전에 잰 원본은 `before/stdin-delay.txt`, 후 `after/stdin-delay.txt`.

## 변경 파일

- `hooks/start-gate.mjs` — stdin을 `await text(process.stdin)`로 읽고, 판정 기한(`deadline`)까지 끝나지 않으면 읽기를 끊고 거부합니다. 읽기 실패와 깨진 JSON도 이전처럼 거부합니다.
- `hooks/issue-create.mjs` — 직접 실행될 때의 진입부만 같은 방식으로 바꿨고, 쓰지 않게 된 `readFileSync` import를 지웠습니다.
- `hooks/start-gate-fail-closed.test.mjs` — 지연 입력 판정을 5회 반복 검사하고, 빈 입력·깨진 JSON·읽기 실패(EISDIR)·닫히지 않는 입력(5초 안에 거부)을 검사합니다.
- `hooks/issue-create.test.mjs` — 지연 입력 판정을 5회 반복 검사하고, 깨진 JSON일 때 `invalid JSON` 안내가 나오는지 확인합니다.

## 검증

- 새 지연 입력 테스트 2건은 수정 전 코드에서 실패하고, 수정 후에는 통과합니다.
- `node --test hooks/*.test.mjs`: 614개 통과, 실패 0 (`after/hooks-test.txt`)
- `sh scripts/release-check.sh` (HEAD `fb98ec33`): 전체 테스트 3087개 중 3085개 통과, 실패 0, 건너뜀 2. 배포 검사는 통과 12, 미실행 2. 다만 `platform-table` 하나가 실패해서 `RELEASE_CHECK=fail platform-table`입니다. 코드가 바뀌어 `docs/platforms.md`의 측정 기준 트리가 HEAD와 달라졌기 때문이고, 이 저장소는 릴리즈 때 다시 잽니다(#596·#599와 같은 처리). 원본: `after/release-check.txt`
- macOS·Windows·pwsh 경로는 Linux 장비라 실행하지 못했습니다.
- 코드 리뷰(`issue-review`, 독립 서브에이전트, `fb98ec33` 기준): critical 0 / high 0 / medium 0 / low 3

## 남은 이슈

- (리뷰 low) '닫히지 않는 입력' 테스트 자체에 시간 제한이 없습니다. 기한 처리가 깨지면 이 테스트는 실패로 끝나지 않고 멈춥니다.
- (리뷰 low) 지연 입력 헬퍼 `runDelayed`가 두 테스트 파일에 똑같이 들어 있습니다.
- (리뷰 low) `issue-create.mjs`는 stdin이 닫히지 않으면 hook 제한 시간까지 멈춥니다. 원래 실패하면 통과시키는 hook이라 결과는 같지만, 명령이 그만큼 늦어지고 안내도 남지 않습니다.
- `issue-create.mjs`는 읽기 실패나 깨진 JSON일 때 예전처럼 거부하지 않고 안내만 남깁니다. 요구사항이 "기존 동작 유지"여서 바꾸지 않았습니다.
- `docs/platforms.md` 다시 측정(릴리즈 때).
