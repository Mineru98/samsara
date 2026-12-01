# 15. Environment Setup Trust Boundary

워크트리 환경 준비(설계 15장, GIT-18·GIT-19, 이슈 #211)에서 어떤 코드가 누구의 승인으로 실행되는지 정리한다. 근거 표기는 [README](README.md) 와 같다. **확인(실행)** 은 테스트나 명령으로 관측했고, **확인(코드)** 는 코드로 확인했고, **추정** 은 관측하지 않았다.

구현은 `tools/shared/worktree-environment.mjs`, 호출 경계는 `skills/issue-start/scripts/issue-start.mjs` 의 `worktree`·`environment`·`guard` 와 `capture.mjs` 다. 결정은 [ADR-011](11-adr.md#adr-011-hook-and-environment-trust-boundary) 이다.

## 1. 실행 순서

```
Worktree Created            Provider (native | worktrunk --no-hooks)
  -> Issue Metadata Ready   carryIssueDir: .issue/<n>/ (evidence·pure-tree 제외)
  -> Approved Setup         승인된 cache 복사 → 포트 할당 → 승인된 pre-start hook
  -> Setup Verified         hook 프로세스 그룹이 비었는지 확인 (백그라운드 잔류 = 실패)
  -> Integrity Verified     HEAD 와 추적 소스 트리(git status, .issue 제외)가 준비 전과 같고 깨끗하다
  -> Before Evidence        capture.mjs 는 environment.json 이 completed 일 때만 before 를 찍는다
  -> Implementation         guard 는 environmentReady 가 false 면 무확인 커밋을 막는다
```

"before 증거는 pure 상태" 의 pure 는 **추적 소스 트리가 기준 커밋과 같다**는 뜻이다. 무시 대상(cache, 빌드 산출물, `.issue/`)은 pure 판정에 들어가지 않는다. 그래서 setup 은 before 보다 먼저 끝나야 하고, setup 이 추적 파일을 바꾸면 `SOURCE_TREE_CHANGED` 로 멈춘다.

기능은 기본 꺼짐이다. `git.worktrunk.autoSetup`·`git.worktrunk.hooksEnabled` 는 정책 키(`policy.safe: false`)라 사용자·저장소 설정 중 한 곳이라도 false 면 false 이고, 실행 중 override 로 켤 수 없다. 켜는 값(true)은 사용자 설정에서만 받는다. 저장소 `.issue/settings.json` 은 커밋·브랜치로 들어오므로 그 파일만으로는 켜지지 않고, 그 경우 명령마다 한 번 stderr 로 알린다(#351, 확인(실행): `issue-settings.test.mjs` `#351 저장소 설정은 정책 키를 켜지 못한다`). 둘 다 꺼져 있으면 `worktree` 출력, `guard` 의 `checks` 키, before 캡처가 #211 이전과 같다(확인(실행): `issue-start-worktree.test.mjs` `#211 기본값(꺼짐)`).

## 2. 승인 모델

| 항목 | SAMSARA | Worktrunk |
| --- | --- | --- |
| 승인 저장 위치 | `<git-common-dir>/samsara/environment-approvals.json`. 저장소 트리 밖이라 커밋·브랜치·복사로 들어오지 않는다 | `~/.config/worktrunk/approvals.toml` |
| 승인 단위 | hook 종류 + 이름 + 명령 sha256 + timeout. 명령이 바뀌면 무효 | 프로젝트 + 명령 |
| 승인 방법 | `issue-start.mjs environment <n> --approve-hook <종류[:이름]>`. 명령을 출력한다 | 대화형 프롬프트, `--yes`, `wt config approvals add` |
| 승인 철회 | `environment <n> --revoke-hook <종류[:이름]>`·`--revoke-cache <경로>`. 주 체크아웃에서도 된다(#351) | `wt config approvals` |
| 서로의 승인 인정 | Worktrunk 승인은 읽지 않는다(확인(실행): T15 테스트가 같은 명령을 `approvals.toml` 에 넣어도 실행하지 않는다) | SAMSARA 가 부르는 `wt` 는 언제나 `--no-hooks` 라 hook 을 돌리지 않는다(04 `hook-suppressed-yes`) |

SAMSARA 는 `--yes` 를 붙이지 않는다. hook 은 Worktrunk 가 아니라 SAMSARA 가 `sh -c` 로 실행한다. 그래서 Provider 가 native 든 worktrunk 든 같은 승인·timeout·로그 규칙이 적용된다.

## 3. 지원 hook

| Worktrunk hook | 실행 시점 근거 | SAMSARA |
| --- | --- | --- |
| `pre-start` | 확인(실행): 04 매트릭스 `hook-control-yes`. v0.81.0~v0.83.0 에서 생성 중 foreground 로 돌고 끝난 뒤 생성이 완료된다. 승인이 없으면 비대화 실행이 exit 1 로 멈춘다 | 승인된 것만 실행 |
| `post-start` 등 나머지 `pre-*`·`post-*` | 실측 없음. ADR-011 의 "post-start 는 백그라운드" 는 Worktrunk 문서 기준이며 이 기계에서 관측하지 않았다 | 실행하지 않고 `unsupported (hook-type-unverified)` 로 보고한다 |

해석하는 `.config/wt.toml` 형식은 `pre-start = "<명령>"` 과 `[pre-start]` 표의 `<이름> = "<명령>"` 뿐이다. `pre-start` 자리에 배열, 여러 줄 문자열, 인라인 표, `{{ }}`·`{% %}`·`{# #}` 템플릿이 오면 실행하지 않고 `HOOK_CONFIG_UNSUPPORTED` 로 멈춘다. Worktrunk 사용자 설정(`~/.config/worktrunk/config.toml`)의 hook 은 읽지 않는다. Provider 도 빈 임시 설정으로 부른다(#210).

## 4. hook 실행 조건 (설계 15.2)

| 조건 | 구현 |
| --- | --- |
| Approved Command·Configuration | 종류·이름·명령 sha256 이 승인 기록과 모두 같아야 한다. 하나라도 없으면 아무 hook 도 실행하지 않고 `HOOK_NOT_APPROVED` |
| Approved Scope | 실행 위치는 그 이슈 워크트리. 준비 실행과 `--approve-hook` 은 주 체크아웃에서 거부한다(다른 브랜치의 `wt.toml` 을 승인하지 않게). 환경변수에서 `WORKTRUNK_*` 를 빼고 `SAMSARA_ISSUE`, `SAMSARA_ENV_ID=issue-<n>`, `SAMSARA_WORKTREE`, `SAMSARA_ENV_PORT` 를 준다 |
| Timeout | 승인 기록의 `timeoutMs`(기본 600초, 상한 24시간. `setTimeout` 이 2^31-1ms 를 넘으면 1ms 로 줄이므로 승인 단계에서 막는다). 넘기면 프로세스 그룹에 SIGTERM, 0.2초 뒤 SIGKILL, `HOOK_FAILED (timeout)` |
| Idempotency | `environment.json` 이 completed 면 다시 실행하지 않는다. failed·running 기록은 다음 실행이 처음부터 다시 준비한다. hook 자체의 멱등성은 저장소 몫이다 |
| Execution Log | `.issue/<n>/environment/<hook>.log`. stdout·stderr 와 exit·사유·시간 |
| Failure Detection | exit≠0, 시간 초과, 실행 실패, **sh 가 끝난 뒤 그룹에 남은 프로세스**(0.5초 유예). 모두 `HOOK_FAILED` |
| Secret Redaction | 로그에 쓰기 전에 알려진 토큰 형식(GitHub, AWS, Slack, `sk-`, Google, JWT, PEM 개인키)과 이름에 token·secret·password·key·credential·auth 가 든 환경변수 값을 `[REDACTED]` 로 바꾼다 |
| Source Tree Integrity | 1절. `SOURCE_TREE_CHANGED` |
| Environment Ownership | 기록이 소유한 것만 정리한다. 5·6절 |

setup 을 돌리던 SAMSARA 프로세스가 SIGINT·SIGTERM·SIGHUP 으로 끝나면 hook 그룹에 SIGKILL 을 보낸 뒤 같은 신호로 끝난다. 기록은 `running` 으로 남고 그 pid 가 죽었으므로 before 는 `SETUP_INTERRUPTED` 로 막히고, 다음 실행이 처음부터 다시 준비한다(확인(실행): 단위 테스트 `T48 setup 프로세스가 신호로 끝나면`). SIGKILL 로 죽으면 정리할 기회가 없다.

한계는 다음과 같다.

- `setsid` 로 새 세션을 만든 프로세스는 그룹을 벗어나 잔류 감지를 피한다.
- 승인은 명령 문자열의 sha256 이다. 명령이 부르는 저장소 안 스크립트(`./scripts/setup.sh` 등)의 내용이 바뀌어도 승인은 유효하다. 스크립트까지 고정하려면 명령에 내용 검사를 넣어야 한다.
- hook 은 `WORKTRUNK_*` 를 뺀 사용자 환경변수를 그대로 받는다. 사용자 셸에 있는 토큰은 승인된 hook 이 읽을 수 있다. 로그는 가리지만 실행 자체는 막지 않는다.
- 같은 워크트리에서 준비를 동시에 두 번 시작하면, 살아 있는 `running` 기록 검사와 기록 쓰기 사이의 짧은 구간에서 둘 다 시작할 수 있다.
- Windows 에서는 프로세스 그룹 감지를 할 수 없어 hook 을 실행하지 않고 실패로 둔다.

## 5. cache 복사 (설계 15.5)

Worktrunk `copy-ignored` 는 쓰지 않는다. 복사 범위를 실측하지 않았고 allowlist 를 강제할 수 없기 때문이다.

- 승인된 경로(`--approve-cache`)만 복사한다. 상대 경로여야 하고 `..`·절대 경로는 거부한다.
- 원본 체크아웃에서 그 경로가 있고 git 무시 대상이어야 한다. 승인할 때 확인해 없는 경로·추적 파일은 기록하지 않는다(#351). 승인 뒤 추적 파일이 되거나 기록을 손으로 고쳤으면 실행 때 `CACHE_DENIED` 로 멈추고 `--revoke-cache` 를 안내한다.
- 금지 이름은 승인 단계와 복사 중 모든 깊이에서 뺀다: `.issue`, `.git`, `.env`, `.env.*`, `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `.ssh`, `.aws`, `.gnupg`, `.docker`, `.kube`, `.claude`, `.codex`, `.omc`, `credentials(.json)`, `auth.json`, `*.pem|key|p12|pfx|jks|keystore`, `id_rsa*`·`id_dsa*`·`id_ecdsa*`·`id_ed25519*`. 이슈 메타데이터, 다른 워크트리 증거, 복구 데이터(`.issue`), 인증 상태, 에이전트 세션이 여기에 든다.
- 워크트리에 같은 경로가 있으면 건드리지 않는다(`skipped-exists`). 파일 단위 복사도 `COPYFILE_EXCL` 이다.
- 워크트리 쪽 대상의 가장 가까운 기존 조상을 실제 경로로 풀어 워크트리 밖이면 쓰지 않는다(`target-outside`). 워크트리 안 링크를 따라 밖에 쓰지 않기 위해서다.
- 복사가 중간에 실패하면 이 호출이 만든 대상을 지우고 `CACHE_FAILED` 로 닫는다. 준비 중 다른 예외는 `SETUP_ERROR` 로 닫아 기록이 `running` 으로 남지 않는다.
- 심볼릭 링크는 복사 대상 안을 가리키는 상대 링크만 옮긴다. 원본 체크아웃을 가리키는 링크를 옮기면 워크트리의 수정이 원본으로 새므로 건너뛴다(`linksSkipped`).
- 파일은 `COPYFILE_FICLONE` 으로 복제를 먼저 시도한다. copy-on-write 를 지원하지 않는 파일시스템에서는 Node 가 일반 복사로 바꾼다. 그때 저장 공간 비용은 결과의 `bytes` 그대로다(파일 수·바이트를 출력한다).

확인(실행): `worktree-environment.test.mjs` T49, `issue-start-worktree.test.mjs` `#211 T49`, 설치본에서는 `scripts/verify-distribution.mjs` 의 `cache-copy-policy`([14](14-security-packaging-validation.md)).

## 6. 자원 (설계 15.6)

- 포트: 이슈 번호 해시로 시작 위치만 정한다. 같은 저장소 다른 워크트리의 `environment.json` 이 쥔 포트를 건너뛰고, `127.0.0.1` 에 실제로 bind 해 비어 있는 포트를 고른다. hook 에 `SAMSARA_ENV_PORT` 로 준다. bind 확인과 서버 기동 사이의 경쟁은 막지 못한다.
- 프로세스: hook 이 띄운 그룹은 setup 이 끝날 때 비어 있어야 한다. 정리는 SAMSARA 가 띄운 그룹 id 하나에만 신호를 보낸다.
- DB·컨테이너: SAMSARA 는 할당하지 않는다. hook 이 `SAMSARA_ENV_ID` 로 이름을 나눠 만들고, 정리 책임도 hook 쪽이다.
- `environment <n> --teardown` 은 기록이 `copied` 로 남긴 cache 경로와 포트 기록만 되돌린다. 지우기 전에 그 경로가 승인 규칙을 통과하고 워크트리 안인지 다시 본다(기록 파일은 무시 대상이라 손으로 바뀔 수 있다). 원본 체크아웃과 setup 전부터 있던 파일은 그대로다.

## 7. Worktrunk hook 을 꺼도 남는 외부 실행 (설계 15.3, T63)

`--no-hooks` 는 Worktrunk hook 만 끈다. 아래는 SAMSARA 승인과 무관하게 실행될 수 있고, SAMSARA 는 끄지 않는다. 저장소의 필수 검증 hook 을 근거 없이 끄지 않기 위해서다(설계 15.3).

| 실행 주체 | 언제 | 근거 | SAMSARA 대응 |
| --- | --- | --- | --- |
| Git hook (`.git/hooks`, `core.hooksPath`) | `git worktree add` 의 `post-checkout`, 이후 사용자의 commit·push 시 `pre-commit`·`pre-push` 등 | 확인(실행): `#211 T63` 에서 `core.hooksPath` 의 `post-checkout` 이 native 생성 중 돌았고, `core.hooksPath` 값은 그대로였다 | 끄지 않는다. 추적 파일을 바꾸면 무결성 검사가 `SOURCE_TREE_CHANGED` 로 막는다 |
| Git filter (`filter.<name>.smudge`) | 체크아웃할 때 | 확인(실행): `#211 T63` 의 smudge filter 가 생성 중 돌았다 | 끄지 않는다. 결과가 기준 커밋과 다르게 보이면 무결성 검사에 잡힌다 |
| Git LFS | 체크아웃(smudge filter), push(`pre-push` hook) | 추정: LFS 는 위 두 장치로 동작하므로 같은 경계에 든다. LFS 를 설치한 저장소로 실행하지 않았다 | 위와 같다 |
| Submodule | `git submodule update` 를 부를 때 | 확인(실행): git 2.43.0 의 `git worktree add` 는 `submodule.recurse=true` 여도 submodule 을 채우지 않았다 | SAMSARA 는 submodule 명령을 부르지 않는다. hook 이 부르면 그 hook 의 승인 범위다 |
| Credential helper (`credential.helper`) | 인증이 필요한 원격에 `git fetch`·`push` 할 때 | 확인(코드): Provider 가 생성 전에 `git fetch <remote> <base>` 를 한다(`worktree-provider.mjs`). helper 호출 여부는 원격 설정에 달렸다(추정) | 끄지 않는다. 사용자 git 설정의 신뢰 범위다 |
| Worktrunk 사용자 설정·shell integration | `wt` 호출 시 | 확인(코드·실행): Provider 는 빈 임시 `--config`, `WORKTRUNK_*` 제거, `--no-cd` 로 부른다(04 격리 행, T62) | 사용자 설정의 hook·별칭·경로 템플릿이 끼어들지 않는다 |
| 사용자 CLI 설정 (`~/.gitconfig` 의 alias·`core.fsmonitor`·`core.sshCommand` 등) | git 호출 시 | 추정 | 사용자 신뢰 범위로 둔다. SAMSARA 는 `-c` 로 덮지 않는다 |

신뢰 경계는 셋이다.

1. **사용자·저장소 git 설정**(hook, filter, LFS, credential helper, alias): 사용자가 이미 신뢰한 실행이다. SAMSARA 는 끄지도 승인하지도 않고, 결과가 소스 트리를 바꾸면 before 전에 막는다.
2. **저장소가 들고 온 setup 명령**(`.config/wt.toml`): 브랜치 내용이라 신뢰하지 않는다. SAMSARA 승인 기록의 명령 sha256 이 같을 때만 실행한다.
3. **Worktrunk 의 승인과 사용자 설정**: SAMSARA 승인으로 보지 않는다. Provider 호출에서 격리한다.

## 8. 검증과 미검증

| 완료 기준 | 테스트 |
| --- | --- |
| T15 승인 안 된 hook 은 실행하지 않고 `HOOK_NOT_APPROVED` | `worktree-environment.test.mjs` T15 2건, `issue-start-worktree.test.mjs` `#211 T15·T14` |
| T14 hook 실패 시 `HOOK_FAILED`, 구현 단계로 가지 않음 | 단위 T14 2건(exit code·timeout), 통합 `#211 T14`(exit 9 반복, guard `environmentReady=false`) |
| T48 background hook 완료 전 before 차단 | 단위 T48 3건(잔류 프로세스, 실행 중 `capture.mjs` → `BEFORE_BLOCKED=SETUP_RUNNING`, 죽은 setup 기록) |
| T49 cache 에 `.issue/`·secret 없음 | 단위 T49, 통합 `#211 T49`, 설치본 `verify-distribution` `cache-copy-policy` |
| T63 신뢰 경계 문서화·검증 | 이 문서, 통합 `#211 T63` |
| 기본값에서 흐름 불변 | 통합 `#211 기본값(꺼짐)`, 기존 T10·T01·T67 의 출력 키 비교 |

미검증(not-run): 실제 Worktrunk 로 `.config/wt.toml` 의 `pre-start` 가 SAMSARA 생성에서 돌지 않는지(`#211 [real]`, `wt` 없음), LFS 저장소, `post-start` 의 실제 실행 시점.
