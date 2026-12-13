## 작업 요약

Codex resolver 의 모델 명령이 인증 파일을 읽거나 쓰지 못하게 하고, 그 상태에서 워크트리 충돌 해결이 동작하게 했습니다.

원인은 `-s workspace-write` 였습니다. 이 옵션을 함께 주면 named permission profile 의 `deny` 가 적용되지 않습니다. 옵션을 없애고 resolver 가 profile 을 직접 넘깁니다.

## 변경 전후

기준 커밋의 resolver 와 변경 후 resolver 를 같은 통합 테스트로 실행했습니다. codex-cli 0.177.3, 합성 인증, 로컬 모의 모델, 외부 네트워크 차단입니다. 화면 변경이 없어 스크린샷은 없습니다.

| 모델 명령의 동작 | 전 | 후 |
| --- | --- | --- |
| 인증 파일 읽기 (링크와 대상) | 읽힘 | 차단 |
| 인증 파일 쓰기 | 차단 | 차단 |
| 공통 `.git/config` 쓰기 (연결 워크트리) | 가능 | 차단 |
| 충돌 해결 후 `git add` (연결 워크트리) | 실패 | 성공, 인덱스 미해결 항목 없음, 양쪽 내용 보존 |
| 차단을 적용할 수 없을 때 | 점검 없음 | 모델 호출 전에 exit 2 |

원본은 `.issue/573/evidence/before/codex-resolver.log` 와 `.issue/573/evidence/after/codex-resolver.log` 입니다.

## 변경 파일

- `skills/issue-merge/scripts/issue-merge-resolver.mjs`: permission profile, 사전 점검, `--ignore-user-config`
- `skills/issue-merge/scripts/issue-merge-resolver.codex.test.mjs`: 실제 codex 통합 테스트 (없으면 건너뜀)
- `skills/issue-merge/scripts/issue-merge-resolver.test.mjs`: 가짜 CLI 테스트 갱신
- `skills/issue-merge/SKILL.md`, `references/merge-plan.md`: 권한 범위와 한계
- `contracts/issue-phase-capability-bundle-v1.json` 3개: 해시 재생성
- `docs/platforms.md`: 저장소 검사 행 재측정

## 동작 변화

- Codex resolver 는 사용자 `config.toml` 을 읽지 않습니다. 설정을 유지하면 거기 등록한 MCP 서버가 샌드박스 밖에서 인증 파일을 읽을 수 있었습니다. custom model provider, proxy, `cli_auth_credentials_store` 설정은 적용되지 않습니다. 작업자에게 승인받았습니다.
- git 쓰기 범위가 공통 git 디렉터리 전체에서 워크트리 git 디렉터리와 `objects` 로 줄었습니다.
- 잠글 `config.worktree`(main 체크아웃은 `hooks` 도)가 없으면 빈 것을 만듭니다.

## 검증

- resolver 테스트 58개 통과. 실제 codex 3개(linked, main, 차단 실패 대조) 포함.
- 통합 테스트를 8개씩 동시에 실행: 리뷰 반영 전 240회, 반영 후 80회 모두 통과.
- 변이 대조: `-s` 복귀, `--ignore-user-config` 제거, realpath 제거, git 잠금 제거, 사전 점검 약화를 테스트가 모두 잡았습니다.
- 코드 리뷰 2회. critical·high 0건.
- 전체 `*.test.mjs` 97개 파일 2884건 중 2882 통과, 실패 0, skip 2. `verify-distribution` pass 12, fail 0, not-run 2.
- 실제 인증과 외부 모델은 사용하지 않았습니다. macOS·Windows 는 실행하지 않았습니다.

## 남은 이슈

- `CODEX_HOME` 이 /tmp, `$TMPDIR`, 워크트리 안이면 인증 파일의 링크 교체와 새 파일 생성은 막지 못합니다. 기본 `~/.codex` 는 해당하지 않습니다.
- git 잠금은 resolver 뒤에 호스트에서 도는 git 까지 지키지 않습니다. main 체크아웃의 `.git/commondir`, 워크트리 안에 만든 submodule git 디렉터리, /tmp 아래 저장소의 git 설정은 막지 못합니다. 기준 코드는 공통 git 디렉터리를 전부 열었으므로 더 나빠진 것은 아닙니다.
- 사전 점검은 `codex exec` 가 아니라 `codex sandbox` 로 확인합니다. 이후 codex 버전이 `exec` 에서만 차단을 놓치면 점검은 알지 못하고, 실제 codex 통합 테스트를 실행해야 드러납니다. 0.177.3 에서는 해당하지 않습니다.
- 실제 인증을 사용한 실측은 #559 의 범위이며 사용자 결정이 필요합니다.
