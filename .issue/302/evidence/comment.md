## 작업 요약

이제 주 체크아웃, linked worktree, 하위 폴더, bare 주 저장소의 워크트리 중 어디서 실행해도 issue-common·issue-review·issue-version 이 같은 저장소 설정 파일을 읽습니다. 위치는 `tools/shared/issue-settings.mjs` 의 `repoSettingsLocation` 한 함수가 정합니다(R-14, ADR-006).
설정이 손상됐을 때 issue-* CLI 는 스택 트레이스 대신 파일 경로와 조치를 한 줄로 출력합니다. 기록 중 lock 오류가 나도 `detectBase` 는 판별 값을 돌려줍니다. gh-setup 폴백(py·sh·ps1)은 동시 갱신이나 새 형식 파일을 덮어쓰지 않습니다.
UI 변경이 없어 화면 캡처는 생략했습니다. 같은 재현 스크립트를 변경 전과 후에 돌린 출력을 증거로 남깁니다.

## 변경 전후

재현 스크립트는 `.issue/302/evidence/repro.sh` 이고, 원본 출력은 `.issue/302/evidence/before/repro.txt` 와 `after/repro.txt` 입니다.

| 상황 | 전 | 후 |
| --- | --- | --- |
| 손상 사용자 설정에서 `issue-create mode` | exit 1, 출력 16줄(스택 6줄) | exit 1, 한 줄 `✗ SETTINGS_CORRUPT: <경로> — … 고치거나 지운 뒤 다시 실행한다.` |
| linked worktree·하위 폴더에서 issue-version 이 읽는 기준 브랜치 | `main`(워크트리 쪽 파일을 읽음) | `trunk`(저장소 설정) |
| bare 주 저장소의 워크트리 b1 에서 기록한 뒤 b1 의 issue-review | 기준 브랜치 판별 실패 | `BASE=trunk` |
| 같은 bare 저장소의 다른 워크트리 b2 | common `-`, review 실패, version `main` | 셋 다 `trunk` |
| 손상 저장소 설정에서 issue-review / issue-version | exit 2 무출력 / exit 0 `main` 으로 조용히 폴백 | 둘 다 exit 1 과 경로·조치 한 줄 |
| gh-env.sh 폴백이 "없음" 을 확인한 뒤 다른 프로세스가 설정을 만든 경우 | `worktree` 키 사라짐 | 보존 |

## 변경 파일

- `tools/shared/issue-settings.mjs` 에 `repoSettingsLocation` 과 `reportSettingsError` 를 추가했습니다. 함수 patch 가 객체가 아닌 값을 돌려주면 쓰지 않고 멈춥니다. 대상이 아직 없거나 디렉터리 링크 안에 있는 심볼릭 링크도 링크를 남긴 채 실제 대상 파일을 갱신합니다.
- `tools/shared/issue-common.mjs` 의 저장소 설정 경로가 `repoSettingsLocation` 을 씁니다. bare 저장소는 `<git-common-dir>/samsara/settings.json` 입니다. `detectBase` 는 기록에 실패해도 경고만 남기고 판별 값을 돌려줍니다.
- `skills/issue-review/scripts/issue-review.mjs` 와 `skills/issue-version/scripts/issue-version.mjs` 가 공유 함수로 설정을 읽고, 손상 시 조용히 폴백하지 않습니다. 두 스킬에 `issue-settings.mjs`·`issue-lock.mjs` 생성 사본을 추가했습니다(`scripts/build-shared-modules.mjs`).
- issue-create·issue-start·issue-end·issue-merge·issue-review·issue-version 진입점을 `reportSettingsError` 로 감쌌습니다.
- `skills/gh-setup/scripts/gh_env.py` 는 node 의 `issue-lock.mjs` 와 같은 `global-user-settings` lock 을 잡습니다. lock 안에서 파일을 다시 읽어 자기 키만 얹고, 더 새 schemaVersion 이면 쓰지 않습니다. legacy 이관은 link 로 해서 그사이 생긴 파일을 덮지 않습니다.
- `gh-env.sh` 는 `ln`, `gh-env.ps1` 은 `[IO.File]::Move` 로 "없을 때만 생성" 을 한 번에 합니다. legacy 복사도 임시 파일을 거칩니다.
- `hooks/check-cli.mjs` 는 기록 실패를 손상·새 스키마·lock·쓰기 불가로 나눠 알립니다. `cli` 키는 통째로 바꿔 점검 대상에서 빠진 도구 기록이 남지 않습니다.

## 검증

- 전체 테스트 `node --test tools/shared/*.test.mjs skills/*/scripts/*.test.mjs hooks/*.test.mjs scripts/*.test.mjs` 는 495/495 통과했습니다(`after/tests.txt`).
- `node scripts/build-shared-modules.mjs --check`(사본 48개)와 `node scripts/build-phase-capability-bundle.mjs --check` 모두 통과했습니다.
- 요구사항 항목마다 재현 테스트를 추가했습니다. 변경 전 코드(origin/main)에 이 테스트들을 얹어 돌리면 새 테스트 15건이 모두 실패하고, 변경 후에는 통과합니다. 대상은 R-14(일반·bare), 손상 CLI 5종, `detectBase` lock 오류, 함수 patch, 끊긴 심볼릭 링크, gh_env.py lock 대기·죽은 lock 회수·node 와의 상호 인식·새 schemaVersion, sh 경합과 legacy 경합, check-cli cli 교체·새 스키마·lock 문구입니다.
- 코드 리뷰(issue-review)는 세 번 돌렸습니다. 1회차 medium(gh_env.py lock 해제 AttributeError)과 2회차 medium(디렉터리 링크 안의 상대 링크 회귀)은 재현 테스트를 먼저 쓰고 고쳤습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 6 입니다.
- `gh-env.ps1` 은 이 기계에 pwsh 가 없어 실행하지 못했고 정적 검토만 했습니다.

## 남은 이슈

- bare 주 저장소의 저장소 설정 위치가 워크트리별 `.issue/settings.json` 에서 `<git-common-dir>/samsara/settings.json` 으로 바뀌었습니다. 기존 파일은 이관하지 않습니다. 기준 브랜치는 다시 판별되지만 `merge.noCi` 는 한 번 다시 묻게 됩니다.
- 리뷰 low 6건은 완료 기준 밖이라 후속 이슈로 남깁니다.
  - gh_env.py `_reclaim` 은 죽은 회수자가 남긴 claim 파일을 정리하지 않습니다(node 는 정리합니다).
  - check-cli 가 해제 단계의 `LOCK_NOT_OWNER` 도 "lock 을 쥐고 있어 기록하지 않음" 으로 알립니다.
  - `gh-env.ps1` `Move-IfAbsent` 와 `gh-env.sh` `ln` 이 권한 오류 같은 다른 실패도 "이미 있음" 으로 봅니다.
  - 손상 설정 CLI 테스트에 issue-end 가 빠져 있습니다.
  - bare 저장소에서도 안내 문구가 `.issue/settings.json` 으로 고정돼 있습니다.
  - 심볼릭 링크 루프는 `SETTINGS_SYMLINK_LOOP` 안내 대신 원시 ELOOP 로 끝납니다(변경 전부터 같은 동작).
