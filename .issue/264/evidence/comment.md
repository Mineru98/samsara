## 작업 요약

설치본(플러그인 캐시·스킬 단독) 형태와 보안 항목을 한 번에 검사하는 `scripts/verify-distribution.mjs` 를 추가했습니다. 릴리즈 전에 저장소에서 `node scripts/verify-distribution.mjs` 한 줄로 돌리고, fail 이 있으면 exit 1 입니다. 이 검사를 만들며 드러난 결함 세 가지(lock 경로 symlink, secret 검사 우회, 승인 레코드 재사용)를 이 이슈에서 고쳤습니다. 완료 기준 2 의 공백이던 실행 명령 실패 출력의 토큰 누출도 [#321](https://github.com/Mineru98/samsara/issues/321) 과 함께 이 이슈에서 해결했습니다. PR 본문에 #321 을 함께 해결한다고 적습니다. 결과와 T 번호, 강제 범위, 신뢰 경계는 [14-security-packaging-validation.md](https://github.com/Mineru98/samsara/blob/415a3d421483f8181346d4642f2630d006741115/docs/architecture/0.4.0/14-security-packaging-validation.md) 에 정리했습니다.

## 변경 전후

화면이 없는 변경이라 텍스트 증거를 남겼습니다. 같은 probe([security-probe.mjs](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/security-probe.mjs))를 수정 전후에 돌렸습니다.

| 경우 | 전 | 후 |
| --- | --- | --- |
| `.gitattributes` 의 `-diff` 로 숨긴 토큰 | `clean-within-scanner-scope` | `suspected-secret` |
| symlink 로 바꾼 `samsara/locks` 디렉터리 | 링크 대상에 lock 생성 | `LOCK_UNSAFE_PATH` |
| symlink 로 바꾼 lock 파일 | 대상 파일 기록으로 소유자 판정 | `LOCK_UNSAFE_PATH` |
| symlink 로 바꾼 journal 디렉터리 | `JOURNAL_UNSAFE_PATH` | `JOURNAL_UNSAFE_PATH` |
| merge 된 PR 에 같은 승인 레코드로 다시 merge | `gh pr merge` 다시 호출 | `PR_NOT_OPEN` hold, gh 호출 0 |
| 닫힌 이슈에 같은 레코드로 다시 close | 라벨·코멘트·close 반복 | 쓰기 0, `alreadyClosed` |
| 남이 먼저 닫은 이슈에 close | 라벨·코멘트 남김 | 라벨·코멘트 남김(유지) |
| 다른 clone 으로 복사한 레코드 | `signature-invalid` | `signature-invalid` |
| gh 가 토큰을 섞은 `merge` 실패 출력 (#321) | `reason` 에 토큰 원문 | `HTTP 401: Bad credentials ... [REDACTED]` |

통합 검사 결과입니다.

| 대상 | pass | fail | not-run |
| ---: | ---: | ---: | ---: |
| 이 브랜치 HEAD 사본 | 10 | 0 | 3 |
| 설치된 v0.3.15 캐시 | 3 | **7** | 3 |

설치된 v0.3.15 는 guard 가 닫힌 이슈 착수에 `ok:true, skipped:true` 를 돌려줘 guard-plugin 이 fail 입니다(R-01). 이 검사가 그런 배포 결함을 릴리즈 전에 드러낸다는 확인입니다. not-run 3개는 실제 마켓플레이스 설치(T40), macOS·Windows(T40), cache 복사 정책(T49, #211 미구현)입니다.

원본: [before/security-probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/before/security-probe.txt), [after/security-probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/security-probe.txt), [before/installed-cache-probe.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/before/installed-cache-probe.txt), [after/verify-distribution.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/verify-distribution.txt), [after/verify-installed-0.3.15.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/verify-installed-0.3.15.txt), [after/new-tests-on-base.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/new-tests-on-base.txt), [before/baseline-tests.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/before/baseline-tests.tap), [after/full-tests.tap](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/full-tests.tap).

## 변경 파일

- `scripts/verify-distribution.mjs`. `git archive HEAD` 로 만든 플러그인 캐시 사본과 스킬 단독 사본에서 매니페스트 버전·경로, 공통 모듈 drift, 번들, import 폐쇄·실제 로드, ontology guard(캐시·단독), SessionStart hook, 보안 테스트 9개 파일을 검사하고 항목마다 pass·fail·not-run 과 T 번호를 냅니다. `--plugin <dir>` 은 설치된 폴더를 바꾸지 않고 검사합니다.
- `scripts/verify-distribution.test.mjs`. 정상 사본은 통과하고, 버전 불일치·스킬 밖 import·로드 중 예외·빠진 검증기·깨진 hook 경로는 각자의 항목에서 실패합니다.
- `scripts/security-secrets.test.mjs`. 실제 CLI(hook, approve, merge, inventory, base, worktree dry-run)를 토큰 환경변수와 토큰이 든 push URL 로 돌리고, `HOME`·`<git-common-dir>/samsara` 의 모든 파일과 조회 출력에 토큰이 없는지, 기록 파일이 소유자 전용 권한인지 봅니다.
- `tools/shared/issue-lock.mjs`(사본 7개). lock 디렉터리·파일이 symlink 거나 다른 사용자 소유면 `LOCK_UNSAFE_PATH`. `~/.issue` 자체 링크는 그대로 따릅니다.
- `tools/shared/commit-check.mjs`(사본 2개). binary 로 보고된 파일을 `--text` 로 다시 읽어 검사하고, NUL 이 있는 실제 binary 만 `notScanned` 로 남깁니다.
- `skills/issue-merge/scripts/issue-merge.mjs`, `issue-merge-guard.mjs`. merge 재검증에서 열려 있지 않은 PR 은 `PR_NOT_OPEN`, close 는 이 저장소의 close 가 끝낸 Journal 기록이 있고 이슈가 닫혀 있으면 쓰기 없이 `alreadyClosed`. 남이 먼저 닫은 이슈에는 라벨·코멘트를 그대로 남깁니다. `references/verify-and-close.md` 에 설명을 넣었습니다.
- 테스트. lock(4건), commit-check(2건), merge guard(5건) 추가. 가짜 gh 의 `pr view` 가 실제 gh 와 달리 `state` 를 빼던 테스트 3개(`ontology`, `issue-merge-args`, `issue-merge-head`)에 `state: OPEN` 을 넣었습니다. 상태를 모르면 merge 하지 않는 쪽(T59)을 코드가 지키기 때문입니다.
- 문서. `docs/architecture/0.4.0/14-security-packaging-validation.md` 신규, `11-adr.md` lock 계약에 `LOCK_UNSAFE_PATH`, `13` Phase 4 확인 방법, `README.md` 색인.
- `skills/*/contracts/issue-phase-capability-bundle-v1.json`. 바뀐 스크립트에 맞춰 다시 만들었습니다.

## 완료 기준 대조

| 완료 기준 | 결과 | 근거 |
| --- | --- | --- |
| 플러그인 캐시 형태 설치본에서 스킬 스크립트·ontology guard·hook 이 동작하는 검사가 통과 | 충족 | `verify-distribution.mjs` 10 pass / 0 fail. standalone-load 79개, guard-plugin 5사례, hook 격리 실행 |
| Journal·조회 출력·설정·로그에 비밀값이 없음을 확인하는 테스트 | 충족 | `security-secrets.test.mjs`. redaction 을 끄면 실패하는 것을 변이로 확인 |
| 위조·재사용 승인 레코드, symlink 로 바꾼 journal·lock 경로가 거부되는 테스트 | 충족 | `issue-merge-guard.test.mjs` T43 4건 추가(기존 위조·만료 포함), `issue-lock.test.mjs` `unsafe lock paths`, `issue-journal.test.mjs` 기존 symlink 거부 |
| 결과가 #219 T01~T70 보고서와 #220 문서(강제 범위·신뢰 경계)에 반영 | 충족 | 문서 14 의 T 번호 결과표와 `강제 범위`·`신뢰 경계` 절. #219·#220 에 이 문서를 옮겨 쓰도록 링크 코멘트를 남깁니다 |

## 검증

- 전체 `*.test.mjs`: 674건 중 667 통과, 0 실패, 7 skip. skip 7건은 기존 1건과 실제 `wt` 가 있어야 도는 #210 Worktrunk 테스트 6건이며, 이 기계에는 `wt` 가 없습니다. 기준선은 616건 중 615 통과, 1 skip 이었습니다.
- `sh scripts/check-shared.sh` 56개 사본 일치, `build-phase-capability-bundle.mjs --check` 80/80 일치.
- 새 테스트를 수정 전 코드(origin/main)에 대어 돌리면 결함을 겨냥한 6건이 실패합니다(new-tests-on-base.txt). 이미 지켜지던 동작(다른 clone 복사 거부, 권한, textconv 미실행, 비밀값 부재)을 고정하는 테스트는 수정 전에도 통과합니다.
- 작업 중 origin/main 에 #208·#210 이 들어와 rebase 했습니다. 충돌은 생성 번들뿐이라 원본에서 다시 만들었습니다. #210 의 Worktrunk 테스트로 T15·T62 를 보안 묶음에 넣고 not-run 을 T49 로 좁혔습니다.
- #321 완료 기준 대조와 수정 전 실패 원본: [after/issue-321.md](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/after/issue-321.md), [before/issue-321-secrets-test-on-98cdde4.txt](https://raw.githubusercontent.com/Mineru98/samsara/main/.issue/264/evidence/before/issue-321-secrets-test-on-98cdde4.txt).
- 코드 리뷰(`issue-review`, 구현과 분리된 에이전트) 6회. 1차의 medium 2건(검사가 작업 트리를 써서 커밋 안 된 파일로 통과할 수 있음, 로드 중 예외를 통과로 셈)과 low 2건을 `d805e0d` 에서 고쳤습니다. 2·3차가 남긴 medium 1건(남이 먼저 닫은 이슈에도 close 가 라벨·코멘트를 건너뜀)은 이 변경이 만든 회귀라 `c3743e8` 에서 고치고 테스트를 더했습니다. #321 커밋(`cdf00e9`) 리뷰가 cleanup 출력 전체를 가리면 경로·브랜치 필드가 망가질 수 있다고 짚어, `415a3d4` 에서 실패 사유 필드만 가리게 좁혔습니다. 최종(`415a3d4`) 결과는 critical 0 / high 0 / medium 0 / low 3 입니다. 2차 리뷰 중 opus 사용량 한도에 걸려 2차부터는 sonnet 으로 돌렸습니다.

## 남은 이슈

이 이슈의 완료 기준과는 무관합니다.

- 가림은 알려진 토큰 형식과 이름이 민감한 환경변수의 값에만 적용됩니다. 형식을 모르는 비밀값이 다른 이름의 환경변수에 있으면 가리지 못합니다.
- `security-secrets.test` 는 `resolve --abort`·해소 push·`cleanup` 의 실패 출력을 직접 실행하지 않습니다. 같은 `redact` 를 쓰고 merge·`fail()` 경로는 변이로 확인했습니다.
- lock 디렉터리의 소유자 검사는 Journal 과 같은 규칙이라, `core.sharedRepository` 로 여러 사용자가 쓰는 저장소나 sudo 실행에서는 lock 을 잡지 못합니다.
- 검사 스크립트는 사본을 풀 때 `tar` 를 씁니다. macOS·Windows 기본 tar 로 동작할 것으로 보지만 그 플랫폼에서는 돌려 보지 않았습니다(T40 not-run).
