## 작업 요약

Codex resolver 의 모델 명령이 인증 파일을 읽거나 쓰지 못하게 하고, 보호를 확인하지 못하면 모델을 부르기 전에 멈추게 했습니다. #574·#576 에서 반복된 "보호 대상 경로·상태를 손실 없이 확정하지 못함" 계열 결함을 막기 위해 네 원칙을 테스트로 먼저 고정한 뒤 새로 구현했습니다.

- A. 보호·지문 대상은 설정 조회 결과가 아니라 고정 경로 규칙으로 정한다. 없는 파일도 "없음"으로 기록한다.
- B. 외부 명령 출력은 다듬지 않은 원문이 정확히 하나의 절대 경로일 때만 경로로 쓰고, 파일 규칙과 대조한다.
- C. 경로 조회에 실패하면 기본 경로로 추정하지 않고 멈춘다.
- D. 모델 실행 뒤에는 git 을 부르기 전에 git 없이 기준을 확인한다. 다르면 git 호출 0회로 exit 4.

## 변경 전후

같은 실제 codex 통합 테스트를 기준 코드와 변경 후 코드로 실행했습니다. codex-cli 0.177.3, Linux, 합성 인증, 로컬 모의 모델입니다. 화면 변경이 없어 스크린샷은 없습니다.

| 모델 명령의 동작 | 전 | 후 |
| --- | --- | --- |
| 인증 파일 읽기 (링크와 실제 대상) | 읽힘 | 차단 |
| 인증 파일 쓰기 | 차단 | 차단 |
| 공통 `.git/config` 쓰기 | 가능 | 차단 |
| 공통 `hooks` 에 파일 만들기 | 가능 | 차단 |
| 보호 파일을 워크트리로 하드 링크, `.git` 파일 교체 | 차단 | 차단 |
| 인증 홈이 쓰기 범위에 있을 때 | 멈추지 않음 | 모델 요청 0회, exit 2 |
| 신뢰된 프로젝트 `.codex/config.toml` 로 권한 넓히기 | — | 적용되지 않음 |
| 충돌 해소 후 `resolve --continue` | — | 양쪽 내용 보존, 미해결 인덱스 항목 0 |

양성 대조: 보호 profile 없이 같은 샌드박스(`:workspace`)에서는 합성 인증이 읽힙니다(통합 테스트 안에서 단언).

원본: `before/codex-resolver.log`, `after/codex-resolver.log`, `after/principles.log`, `after/mutation.log`

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-codex-guard.mjs` (신규): 보호 대상 확정, 경로 증명, git 없는 지문, 중첩 저장소 확인, 샌드박스 사전 점검
- `skills/issue-merge/scripts/issue-merge-resolver.mjs`: profile 로 실행, 사전 점검, 사후 확인(exit 4)
- `skills/issue-merge/scripts/issue-merge.mjs`: `resolve --continue` 가 추적 경로 자리의 중첩 저장소를 먼저 확인
- 테스트: `issue-merge-codex-guard.test.mjs`(신규 105건), `issue-merge-resolver.codex.test.mjs`(신규, 실제 codex 2건), `issue-merge-resolver.test.mjs`(갱신)
- `skills/issue-merge/SKILL.md`, `references/merge-plan.md` 5절
- 재생성: capability bundle 3개, `docs/platforms.md`

## 동작 변화

- Codex resolver 는 Linux·macOS 의 연결 워크트리, git 2.42 이상에서만 돕니다. Windows·main 체크아웃, 호스트 git 콜백 구성(hook, filter, fsmonitor 등), 서브모듈, 위치를 바꾸는 `GIT_DIR` 류 환경 변수가 있으면 모델 호출 전에 exit 2 로 멈춥니다.
- Codex resolver 는 사용자 `config.toml` 을 읽지 않습니다. custom provider·proxy·MCP 설정은 적용되지 않습니다.
- 모델은 git 디렉터리를 쓰지 못합니다. 인덱스 정리는 호스트의 `resolve --continue` 가 합니다.
- 새 exit 4: 모델 실행 뒤 보호 조건이 깨졌습니다. 그 워크트리에서 git 을 돌리지 않고 사람에게 넘깁니다.
- `resolve --continue` 는 실행 계열과 무관하게, 추적 경로나 그 상위 디렉터리 자리에 중첩 git 저장소가 있으면 커밋하지 않고 멈춥니다.
- SANDBOX_UNAVAILABLE 일 때 Claude runner 로 바꿔 다시 시도할지는 사용자에게 묻도록 문서를 바꿨습니다.

## 검증

- 원칙 A~D·거부 목록 테스트 105건, 실제 codex 통합 2건 통과.
- 변이 대조 17종: 원칙마다 결함을 하나씩 넣으면 테스트가 모두 실패했습니다.
- merge 스킬 테스트·cli-usage·skill-size 454건 통과. capability bundle `--check` 통과.
- 독립 리뷰 2회. 1차 BLOCKER 1건(중첩 저장소), 2차 MAJOR 1건(중첩 저장소 검사가 너무 넓음)과 MINOR 를 반영했습니다.
- 실제 인증과 외부 모델은 사용하지 않았습니다. macOS·Windows 에서는 실행하지 않았습니다.

## 남은 이슈

- 호스트 git 콜백 판정은 거부 목록입니다. 목록에 없는 실행 키가 새 git 에 생기면 통과합니다.
- 사전 점검은 `codex exec` 가 아니라 `codex sandbox` 로 확인합니다. 두 경로의 차이는 실제 codex 통합 테스트로만 드러납니다.
- exit 4 뒤 `resolve --continue` 를 막는 표지는 없습니다(문서 지시). 복구 표지 체계는 범위에서 뺐습니다.
- 다른 세션이 실행 중에 공통 `config` 를 바꾸면(`git push -u` 등) exit 4 가 됩니다.
- 인증 보호는 `CODEX_HOME` 과 `~/.codex` 의 `auth.json`·`.credentials.json`·`config.toml` 입니다. 환경 변수로 준 키는 대상이 아닙니다.
- 실제 인증을 쓴 실측은 #559 의 범위입니다.
