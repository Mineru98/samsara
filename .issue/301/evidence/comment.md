## 작업 요약

설정 쓰기 lock 을 "콜백이 짧고 자식 프로세스를 띄우지 않는" brief lock 으로 표시했습니다. 자식이 정의상 없으니 자식 스캔(Linux `/proc` 전용) 없이도 죽은 소유자의 lock 을 회수합니다. 그래서 macOS·Windows 에서도 강제 종료 뒤 다음 설정 쓰기가 바로 성공합니다.
소유자를 끝내 확인할 수 없는 lock(Windows 의 PID 재사용, 다른 host, 깨진 기록)은 지우지 않습니다. 대신 기한보다 오래된 경우 기다리지 않고, 지울 파일 경로를 담은 `LOCK_OWNER_UNKNOWN` 으로 바로 멈춥니다. check-cli 훅은 같은 안내를 한 줄로 보여 줍니다.
brief 가 없는 lock(issue·worktree 등)과 이전 버전 기록의 판정은 ADR-007 그대로입니다.

## 성능 비교

macOS 를 흉내 낸 환경(Linux 에서 `process.platform` 을 `darwin` 으로 바꾼 자식 프로세스)에서 잰 값입니다. 시작 시각 확인은 macOS 와 같은 `ps -o lstart=` 경로를 타고, 자식 스캔은 비 Linux 분기대로 꺼집니다.

| 시나리오 | 전 (ms) | 후 (ms) | 변화 |
| --- | ---: | ---: | ---: |
| A1 강제 종료 직후 다음 설정 쓰기 | 10,043 (실패) | 54 (성공) | **-99%** |
| A2 그다음 설정 쓰기 | 10,034 (실패) | 57 (성공) | **-99%** |
| B1 강제 종료 뒤 첫 세션 check-cli 훅 | 10,162 | 163 | **-98%** |
| B2 그다음 세션 check-cli 훅 | 10,147 | 155 | **-98%** |
| C1 확인 불가 소유자(10분 전 기록)에서 설정 쓰기 | 10,041 (실패) | 67 (경로 안내와 함께 실패) | **-99%** |
| C2 확인 불가 소유자 lock 에서 check-cli 훅 | 10,161 | 164 | **-98%** |
| A0 lock 없는 설정 쓰기(기준) | 47 | 67 | +20ms |
| B0 lock 없는 check-cli 훅(기준) | 189 | 182 | -7ms |

측정: `node .issue/301/evidence/repro-301.mjs <플러그인 루트>`. 후는 3회 중앙값입니다. 전은 1회이며, 매번 기한(10초)을 다 기다리는 결정적 경로입니다. 기준값(A0·B0)의 차이는 실행 간 잡음 범위입니다.
원본: [before/repro.txt](https://github.com/Mineru98/samsara/blob/main/.issue/301/evidence/before/repro.txt), [after/repro-1.txt](https://github.com/Mineru98/samsara/blob/main/.issue/301/evidence/after/repro-1.txt), [after/repro-2.txt](https://github.com/Mineru98/samsara/blob/main/.issue/301/evidence/after/repro-2.txt), [after/repro-3.txt](https://github.com/Mineru98/samsara/blob/main/.issue/301/evidence/after/repro-3.txt)

C1 이후 안내 문구 예시입니다.

```text
LOCK_OWNER_UNKNOWN: global-user-settings (<home>/.issue/locks/global-user-settings.lock) — 소유자(pid 2036387 @ <host>)를 확인할 수 없어 회수하지 않았다. 그 프로세스가 끝났다면 <home>/.issue/locks/global-user-settings.lock 를 지우고 다시 실행한다.
```

## 변경 파일

- `tools/shared/issue-lock.mjs`: `withLocks` 의 `brief` 옵션을 추가했습니다. brief lock 은 token 을 자식에게 물려주지 않고 기록에 `brief: true` 를 남깁니다. 소유자가 죽었으면(PID 없음·zombie·시작 시각 불일치) 자식 스캔 없이 회수합니다. brief 대기자는 기한보다 오래된 확인 불가 소유자 앞에서 바로 멈춥니다. lock 파일 시각을 잡은 순간으로 맞추고, `LOCK_OWNER_UNKNOWN` 메시지에 지울 파일 안내를 붙였습니다.
- `tools/shared/issue-settings.mjs`: `updateSettingsFile` 의 lock 옵션에 `brief: true` 한 줄만 바꿨습니다(#262·#302 와 겹치는 파일).
- `hooks/check-cli.mjs`: 남은 lock 때문에 기록하지 못하면 lock 경로를 담은 경고 한 줄을 냅니다.
- `docs/architecture/0.4.0/11-adr.md`: ADR-007 에 `보강 (#301)` 을 기록했습니다.
- 테스트: `tools/shared/issue-lock.test.mjs`(brief lock 7건), `tools/shared/issue-settings.test.mjs`(강제 종료 뒤 회수 1건), `hooks/check-cli.test.mjs`(남은 lock 안내 1건).
- `skills/*/scripts/issue-lock.mjs`·`issue-settings.mjs` 사본과 `contracts/issue-phase-capability-bundle-v1.json` 은 빌드 스크립트로 다시 생성했습니다.

## 검증

- `node --test tools/shared/*.test.mjs hooks/*.test.mjs scripts/*.test.mjs skills/*/scripts/*.test.mjs` 486/486 통과
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check` 통과
- 새 행동 테스트를 수정 전 코드에 돌려 실패를 확인했습니다. 회수·즉시 실패·자식 표식·설정 회수·check-cli 안내 테스트가 모두 실패합니다. 획득 시각 테스트는 시각을 맞추는 한 줄만 뺀 사본에서 실패하는 것을 확인했습니다. 기존 계약을 지키는 테스트(brief 없는 lock 은 비 Linux 에서 계속 보류, 살아 있는 소유자는 회수하지 않음)는 전후 모두 통과합니다.
- 코드 리뷰(issue-review, 2회): critical 0 · high 0 · medium 0 · low 3. 1회차 medium(check-cli 안내 테스트 없음)은 테스트를 추가해 해소했습니다.
- 실제 macOS·Windows 에서는 실행하지 못했습니다. 저장소에 해당 CI 가 없어 위 흉내 환경으로 검증했습니다.

## 남은 이슈

- (low) 즉시 실패 판정은 로컬 시계와 lock 파일 mtime 을 비교합니다. 네트워크 홈의 서버 시계가 10초 넘게 어긋나면, 기다렸으면 성공했을 동시 쓰기가 바로 실패할 수 있습니다. lock 은 지우지 않습니다.
- (low) `brief` 는 호출자 선언이라 강제되지 않습니다. 지금 유일한 호출자 `updateSettingsFile` 은 동기 콜백이고 자식을 띄우지 않습니다.
- (low) `hooks/check-cli.mjs` 가 남은 lock 경로를 모듈 변수로 넘깁니다.
- Windows 는 프로세스 시작 시각을 읽지 못해, 죽은 소유자의 PID 가 재사용되면 여전히 회수하지 않고 경로 안내와 함께 멈춥니다(완료 기준의 두 번째 갈래). 회수까지 하려면 Windows 시작 시각 판정이 필요합니다.
