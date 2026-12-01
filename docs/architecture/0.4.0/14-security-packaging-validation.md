# 14. Security and Packaging Validation

설계 32.1 Foundation DoD 의 "지원되는 독립 Skill 배포 검증" 과 "Security Test 통과" 를 한 번에 확인하는 검사다(이슈 #264, 백로그 GIT-34, [13](13-phase-acceptance-criteria.md) Phase 4). 결과는 설계 26.2 의 T 번호로 적는다. #219 의 T01~T70 보고서와 #220 의 강제 범위·신뢰 경계 문서는 이 문서의 표를 그대로 옮겨 쓴다.

## 실행

```bash
node scripts/verify-distribution.mjs                    # 커밋된 HEAD 로 만든 플러그인 캐시 사본을 검사
node scripts/verify-distribution.mjs --plugin <dir>     # 설치된 플러그인 폴더를 그대로 검사
node scripts/verify-distribution.mjs --skip-tests       # 보안 테스트 묶음은 not-run 으로 남긴다
node scripts/verify-distribution.mjs --json
```

fail 이 하나라도 있으면 exit 1 이다. 릴리즈 전(`issue-version` 2단계 태그 직전)에 저장소에서 한 번 돌린다. CI 도입 여부는 #219(R-17)가 정한다. 검사는 임시 폴더와 격리한 `HOME` 에서만 쓰고, `--plugin` 으로 준 폴더는 바꾸지 않는다. 보안 테스트는 대상을 임시 폴더로 복사해 git 저장소로 만든 뒤 그 안에서 돌린다. 설치본에는 `.git` 이 없고 테스트 일부가 git 으로 자기 파일을 고르기 때문이다.

플러그인 캐시 사본은 `git archive HEAD` 로 커밋된 트리를 그대로 푼다. 마켓플레이스가 받는 구성과 같고 `node_modules` 는 들어가지 않는다. 커밋하지 않은 수정과 새 파일은 보지 않으므로 커밋한 뒤 돌린다. 스킬 단독 설치는 `skills/<skill>` 폴더만 `~/.claude/skills/<skill>` 자리에 복사한 형태다. 플러그인 루트의 `tools/`, `scripts/`, `hooks/` 가 없다.

## 결과 (2026-12-01, linux · node v24.22.1)

| 항목 | T | 결과 | 확인 내용 |
| --- | --- | --- | --- |
| manifest-version | - | pass | `VERSION`, 세 플러그인 매니페스트, marketplace, `tools/issue-ontology` package 7개 버전 소스가 같다. 소스 목록은 `issue-version` 의 `VERSION_SOURCES` 를 그대로 쓴다 |
| manifest-paths | - | pass | 매니페스트의 `skills`·`agents`, `hooks.json` 명령이 가리키는 파일, 스킬마다 `SKILL.md` 가 설치본에 있다(매니페스트 4개, 스킬 10개, hook 명령 1개) |
| shared-drift | T34 | pass | 사본 64개가 `tools/shared` 와 바이트 단위로 같다 |
| capability-bundle | T35 | pass | 설치본에서 `build-phase-capability-bundle.mjs --check` |
| standalone-imports | T36 | pass | 스킬 단독 설치에서 상대 import 가 스킬 폴더 안에서 끝나고 정적 npm 의존이 없다(모듈 77개). 선택 의존성은 `issue-start`·`issue-end` 의 `capture.mjs` 가 동적 import 하는 `sharp` 하나 |
| standalone-load | T36 | pass | 스킬 단독 설치에서 `.mjs` 를 모두 실제로 불러오고 셸 스크립트는 shebang 의 셸로 `-n` 검사(스크립트 90개) |
| guard-plugin | T36 | pass | 플러그인 캐시에서 무관한 cwd 로 start·merge guard 를 부르면 위반 사실은 막고 정상 사실은 통과한다(사례 5개 중 위반 3개 차단, R-01 해소 확인) |
| guard-standalone | T36 | pass | 스킬 단독 설치는 island 가 없어 정상 사실도 막는다(fail-closed). `ISSUE_ONTOLOGY_ROOT` 로 `tools/issue-ontology` 를 주면 사례대로 판정한다(ADR-018) |
| hook | T63 | pass | `hooks.json` 의 SessionStart 명령을 `CLAUDE_PLUGIN_ROOT` 와 격리 `HOME` 으로 실행한다. 점검 대상 CLI 를 호출 기록용 가짜로 바꿔, 외부 실행이 `--version` 과 `git rev-parse` 조회뿐인지 본다(격리 `HOME` 에 cli 7종 기록, 점검 대상 CLI 6종 호출 6회) |
| security-tests | T15 T16 T17 T19 T20 T21 T27 T28 T31 T36 T37 T42 T43 T50 T51 T52 T53 T54 T58 T62 T63 T69 T70 | pass | 아래 9개 파일을 설치본 사본에서 돌린다. 233 통과, 0 실패, 7 skip. skip 7건은 실제 `wt` 가 있어야 도는 Worktrunk 테스트이고 이 기계에는 `wt` 가 없다(`SAMSARA_TEST_WT=<wt 경로>` 로 실행) |
| marketplace-install | T40 | not-run | 실제 `plugin install` 은 사용자의 설치 상태를 바꾸므로 돌리지 않는다. 같은 파일 구성의 사본으로 대신했다 |
| other-platforms | T40 | not-run | linux 에서만 돌았다. macOS·Windows CI 가 없다(R-17) |
| cache-copy-policy | T49 | pass | 격리 `HOME` 의 임시 사용자 저장소에서 설치본의 `issue-start.mjs environment` 로 `node_modules` 를 승인하고 이슈 워크트리에 실제로 복사한다(#211, 문서 [15](15-environment-trust-boundary.md) 5절). 승인한 cache 안 여러 깊이에 문서 15 5절의 금지 이름·패턴마다 대표 파일을 심고(29종, 32개) 워크트리에 하나도 없는지, `.issue`·`.env`·`id_rsa` 같은 금지 경로 승인 6건이 금지 사유(`denied`)로 거부되는지 본다. 다른 이유의 실패는 거부로 세지 않는다. 판정은 설치본의 금지 규칙이 아니라 검사 쪽 고정 목록으로 한다. 설치본의 금지 규칙에서 `.issue` 나 `.env.*` 를 뺀 사본에서는 fail 이다(`verify-distribution.test.mjs`) |

합계: pass 11 · fail 0 · not-run 2(T40 두 항목). 원본은 `.issue/330/evidence/after/verify-distribution-merge.txt` 다.

보안 테스트 묶음과 각 파일이 지키는 항목은 다음과 같다.

| 파일 | 지키는 것 |
| --- | --- |
| `tools/shared/issue-lock.test.mjs` | T27·T28·T52·T53·T69. T37: symlink 로 바꾼 `samsara/`·`locks/` 디렉터리와 lock 파일을 거부, `~/.issue` 자체 링크는 허용. lock 파일·디렉터리 권한 0600·0700 |
| `tools/shared/issue-journal.test.mjs` | T54. T37: symlink 로 바꾼 journal 디렉터리·레코드 거부. Journal 의 토큰·민감 환경변수 값 가림 |
| `tools/shared/issue-settings.test.mjs` | T50·T51, credential 키 쓰기 거부, 설정 파일 링크 처리 |
| `tools/shared/issue-history.test.mjs` | T31: 승인 없는 force push·history rewrite 를 held 로 멈춘다(#212) |
| `skills/issue-start/scripts/commit-check.test.mjs` | T16, T17(secret 검사 #209). `.gitattributes` 의 `-diff`·`binary` 로 숨긴 텍스트 파일도 검사. T63: 저장소 설정의 textconv·external diff 를 실행하지 않는다 |
| `skills/issue-start/scripts/worktree-provider.test.mjs` | T15·T62(#210): `wt` 호출이 격리 설정·`--no-hooks`·SAMSARA 경로·브랜치 보존을 강제한다. 실제 `wt` 로 사용자·저장소 설정이 정책을 못 바꾸는지 보는 사례는 `wt` 가 있을 때만 돈다 |
| `skills/issue-merge/scripts/issue-merge-guard.test.mjs` | T19·T20·T21·T42·T58·T70. T43: 손으로 만들거나 고친 레코드, 만료 레코드, 다른 PR·head 레코드, 다른 clone 으로 복사한 레코드를 거부. 같은 레코드를 다시 써도 merge·close 를 되풀이하지 않는다. 서명 키·레코드 권한 |
| `scripts/security-secrets.test.mjs` | 실제 CLI(hook, approve, merge, inventory, base, worktree dry-run)를 토큰 환경변수와 토큰이 든 push URL 로 돌린 뒤 `HOME` 과 `<git-common-dir>/samsara` 의 모든 파일, 조회·실행 명령 출력에 토큰이 없는지 본다. gh 가 토큰(환경변수 값과 환경변수에 없는 토큰 형식)을 섞은 오류를 내도 Journal 과 `merge` 실패 출력, 공통 `fail()` 에는 가린 값만 남는다(#321) |
| `tools/issue-ontology/ontology.test.mjs` | T36: `ajv` 없는 캐시 사본에서 guard 가 실제로 판정하고, 검증기를 못 쓰면 막는다 |

설치된 v0.3.15(`~/.claude/plugins/cache/samsara/samsara/0.3.15`)에 같은 검사를 돌리면 guard-plugin 이 fail 이다. start guard 가 닫힌 이슈 착수에 `ok:true, skipped:true` 를 돌려준다. R-01 이 이 검사로 드러난다는 확인이고, 다음 릴리즈 뒤 같은 명령으로 해소를 확인한다. 원본은 `.issue/264/evidence/after/verify-installed-0.3.15.txt` 다.

## 이 검사가 찾아 고친 결함

| 결함 | 고친 곳 | 테스트 |
| --- | --- | --- |
| `<git-common-dir>/samsara/locks` 나 `samsara/` 가 symlink 면 그 대상에 lock 을 만들었다. lock 파일이 symlink 면 대상 파일의 기록으로 소유자를 판정했다. Journal 은 막고 있었지만 lock 은 막지 않았다 | `issue-lock.mjs` `ensureLockDir`, `readRecord` 의 `O_NOFOLLOW`. 코드 `LOCK_UNSAFE_PATH` | `unsafe lock paths` |
| `.gitattributes` 에 `*.txt -diff` 를 두면 토큰이 든 텍스트 파일이 `notScanned` 로만 남고 결과는 `clean-within-scanner-scope` 였다 | `commit-check.mjs` `scanSecrets`. binary 로 보고된 파일을 하나씩 `--text` 로 다시 읽고, NUL 이 있는 실제 binary 와 출력 한도를 넘는 파일만 `notScanned` 로 남긴다 | `.gitattributes 로 binary 처리한 ...` |
| merge 승인 레코드는 close 를 위해 merge 뒤에도 남는다. 같은 레코드로 merge 를 다시 부르면 이미 merge 된 PR 에 `gh pr merge` 를 다시 실행했다. close 를 다시 부르면 라벨·코멘트·close 를 되풀이해 코멘트가 두 번 달렸다 | `issue-merge.mjs` merge 재검증의 `PR_NOT_OPEN`, close 재검증의 `alreadyClosed`(이 저장소의 close 가 끝낸 Journal 기록이 있을 때만. 남이 먼저 닫은 이슈에는 라벨·코멘트를 남긴다) | `T43 merge 에 쓴 ...`, `T43 같은 승인 레코드로 close ...` |

## 강제 범위

스크립트가 실제로 막는 것과 문서·사람이 지키는 것을 나눈다.

| 대상 | 스크립트가 막는 것 | 막지 못하는 것 |
| --- | --- | --- |
| ontology guard | 검증기·island 를 못 쓰면 막는다. 스킬 단독 설치도 `ISSUE_ONTOLOGY_ROOT` 없이는 막는다 | guard 가 받는 사실(`observed`)은 호출 스크립트가 만든다. 사실 수집이 틀리면 guard 도 틀린다 |
| 실행 경계(merge·close·cleanup·해소 push) | 승인 레코드(HMAC)와 실행 직전 재검증 없이는 실행하지 않는다. 다른 저장소의 레코드, 열려 있지 않은 PR, 이미 닫힌 이슈에는 쓰지 않는다 | 사람이 실제로 승인했는지는 증명하지 못한다(아래 신뢰 경계) |
| history | 승인 없는 force push·rewrite 를 held 로 멈춘다 | 사용자가 터미널에서 직접 하는 `git push --force` |
| secret 검사 | staged·range 의 추가된 줄에서 내장 패턴 8종, 민감 파일 경로. `.gitattributes`·textconv·external diff 로 가리지 못한다. 선언한 scanner 를 못 쓰면, 검사하지 못한 파일(`notScanned`)이 있으면, 검사할 변경이 없으면(`no-changes`) 통과로 보지 않는다. 민감 파일 이름(`.npmrc`·`.git-credentials`·`.aws/`·`kubeconfig`·`*.tfvars`·`id_rsa.bak` 등)은 cache 거부와 같은 원본(`commit-check.mjs` `isSensitiveName`)이다. cache 만 더 막는 것은 세 가지다. `id_rsa*` 앞부분 일치, `.env.*` 전체(템플릿 포함), 경로의 모든 디렉터리 이름에 대한 민감 이름 규칙(`src/credentials/`, `.docker/`)이다. commit-check 는 파일 이름과 인증 디렉터리(`.ssh/`·`.aws/`·`.gnupg/`·`.kube/`)에만 적용한다. 그대로 적용하면 `src/id_rsa_parser.js`·`.env.example`·`.docker/php/Dockerfile` 같은 일반 소스·템플릿이 정책 위반이 되기 때문이다. 출력 경로의 토큰 형태 값은 가린다 | 패턴 밖 형식, 압축·암호화된 binary, 다시 읽을 수 없을 만큼 큰 파일(모두 `notScanned` 로 보고). 결과는 보고 전용이라 커밋을 막지 않는다(`requiresApproval`) |
| 기록 파일 | Journal·lock 은 symlink·다른 사용자 소유 디렉터리를 거부한다. Journal·lock·승인 레코드·서명 키는 소유자 전용 권한이다. Journal, 공통 `fail()`, issue-merge 실행 명령(merge·resolve·cleanup)의 실패 출력은 `tools/shared/issue-redact.mjs` 한 규칙으로 토큰 형식·민감 환경변수 값·URL 자격 증명을 가린다(#321) | 승인 저장소(`samsara/approvals`, `approval.key`)는 symlink 를 따로 검사하지 않는다. 같은 OS 사용자가 쓸 수 있는 자리라 같은 사용자 범위 안의 신뢰로 본다 |
| 설정 | credential 키 쓰기를 거부하고 오류 메시지에 값을 싣지 않는다 | 사용자가 이미 손으로 넣어 둔 값은 다른 키 기록을 막지 않으려고 그대로 둔다 |

## 신뢰 경계

1. **같은 OS 사용자.** 승인 서명 키(`<git-common-dir>/samsara/approval.key`)는 같은 사용자면 읽을 수 있다. MAC 은 레코드가 `approve` 를 거쳐 만들어졌고 이후 바뀌지 않았다는 것만 보장한다. 같은 사용자 권한의 에이전트가 `approve` 를 직접 부르는 것은 막지 못한다. 그 보장은 GitHub 쪽 보호(브랜치 보호, 필수 리뷰)의 몫이다.
2. **환경변수.** `ISSUE_ONTOLOGY_ROOT` 는 검증기 위치를 바꾼다. 이 변수를 정할 수 있는 쪽은 이미 플러그인 코드를 바꿀 수 있는 쪽이라 신뢰 경계 안에 둔다. 토큰은 환경변수에만 두고 설정에는 이름(`tokenEnv`)만 쓴다.
3. **SessionStart hook.** `hooks/check-cli.sh` 는 점검 대상 CLI 의 `--version` 과 저장소 설정 위치를 찾는 `git rev-parse` 만 실행하고, 설치 명령은 출력만 한다. 결과는 `~/.issue/settings.json` 의 `cli` 키에만 쓴다. Codex 는 `/hooks` 로 신뢰한 뒤에, Grok 은 `--trust` 설치에서만 실행한다.
4. **저장소 설정과 Git hook.** 읽기 검사(commit-check)는 `--no-ext-diff --no-textconv` 로 저장소가 지정한 diff 프로그램을 실행하지 않는다. 워크트리 생성·커밋이 부르는 저장소의 Git hook(`post-checkout` 등)은 사용자의 저장소 설정이므로 끄지 않는다(설계 11.4).
5. **Worktrunk.** `wt switch`·`wt remove` 는 매 호출에 `--no-hooks` 와 SAMSARA 경로·브랜치 보존 플래그를 붙여 프로젝트 hook(`.config/wt.toml`)과 사용자 설정이 정책을 바꾸지 못하게 한다(#210). 승인된 setup 과 cache 복사의 경계는 #211 이 정한다.

## 남은 것

- 가림은 알려진 토큰 형식과 이름이 민감한 환경변수의 값에만 적용된다. 형식이 알려지지 않은 비밀값이 다른 이름의 환경변수에 있으면 가리지 못한다.
- lock 디렉터리의 소유자 검사는 Journal 과 같은 규칙이라 `core.sharedRepository` 로 여러 사용자가 쓰는 저장소나 sudo 실행에서는 lock 을 잡지 못한다. 사본을 풀 때 쓰는 `tar` 는 macOS·Windows 에서 돌려 보지 않았다(T40).
- T40(실제 설치·다른 플랫폼), T66(checkpoint ref 외부 전송)은 이 검사에서 확인하지 않았다. T15·T62 의 실제 `wt` 사례는 `wt` 가 있는 환경에서 다시 돌려야 한다. #219 에서 실제 `wt` v0.83.0 으로 T15·T62 를 실행해 통과했고, T66 은 checkpoint ref 를 지워 복구 데이터 부분만 남았다([16](16-test-status-report.md)).
