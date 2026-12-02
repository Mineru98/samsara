## 작업 요약

QA cycle 5 의 Y02·Y03 을 한 브랜치에서 고쳤다. 대상은 J05·J02·J03·J04·J06·J07·J13 이다. 오케스트레이터와 사용자가 CLI 를 잘못 부르거나 gh 인증이 깨졌을 때 두 가지가 달라진다. 토큰이 섞인 gh·git 오류 문장이 그대로 나가지 않는다. 빈 값이나 잘못된 인자로는 기본값 진행이나 거짓 성공이 생기지 않고 원인과 받은 값이 보인다.

- **J05.** gh·git·curl 의 stderr 를 실행기(`tools/shared/issue-exec.mjs` 의 `run()`, 그리고 스킬별 실행 함수)에서 가린 뒤 돌려준다. 그래서 `auth().detail`·`issueLookup().detail`·실행 결과 `err` 가 stdout·stderr·JSON·Journal 어디로 옮겨져도 가린 값이다. 호출부마다 `redact` 를 붙이는 대신 출처 한 곳을 막았다. `issue-redact.mjs` 는 이름이 민감한 `NAME=값`(예: `GITHUB_TOKEN=…`, `token=…`)도 가린다.
- **J02.** 공용 `parseArgs` 와 CLI 별 값 읽기 함수 9곳이 빈 문자열을 값 누락으로 본다. `issue-start base --set 'a b'`·`'x..y'` 는 받은 값과 함께 exit 2 로 끝난다. `--default`·`--set` 을 둘 다 검사한 뒤에만 설정을 쓴다.
- **J03·J04·J06.** herdr-orch 스크립트 7개의 인자 오류가 이제 `✗ <원인과 받은 값>`, 빈 줄, 사용법 순서로 나오고 exit 2, herdr 호출 0회다. 인자가 없거나 `--help`·`-h` 를 주면 지금처럼 사용법만 낸다. `watch-tab.sh` 는 이슈 목록을 검사한다. 받은 값은 새 공유 모듈 `tools/shared/issue-redact.sh` 의 `shown()` 을 거친다. 가리는 범위는 `issue-redact.mjs` 와 같다.
- **J07·J13.** `watchdog.sh` 의 에이전트 조회 Python 은 예상 밖 JSON 을 받아도 Traceback 을 내지 않는다. 정수 옵션 오류 문구는 실제 하한(1 또는 0)을 말한다. 값 옵션의 빈 값은 값 누락으로 처리한다. 예전에는 `--state-dir ''` 이 무한 루프에 빠졌다.
- **규칙 문서.** `docs/architecture/0.4.0/19-error-code-map.md` CLI 출력 규칙에 두 문장을 더했다. "빈 문자열 값은 값이 빠진 것으로 본다", "외부 CLI 오류 문장은 출력·기록 전에 가린다" 이다. 가림 적용 범위(셸 포함)도 적었다. exit 표의 `start-tab.sh`·`start-finish.sh` 행과 herdr 예외 범위("인자 없음·`--help`")를 새 형식에 맞췄다. 빈 값을 정당하게 받는 옵션은 없었다.

재현 SHA 는 최신 main `31f317f`(before)와 이 브랜치 `5903451`(after, 증거 커밋은 코드가 같은 `f0b3ec7` 위에서 돌렸다)이다. HOME·gh·herdr 는 모두 임시 폴더와 가짜다. 하네스는 실제 herdr 가 PATH 에 잡히면 exit 97 로 멈춘다.

## 변경 전후

하네스는 [`qa7/repro.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa7/repro.sh)(A~E절)이다. 전수 탐침은 [`value-options-probe.mjs`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa7/value-options-probe.mjs)(qa6 탐침에 빈 값 행을 더함)와 [`value-empty-sweep.sh`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa7/value-empty-sweep.sh)(edge s53 의 CLI × 하위 명령 × 값 옵션에 `''` 변형)다. 출력 원문은 `qa7/before/`·`qa7/after/` 에 있다.

| 완료 기준 | 검사 | before (31f317f) | after (5903451) |
| --- | --- | --- | --- |
| Y02① J05 토큰 노출 | `fetch` stderr, `context` stdout `trackerAuthDetail` 등 13경로, Journal·.issue | fetch 노출 1줄, context 노출 1줄 | **노출 0, `[REDACTED]`, 원인 `HTTP 401: Bad credentials` 유지, exit 4·0 그대로** |
| Y02② 호출부 전수 | 완료 기준의 grep 214줄 → 원본 74곳 판정([`redact-callsites.md`](https://github.com/Mineru98/samsara/blob/main/.issue/356/evidence/qa7/after/redact-callsites.md)) | - | **미판정 0** |
| Y02② 단위 테스트 | 가짜 gh 의 `auth status`·`issue view`(missing)·`pr list` 토큰 3경우 + `NAME=값` | 31f317f 에서 4건 실패 | **통과** |
| Y02③ J02 빈 값 6건 | context·commit-check·pure-tree·inventory·worktree --slug·notes --from | exit 0 (pure-tree 는 워크트리 생성) | **exit 2, `✗ …값이 필요하다`, 빈 줄, 사용법, 부작용 0** |
| Y02④ base 잘못된 값 | `--set 'a b'`·`'x..y'`·`''`, `--default ''` | exit 1 | **exit 2, 받은 값과 사용법** |
| Y02⑤ 빈 값 전수 | 탐침 120행 | 32 FAIL | **120 PASS** |
| Y02⑤ 빈 값 전수 | 스윕 3041호출 (6 CLI) | exit 0 51건, 워크트리 1→3 | **exit 0 0건, 위험 신호 0, 부작용 0** |
| Y03① J03 | `watch-tab.sh 0.4.0 orch abc`·`0`·`850,abc`·`-1`·`''` | exit 0, `STARTED`, herdr 4회 | **exit 2, `✗ 이슈 목록은 …: <값>`, herdr 0** |
| Y03② J04 전수 | merge-launch 3·start-tab 2·start-finish 2·watch 2·end-tab 2·handle 1·watch-tab 1 | ✗ 줄 0 | **13행 모두 ✗·빈 줄·`사용법:`·exit 2·herdr 0** |
| Y03② 기준 3 유지 | 7개 스크립트 × 인자 없음·`--help`·`-h` | 사용법만 | **21행 그대로 사용법만, exit 2, herdr 0** |
| Y03④ J06 가림 | 토큰 모양 9종 × 셸 경로 9개 = 81칸 | watch.sh·watch-tab·end-tab·handle 에서 노출 | **노출 0** |
| Y03⑤ J07 | `herdr agent list` 가 `{}` | Traceback 1, KeyError | **Traceback 0, "조회 오류" 회차 처리 유지** |
| Y03⑤ J13 | `--interval abc`·`-1` | "0 이상의 정수다" | **"1 이상의 정수다"** |
| 계약 유지 | 회귀 QA `30-contract-diff.sh` 명령 60개의 stdout·stderr·exit 181파일 | - | **31f317f 와 181/181 동일** |

대표 사례는 다음과 같다.

```text
# before  issue-start fetch 130 (가짜 gh 가 토큰 실린 401)
✗ github 인증 실패: HTTP 401: Bad credentials (https://api.github.com/graphql) token ghp_QAedgeSECRET… Authorization: token ghp_QAedgeSECRET…
# after
✗ github 인증 실패: HTTP 401: Bad credentials (https://api.github.com/graphql) token [REDACTED] Authorization: token [REDACTED] GITHUB_TOKEN=[REDACTED] [REDACTED]

# before  watch-tab.sh 0.4.0 orch abc → exit 0
STARTED w9:tNEW w9:pNEW
# after → exit 2, herdr 0회
✗ 이슈 목록은 쉼표로 나눈 1 이상의 이슈 번호다(예: 850,852): abc

사용법: watch-tab.sh <version X.Y.Z> <orch agent name> [issues 850,852]
```

## 변경 파일

| 파일 | 내용 |
| --- | --- |
| `tools/shared/issue-exec.mjs`, `issue-tracker.mjs`, `issue-history.mjs`, `issue-lock.mjs`, `worktree-provider.mjs`, `issue-media.mjs`, `issue-docs.mjs` | 외부 명령 stderr 와 `r.err \|\| r.out` 메시지를 출처에서 가린다 |
| `tools/shared/issue-redact.mjs` | 이름이 민감한 `NAME=값` 가림 |
| `tools/shared/issue-redact.sh` (새) | 셸용 `shown()`. herdr-orch·issue-watch 에 빌드 사본 |
| `tools/shared/issue-common.mjs`, `capture.mjs` | `parseArgs`·값 읽기가 `''` 를 값 누락으로 본다 |
| `skills/issue-{start,create,version,review}`, `gh-setup/gh-env.mjs`, `github-issue-pr-convention`, `issue-merge-candidates·resolver`, `issue-agent-launch` | CLI 별 값 읽기의 빈 값 처리, 스킬 실행 함수의 stderr 가림, `base` 검증 순서 |
| `skills/herdr-orch/scripts/*.sh` 7개, `skills/issue-watch/scripts/watchdog.sh` | J03·J04·J06·J07·J13 |
| `docs/architecture/0.4.0/19-error-code-map.md` | 두 문장, 가림 적용 범위, exit 표 두 행, 예외 범위 |
| 테스트 | `tools/shared/issue-tracker-redact.test.mjs`(새), `skills/herdr-orch/scripts/args.test.mjs`(새), `issue-redact.test.mjs`, `cli-usage.test.mjs`, `watchdog.test.mjs`, `issue-start-base.test.mjs` 등 |
| `README.md` | `node scripts/platform-table.mjs` 재생성 |

공유 사본과 capability bundle 은 `node scripts/build-shared-modules.mjs`·`build-phase-capability-bundle.mjs` 로 다시 만들었다.

## 검증

- `node --test $(git ls-files '*.test.mjs')`(TMPDIR 은 저장소 밖): 1205건 중 통과 1193, 실패 0, skip 12(Worktrunk·pwsh 없음).
- `sh scripts/check-shared.sh` 는 20 sources, 76 copies match 다. `build-phase-capability-bundle.mjs --check` 는 3 copies match, `platform-table.mjs --check` 는 ✓ 다(`verify-distribution` pass 11, fail 0).
- 새 단위 테스트는 수정 전 코드에서 실패한다. J05 4건은 31f317f 의 `tools/shared` 에서 4건 모두 실패했다. herdr-orch args 는 옛 스크립트에서 83건 중 50건이 실패했다.
- 코드 리뷰(issue-review, 별도 서브에이전트, 2회)
  - 1회차는 medium 1건, low 5건이었다. medium 은 여러 줄 PEM 키를 첫 줄만 가리는 문제였다. 이것과 low 3건(end-tab 의 herdr stderr, base 쓰기 전 검증, watch-tab 주석)을 고쳤다.
  - 2회차(`5903451`)는 critical·high·medium 0건, low 4건이다.

## 남은 이슈

리뷰 low 4건이다. 모두 완료 기준 밖이거나 더 많이 가리는 쪽이라 이번에는 고치지 않았다.

- `issue-redact.sh` 의 여러 줄 PEM 가림이 가장 긴 범위를 잡는다. 키 두 개 사이의 문장이나 앞선 인증서 블록까지 가릴 수 있다. 비밀이 새지는 않는다.
- `NAME=값` 가림은 두 모양을 놓친다. 하나는 `--build-arg=NPM_TOKEN=…` 처럼 이어 붙은 할당이고, 다른 하나는 `API_KEY="…"` 처럼 따옴표로 감싼 값이다. 둘 다 Node 와 셸에서 같다. 이번 cycle 의 J14 개선 제안과 같은 계열이다.
- `watchdog.sh` 에는 `check_agents` 밖에도 인라인 Python 이 세 곳 있다(deps·queue 읽기). 이 세 곳은 예상 밖 JSON 에서 Traceback 을 낼 수 있다. J07 범위는 에이전트 조회였다.
- `start-finish.sh`·`watch-tab.sh` 의 빈 agent 이름은 원인 줄 콜론 뒤가 비어 보인다. 빈 이슈 목록은 `''` 로 보인다.
- 완료 기준 "수정 뒤 독립 QA(fe-qa) cycle 6 재검증" 은 오케스트레이터 몫이라 체크하지 않았다.
