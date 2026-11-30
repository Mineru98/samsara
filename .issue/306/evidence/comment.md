## 작업 요약

#302 리뷰에 남은 low 지적 6건을 고쳤습니다. 이제 설정 저장 경로가 실제 상황과 맞는 안내를 냅니다. 이미 저장한 기록을 실패로 알리지 않고, bare 저장소에서는 실제 설정 파일 위치를 보여 주고, 링크 루프는 원시 ELOOP 대신 `SETTINGS_SYMLINK_LOOP` 한 줄로 끝납니다. gh_env.py 만 도는 환경에서도 죽은 회수자가 남긴 claim 을 회수해 10초 `LOCK_TIMEOUT` 없이 바로 씁니다.
오케스트레이터 지시로 같은 결함인 [#312](https://github.com/Mineru98/samsara/issues/312)(설정 lock 폴더 링크 루프의 원시 `FileExistsError`)도 이 브랜치에서 함께 고쳤습니다. 이 코멘트는 #312 반영분까지 담은 갱신 리포트입니다.
UI 변경이 없어 화면 캡처는 생략했습니다. 같은 재현 스크립트를 변경 전과 후에 돌린 출력을 증거로 남깁니다.

## 변경 전후

재현 스크립트는 `.issue/306/evidence/repro.mjs` 이고, 원본 출력은 `before/repro.txt`(#312 는 `before/repro-312.txt`, 직전 커밋 69b0aea 기준) 와 `after/repro.txt` 입니다.

| 상황 | 전 | 후 |
| --- | --- | --- |
| gh_env.py, 죽은 소유자 lock + 죽은 회수자 claim | 10.1초 뒤 `LOCK_TIMEOUT`, lock·claim 남음 | 0.05초에 exit 0, 남은 파일 없음 |
| check-cli, 기록 뒤 해제 단계 `LOCK_NOT_OWNER` | "lock 을 쥐고 있어 기록하지 않았습니다" (실제로는 저장됨) | "cli 키에 기록했지만, 기록하는 동안 설정 lock 이 … 바뀌었습니다 (LOCK_NOT_OWNER)" |
| detectBase, 같은 상황 | "판별했지만 기록하지 못했습니다" (실제로는 저장됨) | "`<설정 파일>` 에 기록했지만, … lock 이 … 바뀌었습니다" |
| gh-env.sh 폴백, `ln` 이 권한 문제로 실패 | "기존 설정에 병합할 수 없다. 파일은 그대로 두었다" (파일 없음) | "설정 파일을 만들지 못했다: `<경로>` (ln: … Operation not permitted)" |
| gh-env.ps1 폴백, 설정 폴더 읽기 전용 | 위와 같은 "병합할 수 없다" | "설정 파일을 만들지 못했다: `<경로>` (Access to the path … is denied.)" |
| issue-end context, 손상 설정 | 한 줄 `SETTINGS_CORRUPT` (#302 에서 이미 고침, 테스트가 없었음) | 같음. 손상 설정 CLI 테스트에 issue-end 를 추가 |
| bare 주 저장소, issue-start 의 기준 출처 안내 | `.issue/settings.json` | `<git-common-dir>/samsara/settings.json` 절대 경로 |
| issue-merge `ci --set` 기록 실패 | `.issue/settings.json 을 기록하지 못했습니다.` | 실제 설정 파일 절대 경로 |
| 설정 파일 링크 루프 | 원시 `ELOOP` 스택 트레이스 | `✗ SETTINGS_SYMLINK_LOOP: <경로> — …` 한 줄 |
| #312 lock 폴더(`~/.issue/locks`) 링크 루프에서 gh_env.py `config set` | 원시 `FileExistsError` 스택 트레이스 | `✗ LOCK_DIR_UNAVAILABLE: <경로> — … 확인하고 다시 실행한다.` 한 줄, 설정 파일 그대로 |

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py` 의 `_reclaim` 이 issue-lock.mjs 처럼 죽은 회수자의 claim 을 중첩 회수합니다. claimant 를 확인할 수 없으면 그 claim 경로를 `LOCK_OWNER_UNKNOWN` 안내에 담습니다. lock 을 잡은 직후 죽은 claim 과 `.tmp` 를 치웁니다. 설정 링크 루프는 이관·쓰기 전에 `SETTINGS_SYMLINK_LOOP` 로 멈춰 링크를 빈 설정으로 덮지 않습니다. lock 폴더나 lock 임시 파일을 만들 수 없으면(링크 루프, 같은 이름 파일, 권한) `LOCK_DIR_UNAVAILABLE` 한 줄로 경로와 조치를 알립니다(#312).
- `hooks/check-cli.mjs` 는 lock 오류를 코드별 표로 나눕니다. `LOCK_TIMEOUT` 만 "다른 프로세스가 쥐고 있음" 이고, `LOCK_NOT_OWNER` 는 "기록했지만 lock 이 바뀜", 그 밖은 코드를 담은 일반 문구입니다.
- `tools/shared/issue-common.mjs` 의 `detectBase` 경고가 `LOCK_NOT_OWNER` 를 따로 알립니다.
- `tools/shared/issue-settings.mjs` 가 파일·디렉터리 링크 루프의 ELOOP 를 `SETTINGS_SYMLINK_LOOP` 로 바꿉니다. 사용자 설정은 lock 폴더가 설정 폴더 안에 있어서, 링크 확인을 lock 획득 전에 합니다.
- `gh-env.sh` `link_if_absent` 와 `gh-env.ps1` `Move-IfAbsent` 가 "이미 있음" 과 그 밖의 실패를 나누고 실패 사유를 함께 출력합니다. ps1 은 임시 파일 쓰기 실패도 같은 경로로 알립니다.
- `skills/issue-start/scripts/issue-start.mjs` 와 `skills/issue-merge/scripts/issue-merge-ci.mjs` 의 안내가 `projectSettingsPath(root)` 를 출력합니다. USAGE 도 bare 위치를 적습니다.
- 공통 모듈 사본 48개와 capability bundle 3개는 `scripts/build-shared-modules.mjs`, `scripts/build-phase-capability-bundle.mjs` 로 다시 생성했습니다.

## 검증

- 전체 테스트 `node --test tools/shared/*.test.mjs skills/*/scripts/*.test.mjs hooks/*.test.mjs scripts/*.test.mjs` 는 최종 커밋(6afa190)에서 532 중 531 통과했습니다(`after/tests.txt`). 실패 1건은 이 브랜치가 바꾸지 않은 `skills/issue-watch/scripts/watchdog.test.mjs` 의 경과 시간 단언(0분 0초 기대, 실제 0분 1초)이고, 단독 재실행 3회 모두 8/8 통과했습니다. 직전 커밋(69b0aea)의 전체 실행은 531/531 이었습니다. pwsh 7.4.6(linux-arm64)을 PATH 에 두어 ps1 테스트도 실제로 돌렸습니다.
- #312 완료 기준 테스트(`gh-env.test.mjs` 의 `#312 gh_env.py 는 설정 lock 폴더가 링크 루프면 …`)는 수정 전 코드에서 원시 Traceback 으로 실패하고 수정 후 통과합니다.
- 요구사항 항목마다 재현 테스트를 추가했습니다. origin/main(949d93b) 코드에 첫 구현 커밋의 테스트 파일만 얹어 돌리면 새 테스트 13건이 모두 실패했습니다(`before/tests-on-main.txt`). 리뷰 뒤 추가한 테스트 2건(gh_env.py 링크 루프, 구 설정 이관 중 폴더 루프)과 강화한 ps1 단언도 직전 코드에서 실패하고 수정 후 통과하는 것을 확인했습니다. issue-end 사례는 #302 가 고친 동작을 고정하는 추가라 변경 전에도 통과합니다.
- `node scripts/build-shared-modules.mjs --check` 와 `node scripts/build-phase-capability-bundle.mjs --check` 모두 통과했습니다.
- 코드 리뷰(issue-review)는 다섯 번 돌렸습니다. 매회 critical·high·medium 은 0건이었습니다. low 지적 중 범위 안의 것(ps1 테스트가 엉뚱한 실패를 재현, Windows 건너뛰기 누락, gh_env.py 가 링크 루프를 덮어씀, ps1 이 임시 파일 쓰기 실패를 잘못된 사유로 알림, 이관 단계의 폴더 루프, lock 폴더 루프(#312))는 모두 고쳤습니다. 최종 결과는 critical 0 / high 0 / medium 0 / low 1 입니다.

## 남은 이슈

- (low, 리뷰) lock 폴더가 링크 루프일 때 `LOCK_DIR_UNAVAILABLE` 의 괄호 안 사유가 `Path.mkdir(exist_ok=True)` 특성상 `(File exists)` 로 나옵니다. 같은 줄이 "링크라면 순환하지 않는지 확인" 을 안내해 조치는 맞으므로 그대로 두었습니다.
