## 작업 요약

멈춘 게 아니었습니다. 이 파일은 115개 테스트를 끝까지 도는 데 약 16분(927초)이 걸리고, 그동안 결과를 하나도 내보내지 못해 멈춘 것처럼 보였습니다.
테스트 본문이 거의 전부 `spawnSync` 라서 테스트 사이에 이벤트 루프가 돌 틈이 없습니다. 그래서 결과 보고(비동기 스트림)가 파일이 끝날 때까지 쌓이기만 했습니다.
이제 테스트마다 한 번 양보해 결과가 테스트마다 흘러갑니다. release-check 는 파일마다 제한 시간(기본 30분)을 두고, 넘으면 파일과 멈춘 테스트 이름을 남긴 뒤 실패로 집계합니다.

## 원인 확정 (재현 기록)

| 관찰 | 결과 | 원본 |
| --- | --- | --- |
| 이슈와 같은 명령, `timeout 240` | 14개 통과 뒤 출력 없음, exit 124, `Promise resolution is still pending…` | [01-timeout240-spec.txt](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/01-timeout240-spec.txt) |
| 부모 러너가 받은 이벤트 시각 | 1~14번 결과가 108.9초에 **한꺼번에** 도착. 첫 `await` 가 있는 15번에서 비로소 흘러감. 그 뒤로는 끝까지 아무것도 안 옴 | [02-event-arrival.txt](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/02-event-arrival.txt) |
| 그 사이 프로세스 | 파일 프로세스가 다음 테스트들의 `issue-plan.mjs register` 를 계속 띄우고 있었음(ps 확인) | — |
| 제한 없이 끝까지 실행 (수정 전) | **exit 0, 115/115 통과, 927초** | [05-full-run-unlimited.txt](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/05-full-run-unlimited.txt) |
| #588 premerge release-check 기록 | 같은 파일이 약 941초에 115/115 통과 | [03-prior-full-run-588.txt](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/03-prior-full-run-588.txt) |

`Promise resolution is still pending but the event loop has already resolved` 는 바깥 timeout 이 러너를 죽일 때 node 가 끝나지 않은 파일에 붙이는 문구라서 원인과 상관없습니다. #595 의 8분 대기와 이슈의 `timeout 150/300` 은 모두 파일이 끝나기 전에 끊은 것입니다.

## 변경 전후

| 항목 | 전 | 후 |
| --- | ---: | ---: |
| 전체 파일 실행 (`node --test …register.test.mjs`) | exit 0 · 927초 (1회) | **exit 0 · 958 / 955 / 934초 (3회 연속, 115/115)** |
| 결과가 도착한 시점의 수 (115개 테스트) | 2번 (108.9초에 1~14번, 끝에 나머지) | **115번 (테스트마다)** |
| 멈추는 테스트가 있을 때 release-check | 바깥 `timeout 30` 이 끊을 때까지 대기, 테스트 이름 없음 | **5초 제한에서 exit 1, `file=hang.test.mjs test=멈추는 테스트`** |
| 새 회귀 테스트를 이전 러너로 실행 | — | 3건 모두 실패(빨강) → 새 러너에서 통과 |

멈추는 fixture 에서의 출력(후):

```text
# release-check-runner: timeout=5000ms file=hang.test.mjs test=멈추는 테스트
hang.test.mjs tests= pass= fail= skipped= todo= exit=124 reason=missing-tap-summary
RELEASE_CHECK=fail hang.test.mjs
exit=1 elapsed=5s
```

원본: [before/04](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/04-release-check-hang-fixture.txt) · [after/04](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/after/04-release-check-hang-fixture.txt) · [3회 실행 요약](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/after/05-register-3-runs.txt) · [run1 도착 시각](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/after/05-run1-arrival.txt) · [이전 러너 빨강](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/after/06-new-regression-on-old-runner-red.txt)

## 변경 파일

- `scripts/release-check-progress.mjs` (신규) — 러너가 `--import` 로 싣는 preload. 테스트가 시작될 때마다 이름을 동기로 기록하고, 한 번 양보해 TAP 이 테스트마다 흘러가게 합니다.
- `scripts/release-check-runner.mjs` — 파일 단위 제한 시간 `SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS`(기본 30분). 넘으면 `# release-check-runner: timeout=<ms>ms file=<파일> test=<이름>` 을 남기고 프로세스 그룹을 끊어 exit 124. 값이 잘못됐으면 exit 2.
- `scripts/release-check.sh` — 헤더 주석에 제한 시간을 적었습니다. 집계 동작은 그대로입니다.
- `skills/issue-plan/scripts/issue-plan-register.test.mjs` — 루트 `beforeEach` 로 테스트마다 한 번 양보합니다. 직접 `node --test` 로 돌려도 진행이 보입니다.
- `scripts/release-check.test.mjs` — 비동기로 멈추는 경우, 동기로 멈추는 경우(`while` 루프), 잘못된 제한 값에 대한 회귀를 추가했습니다.

## 검증

- `node --test scripts/release-check.test.mjs`: 21/21 통과.
- `node --test skills/issue-plan/scripts/issue-plan-register.test.mjs`: 3회 연속 exit 0, 각 115/115.
- `sh scripts/release-check.sh`: 회귀 테스트 3044건 중 3042건 통과, 실패 0, skip 2. 이 파일도 release-check 안에서 115/115 통과했습니다. 다만 `platform-table --check` 하나가 실패해 `RELEASE_CHECK=fail platform-table` 로 끝났습니다. 이 실패는 수정하지 않은 main 에서도 똑같이 나는 기존 문제입니다. `docs/platforms.md` 의 측정 기준 트리가 낡아서 생기고, 다시 재는 일은 릴리즈 때 합니다(#590·#595 와 같은 처리). 원본: [after/07-release-check.txt](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/after/07-release-check.txt) · [main 에서의 같은 검사](https://github.com/Mineru98/samsara/blob/main/.issue/596/evidence/before/06-platform-table-on-main.txt)
- 코드 리뷰(issue-review): critical 0 / high 0 / medium 1 / low 1.

## 남은 이슈

- (리뷰 medium) `SAMSARA_RELEASE_CHECK_FILE_TIMEOUT_MS` 에 2147483647ms(약 24.8일)를 넘는 값을 넣으면 `setTimeout` 이 지연을 1ms 로 바꿉니다. 그러면 모든 파일이 바로 시간 초과로 끊깁니다. 상한 검사가 필요합니다.
- (리뷰 low) 자식 프로세스를 띄우는 것부터 실패하면(`error` 만 오고 `exit` 가 오지 않으면) 타이머와 임시 폴더 정리가 돌지 않습니다. 그러면 러너가 제한 시간까지 남아 있을 수 있습니다.
- 이 파일 자체가 약 16분 걸립니다. 거의 모든 테스트가 `registerAll`(자식 프로세스 약 400개, 6~8초)을 다시 돕니다. 줄이려면 fixture 를 재사용하도록 구조를 바꿔야 해서 이번 범위에서 뺐습니다. 기본 제한 30분도 이 소요 시간을 기준으로 잡았습니다.
