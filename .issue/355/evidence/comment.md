## 작업 요약 (QA cycle 5 Y01 후속: 설정 읽기 실패 사유·조치)

[Y01 리포트](https://github.com/Mineru98/samsara/issues/355#issuecomment-7332404738) 의 남은 이슈 중 "`~/.issue` 에 x 권한만 없을 때 `SETTINGS_UNREADABLE` 조치가 파일 기준" 을 오케스트레이터 지시대로 고쳤습니다. 규칙 57행(사유와 조치)에 맞추는 변경입니다. 설정 파일을 읽지 못하면 node·python 모두 상위 폴더의 검색(x) 권한부터 봅니다. 막힌 폴더가 있으면 그 폴더를 가리키고 `chmod u+rwx <폴더>` 를 안내합니다. 경로에 symlink 가 있으면 커널처럼 대상까지 따라가서 실제로 막힌 폴더를 찾습니다.
같은 계열(설정 파일 읽기 실패 사유 판정)은 전수로 찾아서 판정 하나(`settingsReadError`)로 모았습니다. 이 판정을 node 설정 읽기, 쓰기 전 링크 확인, 옛 위치 존재 확인, issue-start 설정 재조정(exit 7), doctor 설정 진단이 쓰고, python `gh_env.py` 는 같은 판정을 따로 구현해 똑같이 냅니다. 옛 위치 폴더(`~/.issue-plugin`)에 x 권한이 없으면 node·python 모두 옛 설정을 조용히 무시하고 exit 0 으로 진행하던 결함도 이 전수에서 찾아 고쳤습니다.

## 변경 전후

재현은 최신 main `31f317f` 와 최종 코드 `ac80db2`(코드 트리는 `b2a0c01` 과 같음)에서 같은 스크립트로 돌렸습니다. HOME 은 매번 임시 폴더이고, 가짜 gh 를 PATH 앞에 두었습니다.

| 재현 | 전 (main `31f317f`) | 후 (`ac80db2`) |
| --- | --- | --- |
| `~/.issue` 600 (x 없음) → `gh-env.mjs detect` | `✗ SETTINGS_UNREADABLE: <H>/.issue/settings.json — 읽지 못했다: 읽기 권한이 없다. — 파일을 고치거나 지운 뒤 다시 실행한다` | `✗ SETTINGS_UNREADABLE: <H>/.issue — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: <H>/.issue/settings.json — 폴더 권한을 되돌린 뒤(chmod u+rwx <H>/.issue) 다시 실행한다` |
| 같은 상태 → `gh_env.py detect` | `✗ LOCK_DIR_UNAVAILABLE: <H>/.issue/locks — …(Permission denied)…` | node 와 같은 줄 |
| 같은 상태 → `issue-start base --default main` | `· 설정 파일을 읽지 못했다(EACCES): …settings.json`, `✗ 설정 파일을 덮어쓰지 않았다. 파일을 고치거나 지운 뒤 다시 실행한다.` (exit 7) | `· SETTINGS_UNREADABLE: <H>/.issue — 폴더에 들어갈 권한(x)이 없어 …`, `✗ 설정 파일을 덮어쓰지 않았다. 폴더 권한을 되돌린 뒤(chmod u+rwx <H>/.issue) 다시 실행한다.` (exit 7, `RECOVERY=`·`RECOVERY_HOLD=1` 줄 그대로) |
| 같은 상태 → `doctor --offline` | `조치: <file> 를 고치거나 지운 뒤 다시 실행한다` | `조치: 폴더 권한을 되돌린 뒤(chmod u+rwx <H>/.issue) 다시 실행한다. 이 파일을 읽는 명령은 모두 멈춘다` |
| `~/.issue` → `real/p/d` 링크, `real/p` 600 | node 파일 기준 조치, python `LOCK_DIR_UNAVAILABLE` | 둘 다 `<H>/real/p` 를 가리키고 `chmod u+rwx <H>/real/p` |
| `settings.json` → `real/p/s.json` 링크, `real/p` 600 | node 파일 기준 조치, python **Traceback** | 둘 다 `<H>/real/p` 를 가리키고 `chmod u+rwx <H>/real/p` |
| 옛 위치 `~/.issue-plugin` 600 → `detect`·`issue-start base` | node·python·issue-start 모두 옛 설정을 무시하고 exit 0 | 셋 다 `✗ SETTINGS_UNREADABLE: <H>/.issue-plugin — 폴더에 들어갈 권한(x)이 없어 …(chmod u+rwx <H>/.issue-plugin)…` exit 1. doctor 도 `[error] settings` 로 알린다 |
| `settings.json` 000 / 디렉터리 | `파일을 고치거나 지운 뒤` | `파일 권한을 되돌린 뒤(chmod u+rw <파일>)` / `그 디렉터리를 옮기거나 지운 뒤` |
| 전수 `py-sweep.sh`: HOME 24상태 × 7명령 × node·python + `issue-start base` (360행) | 스택 행 python 69, node 33, issue-start 4. node·python 이 다른 쌍 122/168. "파일을 고치거나 지운 뒤" 조치 50행 | 스택 0, 다른 쌍 0/168, "파일을 고치거나 지운 뒤" 0행 |
| Y01 재현(c5c·scenario-63·61·19)·c4d | - | c5c NEW py `Traceback줄=0` 6/6, 63 Traceback 0, 61·19 스택 0, c4d 72개 명령 exit·설정 파일 생성 차이 0 |

원본: [qa6/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/qa6) 의 `before-sweep.tsv`·`after-sweep.tsv`, `after/`, 호출부·판정 전수 [callsites.md](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/callsites.md).

## 변경 파일

- `tools/shared/issue-settings.mjs` 에 `settingsReadError`·`settingsFileExists`·`unsearchableFolder` 를 더했습니다. `SettingsError` 는 선택 인자 `suggestedAction` 을 받고, 이 값이 있으면 CLI 가 코드별 기본 조치 대신 그 조치를 씁니다. `SETTINGS_UNWRITABLE` 권한 조치에도 폴더 경로를 넣었습니다.
- `tools/shared/issue-common.mjs` 는 옛 위치 확인을 `settingsFileExists` 로 바꿨습니다. `tools/shared/issue-recovery.mjs` 는 재조정 사유에 같은 판정을 쓰고 조치를 따로 돌려줍니다. 사본은 빌드로 다시 만들었습니다.
- `skills/issue-start/scripts/issue-start.mjs` 는 재조정 보류 줄에 그 조치를 씁니다. `skills/issue-start/scripts/issue-observe.mjs` 의 doctor 는 사유별 조치를 쓰고, 확인할 수 없는 옛 위치 설정을 진단합니다.
- `skills/gh-setup/scripts/gh-env.mjs` 는 옛 위치 확인을 바꿨습니다. `skills/gh-setup/scripts/gh_env.py` 는 같은 판정을 python 으로 구현했습니다.
- 테스트는 `gh-env.test.mjs` 의 node·python parity 케이스에 4상태(`~/.issue` x 없음, 옛 위치 x 없음, symlink 대상 상위 x 없음, 기존 000 문구 갱신)를 더했고, `issue-settings.test.mjs` 에 판정·CLI·재조정 테스트를 더했습니다.
- 규칙 문서 `19-error-code-map.md` 의 `SETTINGS_UNREADABLE`·`SETTINGS_UNWRITABLE` 행에 사유별 조치를 적었습니다. `README.md` 표는 다시 만들었습니다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖) 1124건 중 1112 통과, 실패 0, skip 12.
- `sh scripts/check-shared.sh`, `node scripts/build-phase-capability-bundle.mjs --check`, `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(별도 서브에이전트) 2회를 더 돌렸습니다. 3회차(`54ae330`)는 medium 1, low 1 이었습니다. medium 은 symlink 경로에서 실제로 막힌 폴더 대신 링크 경로를 안내하던 문제이고, low 는 exit 7 에서 조치가 두 번 출력되던 문제입니다. 둘 다 고쳤고 4회차(`b2a0c01`)는 지적 0건입니다. README 커밋 뒤 코드 트리가 같아 같은 결과를 HEAD 기준으로 다시 기록했습니다. [review-3.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/review-3.json), [review-4.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/review-4.json)
- 자동화 출력 계약(KEY=VALUE 줄, `--json`)은 바꾸지 않았습니다.
- 독립 QA(fe-qa) cycle 6 재검증은 오케스트레이터 몫이라 이 작업에서 체크하지 않았습니다.

## 남은 이슈

- 검색 권한 판정은 경로의 `..` 를 글자 그대로 먼저 접습니다. 그래서 `HOME/rel/../real/settings.json` 같은 경로에서는 막힌 폴더를 찾지 못하고 파일 기준 조치로 돌아갑니다. 호출부는 이미 정리된 경로만 넘기므로 실제 명령에서는 닿지 않습니다(리뷰 4회차 관찰).
- `settings.json` 이 대상 없는 symlink 면 node·python 모두 exit 0 으로 옛 위치 설정을 옮기지 않습니다. 이번 변경 전부터 같은 동작입니다.
- `LOCK_UNSAFE_PATH` 권한 조치(`chmod u+rwx`)에는 경로가 붙지 않습니다. 줄 앞의 괄호에 폴더 경로가 나옵니다. lock 공통 문구라 이번 범위(설정 파일 읽기 실패)에서 바꾸지 않았습니다.
