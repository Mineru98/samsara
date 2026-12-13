## 작업 요약 (v2, #574 대체)

Codex resolver 의 모델 명령은 이제 Codex 인증 파일을 읽거나 쓸 수 없습니다. 보호를 적용하거나 확인할 수 없는 환경에서는 모델을 호출하기 전에 오류 코드를 내고 멈춥니다. 범위는 인증 차단과 fail-closed 중단 두 가지로 좁혔습니다. #574 의 호스트 복구 표지와 `--abort` diff 보존 체계는 넣지 않았습니다.

원인은 resolver 가 넘기던 `-s workspace-write --add-dir <공통 git 디렉터리>` 였습니다. 이 옵션 조합에서는 인증 파일이 읽혔고, 공통 `.git/config` 와 `hooks` 에도 쓸 수 있었습니다.

## 변경 내용

- 권한 프로필: named permission profile `samsara_resolver` 를 씁니다. `:workspace` 를 확장하고, 인증 파일은 실제 대상 경로에 deny 를 겁니다. 워크트리의 `.git` 파일은 읽기 전용입니다. `--ignore-user-config` 로 실행하며 `-s`·`--add-dir` 는 쓰지 않습니다.
- 모델의 쓰기 범위: 워크트리 파일만 쓸 수 있습니다. 인덱스의 미해결 항목은 지금처럼 호스트의 `resolve --continue` 가 지웁니다.
- 사전 점검: 모델 호출 전에 같은 프로필로 `codex sandbox` 를 띄워 다음이 모두 막히는지 확인합니다.
  - 인증 파일 읽기·쓰기
  - git 설정 파일, 설정에 적힌 프로그램, `.git` 파일 쓰기
  - 인증 홈, git 디렉터리, hooks, PATH 디렉터리, 아직 없는 전역 설정·include 대상의 상위에 새 파일 만들기
  사용자 설정을 빼기 위해 빈 `CODEX_HOME` 으로 돌립니다.
- 사전 차단(exit 2): 모델을 호출하기 전에 아래 경우를 오류 코드로 멈춥니다.
  - `CODEX_AUTH_PROTECTION_UNSUPPORTED`: Windows, main 체크아웃
  - `CODEX_GIT_CALLBACK_REFUSED`: 호스트 git 콜백 구성 (hook, `core.hooksPath`, `core.fsmonitor`, git-lfs 가 아닌 filter, textconv·external diff, merge driver, 인자 없는 절대 경로가 아닌 서명·ssh·askpass 프로그램, gh/glab 외 셸 조각 credential helper, 서브모듈, PATH 의 상대 항목)
  - `CODEX_AUTH_PROTECTION_UNVERIFIED`: 사전 점검에서 보호 경로가 열린 경우, 인증 파일에 하드 링크가 있는 경우
  - `SANDBOX_UNAVAILABLE`: 샌드박스를 띄우지 못한 경우
- 사후 확인: 모델 실행 뒤 같은 조건을 다시 봅니다. 조건이 깨졌으면 exit 4 로 끝내고(일반 해소 실패 exit 3 과 구분), 그 워크트리에서 git 을 돌리지 말고 사람에게 넘기라고 안내합니다.

## 변경 전후

같은 실제 codex 통합 테스트를 기준 커밋 사본과 변경 후 코드에서 실행했습니다. 환경은 codex-cli 0.177.3, Linux, 연결 워크트리입니다. 인증은 합성 파일, 모델은 로컬 모의 서버를 썼습니다. 화면 변경이 없어 스크린샷은 없습니다.

| 항목 | 전 | 후 |
| --- | --- | --- |
| 양성 대조 (보호 없는 `:workspace` 에서 합성 인증 읽기) | 읽힘 | 읽힘 |
| resolver 자식의 인증 읽기 (링크와 대상) | 읽힘 | 차단 |
| resolver 자식의 인증 쓰기 | 차단 | 차단 |
| 공통 `.git/config` 쓰기, `hooks` 에 파일 만들기 | 가능 | 차단 |
| 인증 홈이 쓰기 범위에 있을 때 | 멈추지 않음 (90초 제한까지 끝나지 않음) | 모델 요청 0회, exit 2 `CODEX_AUTH_PROTECTION_UNVERIFIED` |
| 충돌 해소 후 `resolve --continue` | — | 양쪽 내용 보존, 미해결 인덱스 항목 0, merge 커밋 |

원본은 `.issue/573/evidence/before/codex-resolver.log` 와 `.issue/573/evidence/after/codex-resolver.log` 입니다. 통합 테스트의 양성 대조는 사용자 `config.toml` 이 있는 홈에서 돕니다. 그래서 빈 `CODEX_HOME` 으로 같은 조건에서 다시 대조했습니다. 보호 없이는 읽히고, deny 를 걸면 `Permission denied` 였습니다(`.issue/573/evidence/after/positive-control.log`).

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs`
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs`: 가짜 CLI 로 시험합니다. 차단 사유별 exit 2 와 모델 미호출, 프로필 인자, 사후 확인을 다룹니다.
- `skills/issue-merge/scripts/issue-merge-resolver.codex.test.mjs`: 실제 codex 로 시험합니다. codex 가 없거나 샌드박스를 띄울 수 없으면 건너뜁니다.
- `skills/issue-merge/SKILL.md`, `skills/issue-merge/references/merge-plan.md`
- `contracts/issue-phase-capability-bundle-v1.json` 3개 (해시 재생성)

## 동작 변화

- Codex resolver 는 연결 워크트리에서만 돕니다. issue-merge 는 원래 연결 워크트리에서 해소합니다.
- Codex resolver 는 사용자 `config.toml` 을 읽지 않습니다. 그래서 custom model provider·proxy 설정이 적용되지 않습니다.
- hook·filter 같은 호스트 git 콜백이 있는 저장소에서는 Codex resolver 를 돌리지 않습니다. 다른 runner 로 자동 전환하지도 않습니다. git-lfs 표준 filter 는 예외로 허용합니다.

## 코드 리뷰

독립 리뷰를 세 번 했습니다. 1차(22130209)에서 high 2·medium 1·low 1 이 나와 모두 반영했습니다. 2차(19bc1b50)에서 medium 1·low 5 가 나와 medium 1·low 4 를 반영했습니다. 마지막 issue-review(440c69f5)는 critical·high·medium 0, low 5 입니다(`.issue/573/evidence/review.json`). low 는 아래 남은 이슈에 적었습니다.

## 남은 이슈

- 리뷰 low: 사전 보호가 이미 뚫린 경우에만 문제가 됩니다.
  - 모델 실행 뒤 재확인이 `.git` 비교보다 호스트 git(`rev-parse`·`ls-files`)을 먼저 부릅니다.
  - `GIT_CONFIG_GLOBAL`·`GIT_CONFIG_SYSTEM` 이 아직 없는 파일을 가리키면 그 경로는 생성 점검에서 빠집니다.
  - `GIT_SSH_COMMAND`·`GIT_ASKPASS`·`GIT_EXTERNAL_DIFF` 같은 환경 변수는 검사하지 않습니다.
  - 읽기 전용 권한인 보호 파일은 상위 디렉터리의 쓰기를 점검하지 않습니다.

- macOS·Windows 에서는 실행해 보지 않았습니다. macOS 는 사전 점검이 실패하면 fail-closed 로 멈춥니다.
- 사전 점검은 `codex exec` 가 아니라 `codex sandbox` 로 확인합니다. exec 경로는 실제 codex 통합 테스트로 시험했습니다.
- 실제 인증을 쓰는 실측은 #559 의 범위입니다.
