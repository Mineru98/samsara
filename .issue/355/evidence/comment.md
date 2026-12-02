## 작업 요약 (QA cycle 5 Y01)

`~/.issue` 를 쓸 수 없거나, 파일이거나, 링크가 깨진 HOME 에서 `gh_env.py` 가 Python Traceback 과 `PermissionError` 원문을 내던 결함(J01)을 고쳤습니다. 이제 node 와 같은 코드·사유·조치를 담은 `✗ <CODE>: <경로와 사유> — <조치>` 한 줄과 exit 1 로 끝납니다. J11 도 함께 맞췄습니다. python 의 `LOCK_DIR_UNAVAILABLE` 은 node 와 같은 `LOCK_UNSAFE_PATH` 가 됐습니다.
before 전수에서 같은 계열이 node 에도 있다는 것을 찾았습니다. 옛 위치(`~/.issue-plugin`)에만 설정이 있는데 `~/.issue` 를 쓸 수 없으면 `gh-env.mjs` 전 명령과 `issue-start base --default` 가 Node 스택을 냈습니다. 공통 모듈(`tools/shared/issue-settings.mjs`)을 고치고 사본은 빌드로 다시 만들었습니다. 새 코드 `SETTINGS_UNWRITABLE` 은 규칙 문서 설정 표에 더했습니다.

## 변경 전후

재현은 최신 main `31f317f` 와 이 브랜치 최종 코드 `a1a0b40`(코드 트리는 `c1382a7` 과 같음)에서 같은 스크립트로 돌렸습니다. HOME 은 매번 `mktemp -d` 임시 폴더이고, 가짜 gh·herdr 를 PATH 앞에 두었습니다.

| 재현 | 전 (main `31f317f`) | 후 (`a1a0b40`) |
| --- | --- | --- |
| c5c.sh NEW py 행(`~/.issue` 500, locks 있음) `detect`·`status`·`config set terminals bash`·`login` | 4개 명령 모두 `Traceback줄=1`, 마지막 줄 `PermissionError: [Errno 13] … .settings.json.<pid>.tmp`, exit 1 | 4개 명령 모두 `Traceback줄=0`, exit 1, 첫 줄 `✗ LOCK_UNSAFE_PATH: global-user-settings (<HOME>/.issue): 권한이 없어 lock 을 만들거나 읽을 수 없다 — 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다`. node 와 exit·줄이 같다 |
| scenario-63 (`~/.issue` 500) | `Traceback` 3줄 | 0줄. python·node 6행이 같은 한 줄이다 |
| 전수 `py-sweep.sh`: HOME 20상태 × `detect`·`status`·`login`·`config set`·`config get`·`plan`·`install` × node·python (280행) | 스택·Traceback·PermissionError·OSError 가 있는 행: python 64, node 33. 같은 입력에서 node·python 의 exit·코드·첫 줄이 다른 쌍 101/140 | 0, 0. 다른 쌍 0/140. 모든 exit 는 0·1 |
| 같은 20상태 × `issue-start base --default main` | 스택 4행(옛 위치 이관 + `~/.issue` 500·HOME 500, lock 파일 자리 디렉터리) | 0행 |
| 옛 위치에만 설정 + `~/.issue` 500 → `gh_env.py detect` / `gh-env.mjs detect` | Traceback / `node:fs:621` 스택 | 둘 다 `✗ SETTINGS_UNWRITABLE: <HOME>/.issue — 쓰지 못했다(쓰기 권한이 없다). 폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다` |
| scenario-61 py 행 | `D-ro ghenv.py detect` 스택 1행. 나머지 py 행은 `LOCK_DIR_UNAVAILABLE` | 스택 0행. `LOCK_UNSAFE_PATH`(파일·500·locks 500·locks 루프), `SETTINGS_SYMLINK_LOOP`(링크 루프) |
| 19-nonwritable-locks | 스택 0행(이 스크립트는 node 만 돌린다. py 행이 없다) | 스택 0행 |
| c4d.sh (3구현 인자 검증·쓰기 범위, 72개 명령) | - | before 와 after 의 exit·설정 파일 생성 여부 차이 0 |

전수에 쓴 20개 HOME 상태는 다음과 같습니다. 기준에 적힌 7개는 `~/.issue` 일반 파일, `~/.issue` 500(locks 있음·없음), `locks` 500, `~/.issue` 링크 루프, `settings.json` 링크 루프, 옛 위치 + `~/.issue` 500 입니다. 여기에 13개를 더했습니다: `~/.issue` 000, `settings.json` 000, `settings.json` 디렉터리, `locks` 일반 파일, `locks` 링크 루프, 옛 위치 + `~/.issue` 파일·HOME 500·옛 파일 000·`~/.issue` 대상 없는 링크·`~/.issue` 링크 루프, lock 파일 000·symlink·디렉터리.

원본: [qa6/](https://github.com/Mineru98/samsara/tree/main/.issue/355/evidence/qa6) 의 `before-sweep.tsv`·`after-sweep.tsv`(전수표), `before/`·`after/`(QA 스크립트 출력), `qa/`(cycle 5 QA 스크립트 적응본으로 경로·SHA 만 바꿨다), `py-sweep.sh`·`compare.py`·`compare-c4d.py`(다시 돌리는 도구).

### 호출부 전수 (기준 ④)

`gh_env.py` 의 `open(`·`mkdir`·`os.replace`·`os.link`·`copyfile`·`read_text`·`unlink`·`iterdir`·`os.access` 호출부 24곳의 처리와 확인한 상태는 [callsites.md](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/callsites.md) 에 표로 남겼습니다. 경로 오류는 모두 `LOCK_UNSAFE_PATH`·`SETTINGS_UNREADABLE`·`SETTINGS_UNWRITABLE`·`SETTINGS_SYMLINK_LOOP` 한 줄로 바뀝니다. 경로 문제가 아닌 오류(ENOSPC 등)는 node 와 같이 그대로 던집니다. 처리를 바꾸지 않은 곳은 `/proc`·`/etc/os-release` 를 읽는 감지 코드뿐입니다.

## 변경 파일

- `skills/gh-setup/scripts/gh_env.py` 는 node 와 같은 사유·조치 표를 갖습니다. lock 폴더 오류는 `issue-lock.mjs lockPathError` 와 같게, 설정 폴더 rwx 는 `assertUsable` 과 같게 lock 을 잡기 전에 봅니다. lock 파일 읽기는 `readRecord` 와 같게 symlink 를 따라가지 않습니다. 설정 읽기·쓰기·이관 오류는 한 줄로 바꿉니다.
- `tools/shared/issue-settings.mjs` 의 `copySettingsIfAbsent` 는 쓰기 오류를 `SETTINGS_UNWRITABLE` 로 바꿉니다(대상 없는 링크·링크 루프 포함). 사본 7개는 빌드로 다시 만들었습니다.
- `tools/shared/issue-lock.mjs` 의 `readRecord` 는 lock 파일 자리의 디렉터리(EISDIR)를 `LOCK_UNSAFE_PATH` 로 알립니다. 리뷰 1회차에서 찾았습니다.
- `skills/gh-setup/scripts/gh-env.test.mjs` 는 #312 테스트의 기대 코드를 `LOCK_UNSAFE_PATH` 로 바꿨습니다. 6개 상태 × node·python × `detect`·`config set` 에서 정확한 한 줄·exit 1·임시 파일 없음을 확인하는 테스트도 더했습니다(root 가 아닌 uid). 고치기 전 코드에서는 이 두 테스트가 실패합니다.
- `docs/architecture/0.4.0/19-error-code-map.md` 설정 표에 `SETTINGS_UNWRITABLE` 행을 더했고, `LOCK_UNSAFE_PATH` 사유 목록에 lock 파일 자리의 디렉터리를 더했습니다.
- `README.md` 플랫폼 표는 `node scripts/platform-table.mjs` 로 다시 만들었습니다.

## 검증

- `node --test $(git ls-files '*.test.mjs')` (TMPDIR 저장소 밖) 1123건 중 1111 통과, 실패 0, skip 12(wt 없음 10, pwsh 없음 2).
- `sh scripts/check-shared.sh` 74개 사본 일치, `node scripts/build-phase-capability-bundle.mjs --check` 통과, `node scripts/platform-table.mjs --check` 통과.
- 코드 리뷰(별도 서브에이전트, ocr delegate) 2회. 1회차(`7859463`)는 medium 2, low 3 이었습니다. medium 은 node 의 대상 없는 `~/.issue` 링크 이관 스택과 lock 파일 자리 디렉터리 Traceback 입니다. 사용자 지시대로 medium 을 고치고, 같은 원인의 low 1건과 테스트 보강(low)도 함께 고쳤습니다. 2회차(`c1382a7`)는 지적 0건입니다. README 커밋 뒤 코드 트리가 같아 같은 결과를 HEAD 기준으로 다시 기록했습니다. [qa6/review-1.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/review-1.json), [qa6/review-2.json](https://github.com/Mineru98/samsara/blob/main/.issue/355/evidence/qa6/review-2.json)
- 자동화 출력 계약(KEY=VALUE 줄, `--json`)은 바꾸지 않았습니다. 오류 줄은 모두 stderr 입니다.
- 독립 QA(fe-qa) cycle 6 재검증은 오케스트레이터 몫이라 이 작업에서 체크하지 않았습니다.

## 남은 이슈

- `~/.issue` 에 x 권한만 없으면(예: 600) node·python 모두 `SETTINGS_UNREADABLE … — 파일을 고치거나 지운 뒤` 를 냅니다. 실제 원인은 폴더 권한이라 조치 문구가 어긋납니다. 두 구현이 같고 스택은 없습니다(리뷰 1회차 low, 이번에 고치지 않음).
- `settings.json` 이 대상 없는 symlink 면 node·python 모두 exit 0 으로 옛 위치 설정을 옮기지 않습니다. 이번 변경 전부터 같은 동작입니다(리뷰 2회차 관찰).
- python 의 lock 파일 읽기가 이제 node 처럼 symlink 를 따라가지 않습니다. lock 파일이 symlink 면 `LOCK_UNSAFE_PATH: symlink (…)` 로 멈춥니다. 전에는 링크를 따라가 대상 내용으로 소유자를 판정했습니다.
- Windows 에서 python 이 lock 파일 자리의 디렉터리를 EISDIR 대신 권한 오류로 볼 수 있습니다. 확인하지 못했습니다.
- `issue-start base --default` 의 일부 상태(설정 읽기 실패)는 이번 변경 전과 같이 exit 7 과 `· 설정 파일을 읽지 못했다(<코드>)` 진단을 냅니다. 스택은 없습니다.
