관련 이슈: [#219 0.4.0 복잡도 점검과 아키텍처 리뷰](https://github.com/Mineru98/samsara/issues/219) (통합 테스트 뒤 close). [#340](https://github.com/Mineru98/samsara/issues/340) 도 이 PR 에서 해결합니다(merge 뒤 close).

## Why

0.4.0 구현이 모두 들어왔습니다. 그래서 쓰이지 않는 구조와 같은 일을 하는 중복 코드를 걷어내고, ADR 을 실제 구현에 맞추고, T01~T70 상태를 실제 실행 결과로 남기는 작업입니다. 기준은 설계 5.6·22.3·29.4·26.4 입니다. 코드는 동작을 바꾸지 않는 정리만 담았습니다. 동작을 바꾸는 항목은 별도 이슈로 넘겼습니다.

## 변경 내용

- 호출하는 곳이 없는 `LOCK_SCOPES`·`parsePhaseEnvelope` 를 지웠습니다.
- 운영 코드가 부르지 않는 checkpoint ref 함수와 그 테스트를 지웠습니다. ADR-017 을 함께 고쳤습니다.
- 같은 식으로 저장소 식별자를 계산하던 3곳을 `issue-lock.mjs` `repositoryId` 하나로 모았습니다.
- 원자적 기록 쓰기 5벌을 `issue-lock.mjs` `writeFileAtomic` 하나로 모았습니다. 임시 파일 0600·O_EXCL, fsync, rename, 디렉터리 fsync, 실패 시 임시 파일 정리를 합니다. 새로 만드는 설정 파일과 환경 승인 목록은 0600 입니다. 기존 설정 파일은 원래 권한을 그대로 씁니다.
- 요청 키 검증 5벌을 `issue-phase-contract.mjs` 의 `isRecord`·`hasExactKeys`·`exactKeys` 로 모았습니다. 호출자마다 오류 종류와 메시지는 그대로입니다.
- 민감값 가림 2벌을 `issue-redact.mjs` `redact(value, env)` 하나로 합쳤습니다. hook 로그는 작성자 정보를 더 이상 가리지 않습니다. Journal·실패 출력은 `AUTHORIZATION` 값과 AWS·JWT·PEM 형식을 새로 가립니다. 이 규칙은 새 `tools/shared/issue-redact.test.mjs` 가 고정합니다.
- 생성 사본과 capability bundle 은 빌드 스크립트로만 다시 만들었습니다.
- 문서는 다섯 곳을 고쳤습니다.
  - `docs/architecture/0.4.0/22-complexity-review.md` 를 새로 썼습니다. 5.6 항목별 결과, 공통 코드 중복, 22.3 설정 대조, 29.4 지표가 있습니다.
  - `11-adr.md` 의 ADR-002·004·006·007·010·012·013·014·016·017 을 구현에 맞게 고쳤습니다.
  - `16-test-status-report.md` 에 T01~T70 표와 전체 회귀를 더했습니다.
  - `09` R-17 에 CI 결정을 적었습니다.
  - `14`·`README` 를 고쳤습니다.

## 검증

- 저장소의 `*.test.mjs` 를 모두 돌렸습니다. 실제 `wt` v0.83.0 을 `SAMSARA_TEST_WT` 로 지정했고, 이어서 `check-shared`·capability bundle `--check`·`verify-distribution` 을 돌렸습니다.
  - 변경 전 `888cb27`: 873건 중 872 통과, 실패 0, skip 1.
  - 최종 코드 `87b7e45`: 876건 중 875 통과, 실패 0, skip 1. skip 은 `pwsh` 가 없는 테스트입니다. 세 검사는 모두 exit 0 입니다.
  - 이후 `09ff8b2` 는 가림 테스트의 가짜 키 값을 실행 중에 조립하도록만 바꿨습니다. 그 파일 테스트(4/4)와 두 검사를 다시 돌려 통과했습니다.
- T01~T70: passed 66 · not-run 3(T32, T40, T56) · not-applicable 1(T30) · failed 0. 실행하지 않은 것은 통과로 적지 않았습니다.
- 코드 리뷰: `issue-review` 를 매번 새 서브에이전트로 네 번 받았습니다. 2차의 지적 2건은 고쳤고, 최종 리뷰는 지적 0건입니다. 지적 2건은 가림 통합이 작성자 정보를 가리던 문제와 값 목록을 반복해서 만들던 비용입니다.
- commit-check: secret 검사는 `clean-within-scanner-scope` 입니다. 이슈 영향 범위가 경로가 아니라 "공통 모듈 전반"이라 사본·bundle·호출자 40개가 범위 밖으로 분류됐습니다. 사용자 승인으로 `approved-scope.json` 에 넣었습니다.
- 증거와 리포트: [이슈 리포트](https://github.com/Mineru98/samsara/issues/219#issuecomment-7300946114).

## 남은 이슈

- [#339](https://github.com/Mineru98/samsara/issues/339) (`version:0.4.0`). T32·T56 의 자동 테스트가 없습니다.
- [#341](https://github.com/Mineru98/samsara/issues/341) (다음 배치). 릴리즈 전 검사를 릴리즈 흐름에 묶는 일로, 동작이 바뀝니다.
- T40(실제 마켓플레이스 설치, macOS·Windows)은 실행하지 않았습니다.
