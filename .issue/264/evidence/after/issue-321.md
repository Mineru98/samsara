# #321 완료 기준 대조 (#264 에서 함께 해결)

커밋 `cdf00e9`, `415a3d4`(cleanup 출력은 실패 사유 필드만 가림). 가림 규칙을 `tools/shared/issue-redact.mjs` 하나로 옮기고, Journal·공통 `fail()`·issue-merge 실행 명령(merge 실패, resolve abort·push, cleanup)의 출력이 같은 `redact` 를 쓴다.

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| gh 가 토큰을 섞은 오류를 내도 `merge` 실패 출력에 토큰이 없다 | 충족 | `scripts/security-secrets.test.mjs` 의 가짜 gh 가 `pr merge` 실패에 `GH_TOKEN` 값, URL 자격 증명(`GITHUB_TOKEN`), 환경변수에 없는 `ghp_` 토큰을 섞는다. 출력 `reason` 은 `HTTP 401: Bad credentials ... [REDACTED]` 로 원인은 남고 토큰만 가려진다 |
| `security-secrets.test.mjs` 가 merge 출력도 누출 검사에 넣는다 | 충족 | 이전에 있던 `merge` 출력 제외 필터를 지웠다. 모든 명령 출력이 누출 검사 대상이다. 공통 `fail()` 출력도 따로 확인한다 |
| 가림 규칙은 한 곳(공통 모듈)에 두고 Journal 과 같이 쓴다 | 충족 | `tools/shared/issue-redact.mjs` 를 `issue-journal.mjs`, `issue-common.mjs`(`fail`), `issue-merge.mjs` 가 import 한다. 사본은 `build-shared-modules.mjs` 가 4개 스킬에 만든다(16 sources, 60 copies) |

## 검증

- 수정 전 코드(`98cdde4`)에 새 테스트를 대면 `gh 오류는 원인을 남기고 토큰만 가린다 (#321)` 에서 실패한다. 원본: `before/issue-321-secrets-test-on-98cdde4.txt`
- 변이 확인: merge 출력의 `redact` 를 지우면 같은 단언에서, `fail()` 의 `redact` 를 지우면 `공통 fail() 도 같은 규칙으로 가린다` 에서 실패한다
- 전체 테스트 674건 중 667 통과, 0 실패, 7 skip. `check-shared.sh` 60개 사본 일치, 번들 `--check` 일치, `verify-distribution.mjs` 10 pass / 0 fail / 3 not-run (`after/checks.txt`)
