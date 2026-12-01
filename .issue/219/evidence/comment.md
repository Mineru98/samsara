## 작업 요약

0.4.0 구현이 모두 들어온 main `888cb27` 을 5.6·22.3·29.4 기준으로 점검했습니다. 쓰이지 않는 export 2개와 운영 코드가 부르지 않는 checkpoint ref 함수를 지웠습니다. 같은 일을 하는 공통 코드도 하나로 모았습니다. 저장소 식별자 계산 3벌, 원자적 기록 쓰기 5벌, 요청 키 검증 5벌, 민감값 가림 2벌입니다. ADR 을 구현과 대조해 고치고, T01~T70 상태 보고서를 실제 실행 결과로 완성했습니다.

## 변경 전후

화면 변경이 없어 캡처는 생략했습니다. 근거는 회귀 실행 결과와 지표입니다.

| 항목 | 전 `888cb27` | 후 `87b7e45` |
| --- | ---: | ---: |
| 전체 테스트 (파일 수) | 873 (53) | 876 (54) |
| 통과 | 872 | 875 |
| 실패 | 0 | 0 |
| skip (`pwsh` 없음) | 1 | 1 |
| `check-shared` / capability bundle `--check` / `verify-distribution` | exit 0 / 0 / 0 | exit 0 / 0 / 0 |
| 손으로 쓴 제품 코드 줄 | 22,197 | 22,131 |

건수 차이는 지운 checkpoint ref 테스트 1건과 새 가림 테스트 4건입니다. T 번호별 실행 결과는 전후가 같습니다. 실제 `wt` v0.83.0 을 `SAMSARA_TEST_WT` 로 지정해 Worktrunk 테스트도 모두 실행했습니다.

T01~T70 집계는 passed 66, not-run 3(T32, T40, T56), not-applicable 1(T30), failed 0 입니다. 실행하지 않은 것은 통과로 적지 않았습니다.

원본은 `.issue/219/evidence/` 에 있습니다. `before/regression.txt`·`after/regression.txt` 는 러너 출력, `after/tap/` 는 파일별 TAP, `after/t-report.md` 는 T 번호 집계, `before/metrics.txt`·`after/metrics.txt` 는 29.4 지표입니다. 러너와 집계 스크립트(`regression.sh`, `t-report.mjs`, `t-status.mjs`, `metrics.mjs`)도 같은 폴더에 있어 다시 돌릴 수 있습니다.

## 변경 파일

- `tools/shared/issue-lock.mjs` 에서 `LOCK_SCOPES` 를 지우고 `repositoryId` 를 더했습니다.
- `tools/shared/issue-phase-contract.mjs` 에서 `parsePhaseEnvelope` 를 지웠습니다.
- `tools/shared/issue-recovery.mjs`, `issue-recovery.test.mjs` 에서 checkpoint ref 함수와 그 테스트를 지웠습니다.
- `tools/shared/issue-journal.mjs`, `skills/issue-merge/scripts/issue-merge-guard.mjs`, `issue-merge-scheduler.mjs` 가 `repositoryId` 를 씁니다.
- `tools/shared/issue-lock.mjs` 에 `writeFileAtomic` 을 두었습니다. 임시 파일 0600·O_EXCL, fsync, rename, 디렉터리 fsync, 실패 시 임시 파일 정리를 합니다. 설정·Journal·환경 준비 기록·scheduler·승인 레코드가 이 함수로 씁니다. 전에는 환경 준비 기록에 fsync 와 실패 정리가 없었고, 디렉터리 fsync 는 Journal 만 했습니다. 최종 권한은 0600 이고, 설정 파일만 기존 권한을 이어받습니다(새 설정 파일은 0600).
- `tools/shared/issue-phase-contract.mjs` 가 `isRecord`·`hasExactKeys`·`exactKeys` 를 export 합니다. `issue-start-phase.mjs`, `issue-merge-phase.mjs`, `issue-end.mjs`, `issue-merge-guard.mjs` 는 자기 오류 종류만 넘깁니다. 메시지와 오류 종류는 그대로입니다.
- `worktree-environment.mjs` 의 `redactSecrets` 를 지우고 `issue-redact.mjs` `redact(value, env)` 하나로 합쳤습니다. 토큰 패턴과 이름 규칙은 두 벌의 합집합입니다. 단 `AUTHOR` 로 끝나는 이름은 뺐습니다. 그대로 합치면 Journal·실패 출력이 작성자 이름·메일까지 가리게 되기 때문입니다(2차 리뷰가 찾음). 그래서 hook 로그는 작성자 정보를 더 이상 가리지 않고, Journal·실패 출력은 `AUTHORIZATION` 값을 새로 가립니다. 새 `tools/shared/issue-redact.test.mjs` 가 이 규칙을 고정합니다. 이 테스트는 수정 전 코드에서 실패하는 것을 확인했습니다.
- 생성 사본과 capability bundle 은 빌드 스크립트로 다시 만들었습니다.
- `docs/architecture/0.4.0/22-complexity-review.md` 를 새로 썼습니다. 5.6 항목별 결과와 조치, 공통 코드 중복 조치, 22.3 설정 대조, 29.4 지표가 있습니다.
- `11-adr.md` 의 ADR-002·004·006·007·010·012·013·014·016·017 과 서두를 구현에 맞게 고쳤습니다.
- `16-test-status-report.md` 에 T01~T70 전체 표와 전체 회귀(T39), #264 결과 반영을 더했습니다.
- `09-risk-register.md` R-17 에 CI 결정을 적고, `14`·`README.md` 를 고쳤습니다.

## 검증

- `SAMSARA_TEST_WT=<wt> sh .issue/219/evidence/regression.sh <tap-dir>` 를 변경 전(`888cb27`)과 최종 코드(`87b7e45`)에서 돌렸습니다. 둘 다 실패 0 입니다. 이 러너는 저장소의 모든 `*.test.mjs` 와 `check-shared`, capability bundle `--check`, `verify-distribution` 을 돌립니다.
- 22.3 의 세 예시는 모두 없습니다. 나머지 설정 키에도 같은 동작을 두 키가 정하는 곳은 없습니다.
- 코드 리뷰(`issue-review`, 매번 새 서브에이전트)를 네 번 받았습니다. 1차(첫 정리, 24개 파일)는 지적 0건입니다. 2차(공통 코드 통합, 44개 파일)는 medium 1·low 1 이었습니다. 가림 통합이 작성자 정보까지 가리던 문제와 값 목록을 문자열마다 다시 만들던 비용입니다. 둘 다 고쳤습니다. 3차(`4c67a96`, 45개 파일)는 지적 0건입니다. 4차(최종 `09ff8b2`, 테스트의 가짜 키 값 조립만 바뀜)도 지적 0건입니다(critical 0 · high 0 · medium 0 · low 0). 최종 결과는 `evidence/review.json` 입니다.

## 남은 이슈

- [#339](https://github.com/Mineru98/samsara/issues/339) (`version:0.4.0`, bug). T32·T56 은 처리 코드는 있지만 실행하는 자동 테스트가 없습니다.
- [#340](https://github.com/Mineru98/samsara/issues/340) 의 세 묶음은 동작을 바꾸지 않는 정리라 이 이슈에서 반영했습니다. #340 은 이 이슈 PR 이 merge 된 뒤 닫습니다.
- [#341](https://github.com/Mineru98/samsara/issues/341) (다음 배치). 전체 회귀와 `verify-distribution` 을 릴리즈 흐름에 묶는 일입니다(R-17). 릴리즈 흐름의 동작을 바꾸므로 별도로 둡니다.
- T40(실제 마켓플레이스 설치, macOS·Windows)은 실행하지 않았습니다. 실제 `wt` 는 aarch64 musl 빌드 하나로만 돌렸습니다.
- #341 은 다음 배치용 `version:` 라벨이 저장소에 없어 버전 라벨 없이 등록했습니다.
