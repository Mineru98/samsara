# gh_env.py 파일 시스템 호출부 전수 (Y01 기준 ④)

명령: `grep -nE "open\(|\.mkdir\(|os\.replace|os\.link|copyfile|read_text|\.unlink\(|iterdir|os\.utime|os\.chmod|os\.access|os\.readlink" skills/gh-setup/scripts/gh_env.py` (최종 코드)

| 줄 | 호출 | 함수 | OSError 처리 | 확인한 HOME 상태 |
| --- | --- | --- | --- | --- |
| 146 | `path.read_text` | `_parse_settings` | `_settings_unreadable` 로 사유를 판정한다. ELOOP → `SETTINGS_SYMLINK_LOOP`. EACCES·EPERM 은 상위 폴더 검색(x) 권한부터 보고, 막힌 폴더가 있으면 그 폴더와 `chmod u+rwx <폴더>`, 없으면 `chmod u+rw <파일>`. EISDIR → 디렉터리를 옮기거나 지운다. ENOTDIR → 막힌 파일을 옮기거나 지운다 | settings-000, settings-dir, legacy-000, issue-600, issue-link-600, settings-link-600 |
| 161 | `os.stat` | `_check_settings_path` | 새 위치와 옛 위치 둘 다 본다. ELOOP·EACCES·EPERM 이면 위와 같은 판정으로 멈춘다(`exists()` 가 '없음' 으로 보고 지나가지 않게) | issue-600, legacy-plugin-600 |
| 194·198 | `os.access(X_OK)`·`os.readlink` | `_unsearchable_folder` | 판정용 조회. 커널처럼 루트부터 내려가며 symlink 는 대상으로 이어 간다(40단계 넘으면 판정 안 함) | issue-link-600, settings-link-600 |
| 248 | `path.parent.mkdir` | `_write_atomic` | try 안. `_settings_unwritable` → `SETTINGS_UNWRITABLE`(경로 오류) 또는 다시 던짐 | lock 검사가 먼저 막아 sweep 에서는 닿지 않는다 |
| 249 | `open(tmp, "x")` | `_write_atomic` | 같음 | J01 원래 지점. 이제 `_acquire_lock` 의 `~/.issue` rwx 검사가 먼저 `LOCK_UNSAFE_PATH` 로 멈춘다(issue-500-locks) |
| 254 | `os.chmod(tmp, …)` | `_write_atomic` | 같음 | - |
| 255 | `os.replace(tmp, path)` | `_write_atomic` | 같음 | - |
| 258 | `tmp.unlink()` | `_write_atomic` 정리 | `os.path.lexists` 로 있을 때만 지운다 | - |
| 276 | `SETTINGS_DIR.mkdir` | `migrate_settings` | try 안. FileExistsError(filename2 없음)·OSError → `SETTINGS_UNWRITABLE`(막힌 폴더가 대상 없는 symlink 면 그 사유, 링크 루프면 `SETTINGS_SYMLINK_LOOP`) | legacy-issue-file, legacy-home-500, legacy-issue-dangling, legacy-issue-loop |
| 277 | `shutil.copyfile` | `migrate_settings` | 같음 | legacy-issue-500 |
| 278 | `os.link(tmp, SETTINGS_PATH)` | `migrate_settings` | EEXIST(filename2 있음) → 다른 프로세스가 먼저 옮김(기존 동작 False). 그 밖 → `SETTINGS_UNWRITABLE` | - |
| 287 | `tmp.unlink()` | `migrate_settings` 정리 | `os.path.lexists` 로 있을 때만 지운다(폴더가 파일·권한 없음이면 지우지 않는다) | legacy-issue-file |
| 337 | `LOCK_PATH.unlink()` | `settings_lock` 해제 | 자기 lock 을 읽은 직후라 경로 오류가 나지 않는다. 기존 그대로 | - |
| 358 | `LOCK_PATH.parent.mkdir` | `_acquire_lock` | `_lock_path_error` → `LOCK_UNSAFE_PATH`(loop·not-directory·permission·read-only), 아니면 다시 던짐 | issue-file, issue-500-nolocks, issue-000, locks-file, locks-loop |
| 363 | `os.access(~/.issue, locks)` | `_acquire_lock` | rwx 아니면 `LOCK_UNSAFE_PATH` permission(읽기 전용 FS 면 read-only) | issue-500-locks, locks-500 |
| 366 | `os.open(temp, O_EXCL)` | `_acquire_lock` | `_lock_path_error` | - |
| 369 | `os.fdopen` | `_acquire_lock` | 열린 fd 쓰기. 경로 오류 아님 | - |
| 376·377 | `os.utime`·`os.link(temp, LOCK_PATH)` | `_acquire_lock` | EEXIST 는 대기. 폴더 rwx 를 먼저 확인했다 | lockfile-000, lockfile-symlink(아래 459 로 이어짐) |
| 409 | `temp.unlink()` | `_acquire_lock` 정리 | 기존 그대로 | - |
| 459·460 | `os.open(O_NOFOLLOW)`·`os.fdopen` | `_read_lock` | ENOENT → 없음, ELOOP → `LOCK_UNSAFE_PATH: symlink (…)`, EACCES·EPERM → `LOCK_UNSAFE_PATH: file (…)` file-permission, EISDIR → `LOCK_UNSAFE_PATH: file (…)` directory-file (issue-lock.mjs readRecord 와 같음) | lockfile-000, lockfile-symlink, lockfile-dir |
| 493 | `os.link(temp, claim)` | `_reclaim` | EEXIST 는 대기. 폴더 rwx 를 먼저 확인했다 | - |
| 521 | `LOCK_PATH.parent.iterdir` | `_remove_leftovers` | 폴더 rwx 를 먼저 확인했다 | - |
| 535 | `Path(path).unlink()` | `_unlink` | FileNotFoundError 만 무시. 폴더 rwx 를 먼저 확인했다 | - |
| 574·575 | `/proc/...read_text` | `_process_start` | 기존 `except (OSError, ValueError, IndexError)` | - |
| 622 | `/proc/version` | `detect_os` | 기존 `except OSError` | - |
| 633 | `/etc/os-release` | `detect_distro` | HOME 상태와 무관한 시스템 파일. 범위 밖(남은 이슈) | - |

node 공통 모듈의 같은 계열: `tools/shared/issue-settings.mjs copySettingsIfAbsent` 의 `prepareTarget`(mkdir·readdir)·`writeTempFile`·`linkSync` 를 `writeFailure` 로 `SETTINGS_UNWRITABLE` 로 바꿨다(대상 없는 symlink·링크 루프 포함). `issue-lock.mjs readRecord` 는 lock 파일 자리의 디렉터리(EISDIR)를 `LOCK_UNSAFE_PATH` directory-file 로 바꿨다. 설정 읽기 실패 사유 판정은 `settingsReadError` 하나로 모았다. 이 판정은 `parseSettingsFile`·`linkTarget`·`settingsFileExists`(옛 위치 확인, `issue-common.mjs readIssueSettings`·`adoptLegacySettings`, `gh-env.mjs migrateSettings`), `issue-recovery.mjs reconcileSettingsUpdate`(issue-start 설정 재조정 exit 7), `issue-observe.mjs` doctor 설정 진단이 쓴다. `copySettingsIfAbsent` 를 쓰는 곳은 `gh-env.mjs migrateSettings` 와 `issue-common.mjs adoptLegacySettings`(`readIssueSettings`·`writeIssueSettings` 를 쓰는 모든 issue-* 명령, 전수표의 `issue-start base --default main` 행)다.
