# gh_env.py 파일 시스템 호출부 전수 (Y01 기준 ④)

명령: `grep -nE "open\(|\.mkdir\(|os\.replace|os\.link|copyfile|read_text|\.unlink\(|iterdir|os\.utime|os\.chmod|os\.access" skills/gh-setup/scripts/gh_env.py` (최종 코드)

| 줄 | 호출 | 함수 | OSError 처리 | 확인한 HOME 상태 |
| --- | --- | --- | --- | --- |
| 146 | `path.read_text` | `_parse_settings` | ELOOP → `SETTINGS_SYMLINK_LOOP`, 그 밖 → `SETTINGS_UNREADABLE` 한 줄 | settings-000, settings-dir, legacy-000 |
| 210 | `path.parent.mkdir` | `_write_atomic` | try 안. `_settings_unwritable` → `SETTINGS_UNWRITABLE`(경로 오류) 또는 다시 던짐 | lock 검사가 먼저 막아 sweep 에서는 닿지 않는다 |
| 211 | `open(tmp, "x")` | `_write_atomic` | 같음 | J01 원래 지점. 이제 `_acquire_lock` 의 `~/.issue` rwx 검사가 먼저 `LOCK_UNSAFE_PATH` 로 멈춘다(issue-500-locks) |
| 216 | `os.chmod(tmp, …)` | `_write_atomic` | 같음 | - |
| 217 | `os.replace(tmp, path)` | `_write_atomic` | 같음 | - |
| 220 | `tmp.unlink()` | `_write_atomic` 정리 | `os.path.lexists` 로 있을 때만 지운다 | - |
| 235 | `SETTINGS_DIR.mkdir` | `migrate_settings` | try 안. FileExistsError(filename2 없음)·OSError → `SETTINGS_UNWRITABLE`(막힌 폴더가 대상 없는 symlink 면 그 사유, 링크 루프면 `SETTINGS_SYMLINK_LOOP`) | legacy-issue-file, legacy-home-500, legacy-issue-dangling, legacy-issue-loop |
| 236 | `shutil.copyfile` | `migrate_settings` | 같음 | legacy-issue-500 |
| 237 | `os.link(tmp, SETTINGS_PATH)` | `migrate_settings` | EEXIST(filename2 있음) → 다른 프로세스가 먼저 옮김(기존 동작 False). 그 밖 → `SETTINGS_UNWRITABLE` | - |
| 246 | `tmp.unlink()` | `migrate_settings` 정리 | `os.path.lexists` 로 있을 때만 지운다(폴더가 파일·권한 없음이면 지우지 않는다) | legacy-issue-file |
| 296 | `LOCK_PATH.unlink()` | `settings_lock` 해제 | 자기 lock 을 읽은 직후라 경로 오류가 나지 않는다. 기존 그대로 | - |
| 317 | `LOCK_PATH.parent.mkdir` | `_acquire_lock` | `_lock_path_error` → `LOCK_UNSAFE_PATH`(loop·not-directory·permission·read-only), 아니면 다시 던짐 | issue-file, issue-500-nolocks, issue-000, locks-file, locks-loop |
| 322 | `os.access(~/.issue, locks)` | `_acquire_lock` | rwx 아니면 `LOCK_UNSAFE_PATH` permission(읽기 전용 FS 면 read-only) | issue-500-locks, locks-500 |
| 325 | `os.open(temp, O_EXCL)` | `_acquire_lock` | `_lock_path_error` | - |
| 328 | `os.fdopen` | `_acquire_lock` | 열린 fd 쓰기. 경로 오류 아님 | - |
| 335·336 | `os.utime`·`os.link(temp, LOCK_PATH)` | `_acquire_lock` | EEXIST 는 대기. 폴더 rwx 를 먼저 확인했다 | lockfile-000, lockfile-symlink(아래 418 로 이어짐) |
| 368 | `temp.unlink()` | `_acquire_lock` 정리 | 기존 그대로 | - |
| 418·419 | `os.open(O_NOFOLLOW)`·`os.fdopen` | `_read_lock` | ENOENT → 없음, ELOOP → `LOCK_UNSAFE_PATH: symlink (…)`, EACCES·EPERM → `LOCK_UNSAFE_PATH: file (…)` file-permission, EISDIR → `LOCK_UNSAFE_PATH: file (…)` directory-file (issue-lock.mjs readRecord 와 같음) | lockfile-000, lockfile-symlink, lockfile-dir |
| 452 | `os.link(temp, claim)` | `_reclaim` | EEXIST 는 대기. 폴더 rwx 를 먼저 확인했다 | - |
| 480 | `LOCK_PATH.parent.iterdir` | `_remove_leftovers` | 폴더 rwx 를 먼저 확인했다 | - |
| 494 | `Path(path).unlink()` | `_unlink` | FileNotFoundError 만 무시. 폴더 rwx 를 먼저 확인했다 | - |
| 533·534 | `/proc/...read_text` | `_process_start` | 기존 `except (OSError, ValueError, IndexError)` | - |
| 581 | `/proc/version` | `detect_os` | 기존 `except OSError` | - |
| 592 | `/etc/os-release` | `detect_distro` | HOME 상태와 무관한 시스템 파일. 범위 밖(남은 이슈) | - |

node 공통 모듈의 같은 계열: `tools/shared/issue-settings.mjs copySettingsIfAbsent` 의 `prepareTarget`(mkdir·readdir)·`writeTempFile`·`linkSync` 를 `writeFailure` 로 `SETTINGS_UNWRITABLE` 로 바꿨다(대상 없는 symlink·링크 루프 포함). `issue-lock.mjs readRecord` 는 lock 파일 자리의 디렉터리(EISDIR)를 `LOCK_UNSAFE_PATH` directory-file 로 바꿨다. 이 함수를 쓰는 곳은 `gh-env.mjs migrateSettings` 와 `issue-common.mjs adoptLegacySettings`(`readIssueSettings`·`writeIssueSettings` 를 쓰는 모든 issue-* 명령, 전수표의 `issue-start base --default main` 행)다.
