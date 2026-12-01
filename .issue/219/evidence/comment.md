## 작업 요약

0.4.0 구현이 모두 들어온 main `888cb27` 을 5.6·22.3·29.4 기준으로 점검했습니다. 쓰이지 않는 export 2개와 운영 코드가 부르지 않는 checkpoint ref 함수를 지우고, 같은 식의 저장소 식별자 계산 3벌을 하나로 모았습니다. ADR 을 구현과 대조해 고치고, T01~T70 상태 보고서를 실제 실행 결과로 완성했습니다.

## 변경 전후

화면 변경이 없어 캡처는 생략했습니다. 근거는 회귀 실행 결과와 지표입니다.

| 항목 | 전 `888cb27` | 후 `3046b88` 코드 |
| --- | ---: | ---: |
| 전체 테스트 (53개 파일) | 873 | 872 |
| 통과 | 872 | 871 |
| 실패 | 0 | 0 |
| skip (`pwsh` 없음) | 1 | 1 |
| `check-shared` / capability bundle `--check` / `verify-distribution` | exit 0 / 0 / 0 | exit 0 / 0 / 0 |
| 손으로 쓴 제품 코드 줄 | 22,197 | 22,165 |

1건 감소는 지운 checkpoint ref 테스트입니다. T 번호별 실행 결과는 전후가 같습니다. 실제 `wt` v0.83.0 을 `SAMSARA_TEST_WT` 로 지정해 Worktrunk 테스트도 모두 실행했습니다.

T01~T70 집계는 passed 66, not-run 3(T32, T40, T56), not-applicable 1(T30), failed 0 입니다. 실행하지 않은 것은 통과로 적지 않았습니다.

원본은 `.issue/219/evidence/` 에 있습니다. `before/regression.txt`·`after/regression.txt` 는 러너 출력, `after/tap/` 는 파일별 TAP, `after/t-report.md` 는 T 번호 집계, `before/metrics.txt`·`after/metrics.txt` 는 29.4 지표입니다. 러너와 집계 스크립트(`regression.sh`, `t-report.mjs`, `t-status.mjs`, `metrics.mjs`)도 같은 폴더에 있어 다시 돌릴 수 있습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs` 에서 `LOCK_SCOPES` 를 지우고 `repositoryId` 를 더했습니다.
- `tools/shared/issue-phase-contract.mjs` 에서 `parsePhaseEnvelope` 를 지웠습니다.
- `tools/shared/issue-recovery.mjs`, `issue-recovery.test.mjs` 에서 checkpoint ref 함수와 그 테스트를 지웠습니다.
- `tools/shared/issue-journal.mjs`, `skills/issue-merge/scripts/issue-merge-guard.mjs`, `issue-merge-scheduler.mjs` 가 `repositoryId` 를 씁니다.
- 생성 사본과 capability bundle 은 빌드 스크립트로 다시 만들었습니다.
- `docs/architecture/0.4.0/22-complexity-review.md` 를 새로 썼습니다. 5.6 항목별 결과와 조치, 22.3 설정 대조, 29.4 지표가 있습니다.
- `11-adr.md` 의 ADR-002·004·006·007·010·012·013·014·016·017 과 서두를 구현에 맞게 고쳤습니다.
- `16-test-status-report.md` 에 T01~T70 전체 표와 전체 회귀(T39), #264 결과 반영을 더했습니다.
- `09-risk-register.md` R-17 에 CI 결정을 적고, `14`·`README.md` 를 고쳤습니다.

## 검증

- `SAMSARA_TEST_WT=<wt> sh .issue/219/evidence/regression.sh <tap-dir>` 를 변경 전후로 돌렸습니다. 실패 0 입니다.
- 22.3 의 세 예시는 모두 없습니다. 나머지 설정 키에도 같은 동작을 두 키가 정하는 곳은 없습니다.
- 코드 리뷰(`issue-review`, 별도 서브에이전트): 대상 24개 파일 모두 검토, 지적 0건(critical 0 · high 0 · medium 0 · low 0). 결과는 `evidence/review.json` 입니다.

## 남은 이슈

- [#339](https://github.com/Mineru98/samsara/issues/339) (`version:0.4.0`, bug). T32·T56 은 처리 코드는 있지만 실행하는 자동 테스트가 없습니다.
- [#340](https://github.com/Mineru98/samsara/issues/340) (다음 배치). 원자적 JSON 쓰기 5벌 등 동작을 바꾸지 않는 헬퍼 중복 정리입니다.
- [#341](https://github.com/Mineru98/samsara/issues/341) (다음 배치). 전체 회귀와 `verify-distribution` 을 릴리즈 흐름에 묶는 일입니다(R-17).
- T40(실제 마켓플레이스 설치, macOS·Windows)은 실행하지 않았습니다. 실제 `wt` 는 aarch64 musl 빌드 하나로만 돌렸습니다.
- #340·#341 은 다음 배치용 `version:` 라벨이 저장소에 없어 버전 라벨 없이 등록했습니다.
