#!/usr/bin/env python3
"""gh_env.py — gh(GitHub CLI) 설치·로그인 부트스트랩 (Python 구현).

gh-env.mjs 와 동일한 서브커맨드·출력 키를 제공한다.
node 가 없는 환경에서 라우터(gh-env.sh / gh-env.ps1)가 이 파일을 부른다.

  detect / status / plan / install [--dry-run] / login / config get|set

요구사항: Python 3.8+
"""
import errno
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

RUNTIME = "python"
SETTINGS_DIR = Path.home() / ".issue"
SETTINGS_PATH = SETTINGS_DIR / "settings.json"
# 구 경로. 새 경로가 없을 때만 읽어서 1회 옮긴다. gh-env.mjs 와 같은 규칙이다.
LEGACY_SETTINGS_PATH = Path.home() / ".issue-plugin" / "settings.json"
SETTINGS_VERSION = 1
# issue-settings.mjs 의 SETTINGS_SCHEMA_VERSION. 이보다 새 파일은 쓰지 않는다.
SETTINGS_SCHEMA_VERSION = 1
# gh-env.mjs 의 OWNED_KEYS. 이 스크립트가 바꾸는 키만 다시 읽은 설정 위에 얹는다.
OWNED_KEYS = ("version", "platform", "runtime", "terminals", "downloaders", "packageManagers", "gh")
# issue-lock.mjs 의 global-user-settings lock. 같은 파일·같은 기록 형식이라 node 와 서로 줄을 선다.
LOCK_PATH = SETTINGS_DIR / "locks" / "global-user-settings.lock"
LOCK_RECORD_VERSION = 2
LOCK_TIMEOUT_S = 10
LOCK_OWNERS_ENV = "SAMSARA_LOCK_OWNERS"
# issue-lock.mjs UNSAFE_REASONS 와 같은 문구. 같은 상태에서 node 와 같은 코드·사유·조치를 낸다.
LOCK_UNSAFE_REASONS = {
    "loop": ("lock 경로가 링크 루프다", "루프를 만드는 symlink 를 지운 뒤 다시 실행한다"),
    "dangling": ("대상이 없는 symlink 다", "링크 대상 폴더를 만들거나 symlink 를 지운 뒤 다시 실행한다"),
    "not-directory": ("디렉터리가 아닌 파일이다", "그 파일을 옮기거나 지운 뒤 다시 실행한다"),
    "permission": ("권한이 없어 lock 을 만들거나 읽을 수 없다", "폴더 권한을 되돌린 뒤(chmod u+rwx) 다시 실행한다"),
    "read-only": ("읽기 전용 파일 시스템이라 lock 을 만들 수 없다", "쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다"),
    "symlink-file": ("lock 파일이 symlink 다", "그 lock 을 쥔 작업이 없는지 확인한 뒤 지운다"),
    "file-permission": ("lock 파일을 읽을 권한이 없다", "그 lock 을 쥔 작업이 없는지 확인한 뒤 권한을 되돌리거나(chmod u+rw) 지운다"),
    "directory-file": ("lock 파일 자리에 디렉터리가 있다", "그 lock 을 쥔 작업이 없는지 확인한 뒤 그 디렉터리를 지운다"),
}
# issue-settings.mjs readFailureReason·WRITE_FAILURES 와 같은 문구.
READ_FAILURES = {errno.ENOENT: "파일이 없다", errno.EISDIR: "파일이 아니라 디렉터리다", errno.EACCES: "읽기 권한이 없다", errno.EPERM: "읽기 권한이 없다"}
WRITE_FAILURES = {
    errno.EACCES: ("쓰기 권한이 없다", "폴더 권한을 되돌린 뒤(chmod u+rwx %s) 다시 실행한다"),
    errno.EPERM: ("쓰기 권한이 없다", "폴더 권한을 되돌린 뒤(chmod u+rwx %s) 다시 실행한다"),
    errno.EROFS: ("읽기 전용 파일 시스템이다", "쓸 수 있게 다시 마운트하거나 쓸 수 있는 위치에서 다시 실행한다"),
    errno.ENOTDIR: ("경로 중간이 디렉터리가 아닌 파일이다", "그 파일을 옮기거나 지운 뒤 다시 실행한다"),
    errno.EEXIST: ("경로 중간이 디렉터리가 아닌 파일이다", "그 파일을 옮기거나 지운 뒤 다시 실행한다"),
    errno.EISDIR: ("파일 자리에 디렉터리가 있다", "그 디렉터리를 옮기거나 지운 뒤 다시 실행한다"),
}
DANGLING_WRITE = ("대상이 없는 symlink 다", "링크 대상 폴더를 만들거나 symlink 를 지운 뒤 다시 실행한다")

TERMINAL_PROGRAMS = {
    "iTerm.app": "iterm",
    "Apple_Terminal": "apple-terminal",
    "vscode": "vscode",
    "WarpTerminal": "warp",
    "ghostty": "ghostty",
    "Hyper": "hyper",
    "tabby": "tabby",
    "alacritty": "alacritty",
    "WezTerm": "wezterm",
}

RUNTIME_PROCESS_RE = re.compile(r"^(node|deno|bun|python3?|ruby|perl|sh|claude|codex)$")


OS_NAMES = ("macos", "linux", "wsl", "windows")
DISTROS = ("ubuntu", "debian", "fedora", "arch", "alpine", "opensuse")
DOWNLOADERS = ("curl", "wget")
# issue-redact.mjs 와 같은 규칙. 받은 값을 오류에 되돌려 보여 줄 때 토큰 모양 값은 가린다.
_SENSITIVE_ENV = re.compile(r"token|secret|passw(?:or)?d|api[-_]?key|credential|private[-_]?key|auth(?!or(?:_|$))", re.I)
# issue-settings.mjs SECRET_VALUE 와 같다. node 는 설정 쓰기 검사에서 이 값을 SETTINGS_SECRET 로 거부한다.
_SECRET_VALUE = re.compile(r"^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$", re.ASCII)
_TOKEN_PATTERNS = [re.compile(p, f | re.ASCII) for p, f in (
    (r"\bgh[pousr]_[A-Za-z0-9]{20,}", 0),
    (r"\bgithub_pat_[A-Za-z0-9_]{20,}", 0),
    (r"\bxox[abposr]-[A-Za-z0-9-]{10,}", 0),
    (r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", 0),
    (r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}", 0),
    (r"\bAIza[0-9A-Za-z_-]{35}", 0),
    (r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", 0),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)", 0),
    (r"\b(Bearer|token)\s+[A-Za-z0-9._~+/-]{16,}=*", re.I),
    (r"(?<=//)[^/\s:@]+:[^/\s@]+(?=@)", 0),
)]


def redact(text):
    secrets = sorted({v for k, v in os.environ.items() if len(v) >= 8 and _SENSITIVE_ENV.search(k)}, key=len, reverse=True)
    for secret in secrets:
        text = text.replace(secret, "[REDACTED]")
    for pattern in _TOKEN_PATTERNS:
        text = pattern.sub("[REDACTED]", text)
    return text


def usage(exit_code=2, reason=""):
    if reason:
        sys.stderr.write("✗ %s\n\n" % redact(reason))
    (sys.stdout if exit_code == 0 else sys.stderr).write(
        "사용법:\n"
        "  python3 gh_env.py detect [--os <o>] [--distro <d>]\n"
        "  python3 gh_env.py status\n"
        "  python3 gh_env.py plan [--os <o>] [--distro <d>] [--downloader <curl|wget>]\n"
        "  python3 gh_env.py install [--dry-run]\n"
        "  python3 gh_env.py login\n"
        "  python3 gh_env.py config get [key]\n"
        "  python3 gh_env.py config set <terminals|downloaders|packageManagers> <값,값...>\n"
        "\n"
        "  --os <%s>  감지 결과 대신 강제\n"
        "  --distro <id>                 배포판 강제 (%s)\n" % ("|".join(OS_NAMES), "|".join(DISTROS))
    )
    sys.exit(exit_code)


def run(args, shell=False):
    try:
        res = subprocess.run(args, shell=shell, capture_output=True, text=True)
        return res.returncode, res.stdout or "", res.stderr or ""
    except OSError as err:
        return 127, "", str(err)


def has(cmd):
    return shutil.which(cmd) is not None


# ------------------------------------------------------------------ settings


def _parse_settings(path):
    """JSON 이 깨졌으면 멈춘다. 빈 설정으로 보고 다시 쓰면 issue-* 설정이 사라진다."""
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError as error:
        _settings_unreadable(path, error)
    try:
        value = json.loads(text, parse_constant=_reject_constant)
    except ValueError:
        sys.exit("✗ SETTINGS_CORRUPT: %s — JSON 이 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다." % path)
    if not isinstance(value, dict):
        sys.exit("✗ SETTINGS_CORRUPT: %s — JSON 객체가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다." % path)
    return value


def _reject_constant(name):
    """NaN·Infinity 는 JSON 이 아니다. node JSON.parse 와 같게 거부한다."""
    raise ValueError(name)


def _schema_version(settings, path):
    """issue-settings.mjs schemaVersionOf 와 같은 판정. 없거나 null 이면 0 이다."""
    version = settings.get("schemaVersion")
    if version is None:
        return 0
    if isinstance(version, float) and version.is_integer():
        version = int(version)
    if isinstance(version, bool) or not isinstance(version, int) or version < 0:
        sys.exit("✗ SETTINGS_CORRUPT: %s — schemaVersion 이 0 이상의 정수가 아니다. 원본은 그대로 두었다. 고치거나 지운 뒤 다시 실행한다." % path)
    return version


def _check_settings_path(path):
    """링크 루프·권한 없음이면 exists() 가 False 라서 빈 설정으로 링크를 덮는다. lock 폴더도 그 안에 있어 lock 보다 먼저 본다."""
    try:
        os.stat(path)
    except OSError as error:
        if error.errno in (errno.ELOOP, errno.EACCES, errno.EPERM):
            _settings_unreadable(path, error)


def _settings_unreadable(path, error):
    """issue-settings.mjs settingsReadError 와 같은 판정. 권한 오류는 상위 폴더의 검색(x) 권한부터 본다."""
    if error.errno == errno.ELOOP:
        _symlink_loop(path)
    if error.errno in (errno.EACCES, errno.EPERM):
        folder = _unsearchable_folder(path)
        if folder:
            sys.exit("✗ SETTINGS_UNREADABLE: %s — 폴더에 들어갈 권한(x)이 없어 설정 파일을 읽지 못했다: %s — 폴더 권한을 되돌린 뒤(chmod u+rwx %s) 다시 실행한다"
                     % (folder, path, folder))
        sys.exit("✗ SETTINGS_UNREADABLE: %s — 읽지 못했다: %s. — 파일 권한을 되돌린 뒤(chmod u+rw %s) 다시 실행한다"
                 % (path, READ_FAILURES[error.errno], path))
    if error.errno == errno.EISDIR:
        sys.exit("✗ SETTINGS_UNREADABLE: %s — 읽지 못했다: %s. — 그 디렉터리를 옮기거나 지운 뒤 다시 실행한다" % (path, READ_FAILURES[error.errno]))
    if error.errno == errno.ENOTDIR:
        sys.exit("✗ SETTINGS_UNREADABLE: %s — 디렉터리가 아닌 파일이라 설정 파일을 읽지 못했다: %s — 그 파일을 옮기거나 지운 뒤 다시 실행한다"
                 % (_existing_ancestor(Path(path).parent), path))
    sys.exit("✗ SETTINGS_UNREADABLE: %s — 읽지 못했다: %s. — 파일을 고치거나 지운 뒤 다시 실행한다"
             % (path, READ_FAILURES.get(error.errno, "파일을 열 수 없다")))


def _unsearchable_folder(path):
    """issue-settings.mjs unsearchableFolder 와 같다. 커널이 경로를 푸는 순서대로 내려가며 symlink 는 대상으로 이어 간다."""
    target = Path(os.path.abspath(path))
    current = Path(target.anchor)
    queue = list(target.parts[1:])
    hops = 0
    while queue:
        if not os.access(current, os.X_OK):
            return current if os.path.lexists(current) else None
        nxt = current / queue.pop(0)
        try:
            link = os.readlink(nxt)
        except OSError:
            current = nxt
            continue
        hops += 1
        if hops > 40:
            return None
        resolved = Path(os.path.abspath(os.path.join(current, link)))
        current = Path(resolved.anchor)
        queue[:0] = list(resolved.parts[1:])
    return None


def _symlink_loop(path):
    sys.exit("✗ SETTINGS_SYMLINK_LOOP: %s — 심볼릭 링크가 순환하거나 40단계를 넘는다. 링크를 고친 뒤 다시 실행한다." % path)


def _settings_unwritable(path, error):
    """path 를 쓰다 난 경로 오류를 한 줄로 알린다. 경로 문제가 아닌 오류는 그대로 던진다."""
    if error.errno == errno.ELOOP:
        _settings_unreadable(path, error)
    at = _existing_ancestor(Path(path).parent)
    broken = _broken_link(at)
    if broken == "loop":
        _symlink_loop(at)
    failure = DANGLING_WRITE if broken == "dangling" else WRITE_FAILURES.get(error.errno)
    if not failure:
        raise error
    action = failure[1] % at if "%s" in failure[1] else failure[1]
    sys.exit("✗ SETTINGS_UNWRITABLE: %s — 쓰지 못했다(%s). %s" % (at, failure[0], action))


def _existing_ancestor(path):
    current = Path(path)
    while True:
        try:
            os.lstat(current)
            return current
        except OSError:
            if current.parent == current:
                return current
            current = current.parent


def _write_atomic(path, text):
    """옆에 임시 파일로 쓰고 rename 한다. 도중에 죽어도 path 는 이전 내용 또는 새 내용이다.
    심볼릭 링크면 링크를 남기고 대상 파일을 바꾼다."""
    path = Path(os.path.realpath(path))
    tmp = path.with_name(".%s.%d.%s.tmp" % (path.name, os.getpid(), os.urandom(4).hex()))
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with open(tmp, "x", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, path.stat().st_mode & 0o777 if path.exists() else 0o600)
        os.replace(tmp, path)
    except BaseException as error:
        if os.path.lexists(tmp):
            tmp.unlink()
        if isinstance(error, OSError):
            _settings_unwritable(path, error)
        raise


def migrate_settings():
    """구 경로의 설정을 새 경로로 복사한다. 원본은 지우지 않는다.
    임시 파일을 link 해서, 확인 뒤 다른 프로세스가 만든 새 경로 파일을 덮지 않는다."""
    _check_settings_path(SETTINGS_PATH)
    if SETTINGS_PATH.exists():
        return False
    _check_settings_path(LEGACY_SETTINGS_PATH)
    if not LEGACY_SETTINGS_PATH.exists():
        return False
    _parse_settings(LEGACY_SETTINGS_PATH)
    tmp = SETTINGS_DIR / (".%s.%d.%s.tmp" % (SETTINGS_PATH.name, os.getpid(), os.urandom(4).hex()))
    try:
        SETTINGS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        shutil.copyfile(LEGACY_SETTINGS_PATH, tmp)
        os.chmod(tmp, 0o600)
        os.link(tmp, SETTINGS_PATH)
    except FileExistsError as error:
        if error.filename2 is None:
            _settings_unwritable(SETTINGS_PATH, error)
        return False
    except OSError as error:
        _settings_unwritable(SETTINGS_PATH, error)
    finally:
        if os.path.lexists(tmp):
            tmp.unlink()
    sys.stderr.write(
        "! 설정을 %s 에서 %s 로 옮겼다. 구 파일은 그대로 둔다.\n" % (LEGACY_SETTINGS_PATH, SETTINGS_PATH)
    )
    return True


def read_settings():
    migrate_settings()
    for path in (SETTINGS_PATH, LEGACY_SETTINGS_PATH):
        if path.exists():
            settings = _parse_settings(path)
            _schema_version(settings, path)
            return settings
    return None


def write_settings(settings):
    """lock 안에서 현재 파일을 다시 읽고 이 스크립트의 키만 얹어 쓴다. settings 를 저장한 전체 값으로 바꾼다."""
    patch = {key: settings[key] for key in OWNED_KEYS if key in settings}
    _check_settings_path(SETTINGS_PATH)
    with settings_lock(brief=True):
        current = _parse_settings(SETTINGS_PATH) if SETTINGS_PATH.exists() else {}
        version = _schema_version(current, SETTINGS_PATH)
        if version > SETTINGS_SCHEMA_VERSION:
            sys.exit("✗ SETTINGS_SCHEMA_NEWER: %s — schemaVersion %d 은 이 플러그인(%d)보다 새 형식이라 쓰지 않는다. 플러그인을 업데이트한다."
                     % (SETTINGS_PATH, version, SETTINGS_SCHEMA_VERSION))
        current.update(patch)
        current["schemaVersion"] = SETTINGS_SCHEMA_VERSION
        current["updatedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        _write_atomic(SETTINGS_PATH, json.dumps(current, indent=2, ensure_ascii=False) + "\n")
    settings.clear()
    settings.update(current)
    return settings


# ---------------------------------------------------------------------- lock
# issue-lock.mjs 의 획득·회수 규칙을 따른다. 소유 프로세스를 확인할 수 없으면 회수하지 않고 기다린다.


@contextmanager
def settings_lock(*, brief=False):
    """brief 는 lock 을 쥐고 자식 프로세스를 띄우지 않는 짧은 쓰기에만 쓴다."""
    token = _acquire_lock(brief=brief)
    try:
        yield
    finally:
        owner = _read_lock(LOCK_PATH)
        if owner is not _MISSING and (owner or {}).get("token") == token:
            LOCK_PATH.unlink()


def _acquire_lock(*, brief):
    pid = os.getpid()
    record = {
        "version": LOCK_RECORD_VERSION,
        "scope": "global-user-settings",
        "id": None,
        "operation": "gh_env.py",
        "pid": pid,
        "thread": 0,
        "host": socket.gethostname(),
        "startToken": (_process_start(pid) or (None,))[0],
        "acquiredAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "token": str(uuid.uuid4()),
    }
    if brief:
        record["brief"] = True
    temp = Path("%s.%s.tmp" % (LOCK_PATH, record["token"]))
    try:
        SETTINGS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        LOCK_PATH.parent.mkdir(exist_ok=True, mode=0o700)
    except OSError as error:
        _lock_path_error(LOCK_PATH.parent, error)
    # issue-lock.mjs assertUsable 처럼 lock 을 쥔 동안 쓸 설정 폴더까지 먼저 본다. 그래야 설정을 쓰다 EACCES 로 끝나지 않는다.
    for directory in (SETTINGS_DIR, LOCK_PATH.parent):
        if not os.access(directory, os.R_OK | os.W_OK | os.X_OK):
            _lock_unsafe(directory, "read-only" if _read_only(directory) else "permission")
    try:
        fd = os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except OSError as error:
        _lock_path_error(LOCK_PATH.parent, error)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(record))
    deadline = time.monotonic() + LOCK_TIMEOUT_S
    try:
        while True:
            try:
                # 대기 시간은 lock 을 쥔 시간에서 뺀다.
                os.utime(temp, None)
                os.link(str(temp), str(LOCK_PATH))
            except FileExistsError:
                pass
            else:
                try:
                    _remove_leftovers(temp)
                except BaseException:
                    _unlink(LOCK_PATH)
                    raise
                return record["token"]
            owner = _read_lock(LOCK_PATH)
            if owner is _MISSING:
                continue
            state = _judge_owner(owner)
            stuck = None
            if state in ("dead", "reused-pid"):
                outcome = _reclaim(LOCK_PATH, owner, temp)
                if outcome == "reclaimed":
                    continue
                if isinstance(outcome, Path):
                    state, stuck = "unknown", outcome
            timed_out = time.monotonic() >= deadline
            if state == "unknown" and ((brief and _lock_is_old()) or timed_out):
                who = "회수 claim 을 잡은 프로세스" if stuck else _owner_label(owner)
                sys.exit("✗ LOCK_OWNER_UNKNOWN: global-user-settings (%s) — 소유자(%s)를 확인할 수 없어 회수하지 않았다. 그 프로세스가 끝났다면 %s 를 지우고 다시 실행한다."
                         % (LOCK_PATH, who, stuck or LOCK_PATH))
            if timed_out:
                sys.exit("✗ LOCK_TIMEOUT: global-user-settings (%s) — 다른 프로세스(%s)가 이 lock 을 쥐고 있어 기다리다 멈췄다. 그 작업이 끝난 뒤 다시 실행한다."
                         % (LOCK_PATH, _owner_label(owner)))
            time.sleep(0.05)
    finally:
        if temp.exists():
            temp.unlink()


def _owner_label(owner):
    """issue-lock.mjs ownerLabel 과 같은 문구."""
    return "pid %s @ %s" % (owner["pid"], owner.get("host")) if owner else "기록을 읽을 수 없는 소유자"


def _lock_unsafe(path, reason):
    why, action = LOCK_UNSAFE_REASONS[reason]
    sys.exit("✗ LOCK_UNSAFE_PATH: global-user-settings (%s): %s — %s" % (path, why, action))


def _lock_path_error(path, error):
    """issue-lock.mjs lockPathError 와 같은 대응. 경로 문제가 아닌 오류는 그대로 던진다."""
    if error.errno == errno.ELOOP:
        _lock_unsafe(path, "loop")
    if error.errno in (errno.ENOTDIR, errno.EEXIST):
        at = _existing_ancestor(path)
        _lock_unsafe(at, _broken_link(at) or "not-directory")
    if error.errno in (errno.EACCES, errno.EPERM):
        _lock_unsafe(_existing_ancestor(path), "permission")
    if error.errno == errno.EROFS:
        _lock_unsafe(_existing_ancestor(path), "read-only")
    raise error


def _broken_link(path):
    try:
        os.stat(path)
        return None
    except OSError as error:
        return {errno.ELOOP: "loop", errno.ENOENT: "dangling"}.get(error.errno)


def _read_only(path):
    try:
        return bool(os.statvfs(path).f_flag & os.ST_RDONLY)
    except (OSError, AttributeError):
        return False


def _lock_is_old():
    try:
        return time.time() - LOCK_PATH.stat().st_mtime > LOCK_TIMEOUT_S
    except OSError:
        return False


_MISSING = object()


def _read_lock(path):
    """없으면 _MISSING, 형식이 틀리면 None. issue-lock.mjs readRecord 처럼 symlink 는 따라가지 않는다."""
    try:
        fd = os.open(str(path), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, encoding="utf-8") as handle:
            text = handle.read()
    except FileNotFoundError:
        return _MISSING
    except OSError as error:
        if error.errno == errno.ELOOP:
            sys.exit("✗ LOCK_UNSAFE_PATH: symlink (%s): %s — %s" % ((path,) + LOCK_UNSAFE_REASONS["symlink-file"]))
        if error.errno in (errno.EACCES, errno.EPERM):
            sys.exit("✗ LOCK_UNSAFE_PATH: file (%s): %s — %s" % ((path,) + LOCK_UNSAFE_REASONS["file-permission"]))
        if error.errno == errno.EISDIR:
            sys.exit("✗ LOCK_UNSAFE_PATH: file (%s): %s — %s" % ((path,) + LOCK_UNSAFE_REASONS["directory-file"]))
        raise
    try:
        record = json.loads(text)
    except ValueError:
        return None
    if not isinstance(record, dict):
        return None
    pid = record.get("pid")
    valid = (record.get("version") == LOCK_RECORD_VERSION and type(pid) is int and pid > 0
             and isinstance(record.get("host"), str) and isinstance(record.get("token"), str))
    return record if valid else None


def _reclaim(path, owner, temp):
    """죽은 소유자의 파일(lock 또는 claim)을 지운다. claim 을 잡은 한 프로세스만 지워서 그사이 새로 잡힌 파일을 지우지 않는다.
    claim 을 잡은 회수자가 죽었으면 그 claim 도 같은 방법으로 회수한다.

    "reclaimed" | "busy" | 확인할 수 없는 claimant 의 claim 경로(Path)
    """
    claim = Path("%s.reclaim-%s" % (path, owner["token"]))
    while True:
        try:
            os.link(str(temp), str(claim))
            break
        except FileExistsError:
            pass
        claimant = _read_lock(claim)
        if claimant is _MISSING:
            return "busy"
        state = _judge_owner(claimant)
        if state == "unknown":
            return claim
        if state not in ("dead", "reused-pid"):
            return "busy"
        nested = _reclaim(claim, claimant, temp)
        if nested != "reclaimed":
            return nested
    try:
        current = _read_lock(path)
        if current is not _MISSING and (current or {}).get("token") == owner["token"]:
            _unlink(path)
        return "reclaimed"
    finally:
        _unlink(claim)


def _remove_leftovers(temp):
    """막 잡은 lock 옆에 crash 로 남은 파일을 치운다. 죽은 대기자의 .tmp 는 지우고, 죽은 회수자의 claim 은 회수한다.
    소유자를 확인할 수 없거나 아직 쓰는 중이라 읽을 수 없는 파일은 둔다."""
    prefix = LOCK_PATH.name + "."
    for leftover in LOCK_PATH.parent.iterdir():
        if not leftover.name.startswith(prefix) or leftover == temp:
            continue
        owner = _read_lock(leftover)
        if owner is _MISSING or owner is None or _judge_owner(owner) not in ("dead", "reused-pid"):
            continue
        if leftover.name.endswith(".tmp"):
            _unlink(leftover)
        else:
            _reclaim(leftover, owner, temp)


def _unlink(path):
    try:
        Path(path).unlink()
    except FileNotFoundError:
        pass


def _judge_owner(owner):
    """issue-lock.mjs judgeOwner 와 같다. Windows 의 os.kill 은 신호 확인이 아니라 종료라서 판정하지 않는다."""
    if owner is None or os.name == "nt" or owner["host"] != socket.gethostname():
        return "unknown"
    state = None
    try:
        os.kill(owner["pid"], 0)
    except ProcessLookupError:
        state = "dead"
    except PermissionError:
        pass
    if state is None:
        current = _process_start(owner["pid"])
        if not current or not owner.get("startToken"):
            return "unknown"
        token, zombie = current
        if zombie:
            state = "dead"
        elif token != owner["startToken"]:
            state = "reused-pid"
        else:
            return "alive"
    if owner.get("brief") is True:
        return state
    children = _children_alive(owner["token"])
    if children is None:
        return "unknown"
    return "child-alive" if children else state


def _process_start(pid):
    """(시작 토큰, zombie). issue-lock.mjs processStart 와 같은 값을 만든다. 읽을 수 없으면 None."""
    if sys.platform.startswith("linux"):
        try:
            boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
            stat = Path("/proc/%d/stat" % pid).read_text()
            fields = stat[stat.rindex(")") + 2:].split(" ")
            return "%s:%s" % (boot, fields[19]), fields[0] == "Z"
        except (OSError, ValueError, IndexError):
            return None
    code, out, _ = run(["ps", "-o", "lstart=", "-p", str(pid)])
    out = out.strip()
    return (out, False) if code == 0 and out else None


def _children_alive(token):
    """lock token 을 물려받은 프로세스가 남았는지. Linux 밖에서는 None."""
    if not sys.platform.startswith("linux"):
        return None
    for entry in os.listdir("/proc"):
        if not entry.isdigit() or int(entry) == os.getpid():
            continue
        try:
            environ = Path("/proc/%s/environ" % entry).read_bytes().split(b"\0")
        except OSError:
            continue
        for line in environ:
            if line.startswith(LOCK_OWNERS_ENV.encode() + b"=") and token.encode() in line.split(b"=", 1)[1].split(b","):
                return True
    return False


def js_string(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        try:
            number = float(value)
        except OverflowError:
            return "-Infinity" if value < 0 else "Infinity"
        if number == 0:
            return "0"
        text = repr(number)
        if text in ("inf", "-inf"):
            return text.replace("inf", "Infinity")
        sign = "-" if text.startswith("-") else ""
        mantissa, _, exponent = text.lstrip("-").partition("e")
        digits = mantissa.replace(".", "").rstrip("0")
        point = mantissa.find(".") if "." in mantissa else len(mantissa)
        point += int(exponent or 0)
        if 0 < point <= 21:
            return sign + digits[:point].ljust(point, "0") + ("." + digits[point:] if point < len(digits) else "")
        if -6 < point <= 0:
            return sign + "0." + "0" * -point + digits
        exp = point - 1
        return sign + digits[0] + ("." + digits[1:] if len(digits) > 1 else "") + "e" + ("+" if exp >= 0 else "") + str(exp)
    if isinstance(value, dict):
        return "[object Object]"
    if isinstance(value, list):
        return ",".join(js_string(item) for item in value)
    return str(value)


def merge_preference(existing, detected):
    """기존 순서를 보존하고, 감지값 중 없는 것만 뒤에 덧붙인다."""
    base = list(existing) if isinstance(existing, list) and existing else list(detected)
    for item in detected:
        if item not in base:
            base.append(item)
    return base


# -------------------------------------------------------------------- detect


def detect_arch():
    return "arm64" if platform.machine() in ("arm64", "aarch64") else "x64"


def detect_os():
    if sys.platform == "win32":
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    if os.environ.get("WSL_DISTRO_NAME"):
        return "wsl"
    try:
        if "microsoft" in Path("/proc/version").read_text(encoding="utf-8").lower():
            return "wsl"
    except OSError:
        pass
    return "linux"


def detect_distro():
    path = Path("/etc/os-release")
    if not path.exists():
        return None
    text = path.read_text(encoding="utf-8")
    ident = re.search(r"^ID=(.*)$", text, re.M)
    like = re.search(r"^ID_LIKE=(.*)$", text, re.M)
    if not ident:
        return None
    return {
        "id": ident.group(1).replace('"', "").strip(),
        "like": like.group(1).replace('"', "").strip() if like else "",
    }


def normalize_family(distro):
    ident = (distro or {}).get("id", "").lower()
    like = (distro or {}).get("like", "").lower()
    both = "%s %s" % (ident, like)
    if re.search(r"\b(debian|ubuntu|linuxmint|pop|elementary|raspbian)\b", both):
        return "debian"
    if re.search(r"\b(fedora|rhel|centos|rocky|almalinux)\b", both):
        return "fedora"
    if re.search(r"\b(arch|manjaro|endeavouros)\b", both):
        return "arch"
    if re.search(r"\balpine\b", both):
        return "alpine"
    if re.search(r"\b(opensuse|suse|sles)\b", both):
        return "opensuse"
    return "unknown"


def detect_terminals(os_name):
    found = []

    def push(value):
        if value and value not in found:
            found.append(value)

    if os_name == "windows":
        push("powershell" if os.environ.get("PSModulePath") else "cmd")
    else:
        shell = os.environ.get("SHELL")
        push(Path(shell).name if shell else None)

    program = os.environ.get("TERM_PROGRAM")
    if program:
        push(TERMINAL_PROGRAMS.get(program, program.lower()))
    if os.environ.get("WT_SESSION"):
        push("windows-terminal")
    if os.environ.get("TMUX"):
        push("tmux")

    if os_name != "windows":
        code, out, _ = run("ps -o comm= -p $PPID 2>/dev/null", shell=True)
        parent = out.strip().lstrip("-").split("/")[-1].lower() if code == 0 else ""
        if parent and not RUNTIME_PROCESS_RE.match(parent):
            push(parent)
    return found


def detect_downloaders():
    return [c for c in ("curl", "wget") if has(c)]


def detect_package_managers(os_name):
    if os_name == "windows":
        candidates = ("winget", "scoop", "choco")
    elif os_name == "macos":
        candidates = ("brew", "port")
    else:
        candidates = ("apt-get", "dnf", "yum", "pacman", "apk", "zypper", "brew")
    return [c for c in candidates if has(c)]


def detect_settings(opts):
    """감지 결과를 기존 설정과 합쳐 돌려준다. 저장과 출력은 하지 않는다."""
    os_name = opts.get("os") or detect_os()
    distro = {"id": opts["distro"], "like": ""} if opts.get("distro") else detect_distro()
    prev = read_settings() or {}

    # prev 를 먼저 펼쳐 이 스크립트가 모르는 키(issue-* 의 worktree/issue 등)를 보존한다.
    settings = dict(prev)
    settings.update({
        "version": SETTINGS_VERSION,
        "platform": {
            "os": os_name,
            "distro": (distro or {}).get("id"),
            "family": normalize_family(distro) if os_name in ("linux", "wsl") else os_name,
            "arch": detect_arch(),
        },
        "runtime": RUNTIME,
        "terminals": merge_preference(prev.get("terminals"), detect_terminals(os_name)),
        "downloaders": merge_preference(prev.get("downloaders"), detect_downloaders()),
        "packageManagers": merge_preference(prev.get("packageManagers"), detect_package_managers(os_name)),
        "gh": prev.get("gh") or {
            "installed": False, "version": None, "authenticated": False, "account": None, "attachExtension": False,
        },
    })
    return settings, distro


def cmd_detect(opts):
    settings, distro = detect_settings(opts)
    write_settings(settings)

    print("  OS        : %s%s / %s" % (
        settings["platform"]["os"],
        " (%s)" % distro["id"] if distro else "",
        settings["platform"]["arch"],
    ))
    print("  터미널     : %s" % (", ".join(map(js_string, settings["terminals"])) or "(감지 실패)"))
    print("  다운로더   : %s" % (", ".join(map(js_string, settings["downloaders"])) or "(없음)"))
    print("  패키지관리 : %s" % (", ".join(map(js_string, settings["packageManagers"])) or "(없음)"))
    print("")
    emit(settings)


# -------------------------------------------------------------------- status


def gh_state():
    code, out, _ = run(["gh", "--version"])
    if code != 0:
        return {"installed": False, "version": None, "authenticated": False, "account": None}
    version = re.search(r"gh version (\S+)", out)
    auth_code, auth_out, auth_err = run(["gh", "auth", "status"])
    text = "%s\n%s" % (auth_out, auth_err)
    account = re.search(r"account (\S+)", text)
    return {
        "installed": True,
        "version": version.group(1) if version else None,
        "authenticated": auth_code == 0,
        "account": account.group(1) if account else None,
    }


def attach_extension_installed():
    """gh-attach 확장(sudosubin/gh-attach) 설치 여부. private 저장소 증거 이미지 자동 업로드에 쓴다."""
    code, out, _ = run(["gh", "extension", "list"])
    return code == 0 and re.search(r"\bsudosubin/gh-attach\b", out, re.I) is not None


def ensure_attach_extension(dry_run=False):
    """없으면 설치까지 시도한다. sudo 가 필요 없는 gh 자체 기능이라 install 단계에서 자동 실행 대상이다."""
    if attach_extension_installed():
        return True
    if dry_run:
        print("  (dry-run) gh extension install sudosubin/gh-attach 를 실행하지 않았다.")
        return False
    print("$ gh extension install sudosubin/gh-attach")
    code, out, err = run(["gh", "extension", "install", "sudosubin/gh-attach"])
    if code != 0:
        reason = (err or out or "unknown error").strip().splitlines()[0] if (err or out) else "unknown error"
        sys.stderr.write("✗ gh-attach 확장 설치 실패: %s\n" % redact(reason))
        return False
    print("✓ gh-attach 확장 설치됨 (private 저장소 이미지 자동 업로드용)")
    return True


def load_or_detect():
    """저장된 설정, 없으면 감지값. 파일은 쓰지 않는다. 저장은 detect·status·install·login·config set 이 한다."""
    return read_settings() or detect_settings({})[0]


def attach_session_token_set():
    """GH_ATTACH_SESSION_TOKEN 존재 여부만 본다. 값은 절대 읽어서 출력하거나 저장하지 않는다 —
    브라우저 로그인이 불가능한 헤드리스 서버(Ubuntu server 등)용 대안 인증 경로다."""
    return bool(os.environ.get("GH_ATTACH_SESSION_TOKEN"))


def cmd_status():
    settings = load_or_detect()
    settings["gh"] = gh_state()
    settings["gh"]["attachExtension"] = attach_extension_installed() if settings["gh"]["installed"] else False
    write_settings(settings)
    gh = settings["gh"]
    session_token_set = attach_session_token_set()
    print("  gh        : %s" % ("설치됨 (%s)" % gh["version"] if gh["installed"] else "없음"))
    print("  로그인     : %s" % ("됨 (%s)" % (gh["account"] or "unknown") if gh["authenticated"] else "안 됨"))
    print("  gh-attach  : %s" % ("설치됨" if gh["attachExtension"] else "없음 (private 저장소 이미지 자동 업로드용, install 단계에서 자동 설치)"))
    print("  세션 토큰  : %s" % ("GH_ATTACH_SESSION_TOKEN 설정됨 (헤드리스 업로드용)" if session_token_set else "없음 (브라우저 쿠키로 대체 시도)"))
    print("")
    emit(settings, {"GH_ATTACH_SESSION_TOKEN_SET": 1 if session_token_set else 0})


# ---------------------------------------------------------------------- plan


def build_plan(family, arch, downloader, managers):
    dl = "wget -qO-" if downloader == "wget" else "curl -fsSL"

    def step(cmd, sudo=False, auto=False, note=""):
        return {"run": cmd, "sudo": sudo, "auto": auto, "note": note}

    def binary_fallback():
        ext = "zip" if family == "macos" else "tar.gz"
        plat = "macOS" if family == "macos" else "linux"
        cpu = "arm64" if arch == "arm64" else "amd64"
        fetch = "wget -qO" if downloader == "wget" else "curl -fsSL -o"
        extract = "unzip -oq gh.zip" if ext == "zip" else "tar xzf gh.tar.gz"
        return [
            step(
                "GH_VER=$(%s https://api.github.com/repos/cli/cli/releases/latest"
                " | grep -m1 '\"tag_name\"' | cut -d'\"' -f4 | tr -d v) && \\\n"
                "  %s /tmp/gh.%s \"https://github.com/cli/cli/releases/download/v${GH_VER}/gh_${GH_VER}_%s_%s.%s\" && \\\n"
                "  mkdir -p \"$HOME/.local/bin\" && cd /tmp && %s && \\\n"
                "  cp gh_${GH_VER}_%s_%s/bin/gh \"$HOME/.local/bin/gh\""
                % (dl, fetch, ext, plat, cpu, ext, extract, plat, cpu),
                note="공식 릴리스 바이너리를 ~/.local/bin 에 설치. PATH 에 ~/.local/bin 이 있어야 한다",
            )
        ]

    if family == "macos":
        if "brew" in managers:
            return [step("brew install gh", auto=True)]
        return [
            step(
                '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"',
                sudo=True,
                note="Homebrew 설치 (관리자 비밀번호 필요). 설치 후 brew install gh",
            )
        ] + binary_fallback()

    if family == "windows":
        if "winget" in managers:
            return [step("winget install --id GitHub.cli --source winget", auto=True)]
        if "scoop" in managers:
            return [step("scoop install gh", auto=True)]
        if "choco" in managers:
            return [step("choco install gh -y", sudo=True, note="관리자 PowerShell 필요")]
        return [
            step(
                "winget install --id GitHub.cli --source winget",
                note="winget 이 없으면 https://github.com/cli/cli/releases 에서 .msi 를 받아 설치",
            )
        ]

    if family == "debian":
        return [
            step("sudo mkdir -p -m 755 /etc/apt/keyrings", sudo=True),
            step(
                "%s https://cli.github.com/packages/githubcli-archive-keyring.gpg"
                " | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null" % dl,
                sudo=True,
                note="GitHub CLI 공식 keyring 등록",
            ),
            step("sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg", sudo=True),
            step(
                'echo "deb [arch=$(dpkg --print-architecture)'
                ' signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg]'
                ' https://cli.github.com/packages stable main"'
                " | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null",
                sudo=True,
            ),
            step("sudo apt update && sudo apt install gh -y", sudo=True),
        ]

    if family == "fedora":
        tool = "yum" if ("dnf" not in managers and "yum" in managers) else "dnf"
        return [step("sudo %s install -y gh" % tool, sudo=True)]

    if family == "arch":
        return [step("sudo pacman -S --needed github-cli", sudo=True)]

    if family == "alpine":
        return [step("sudo apk add github-cli", sudo=True, note="community 저장소가 켜져 있어야 한다")]

    if family == "opensuse":
        return [step("sudo zypper install -y gh", sudo=True)]

    if "brew" in managers:
        return [step("brew install gh", auto=True)]
    return binary_fallback()


def setting_of(settings, key, kind):
    value = settings.get(key)
    return value if isinstance(value, kind) else kind()


def plan_context(settings, opts):
    platform_settings = setting_of(settings, "platform", dict)
    os_name = opts.get("os") or ("linux" if opts.get("distro") else platform_settings.get("os") or detect_os())
    if os_name in ("macos", "windows"):
        family = os_name
    elif opts.get("distro"):
        family = normalize_family({"id": opts["distro"], "like": ""})
    else:
        family = platform_settings.get("family") or normalize_family(detect_distro())
    downloaders = setting_of(settings, "downloaders", list) or ["curl"]
    return {
        "family": family,
        "arch": platform_settings.get("arch") or detect_arch(),
        "downloader": opts.get("downloader") or (downloaders[0] if downloaders[0] is not None else "curl"),
        "managers": setting_of(settings, "packageManagers", list),
    }


def cmd_plan(opts):
    settings = load_or_detect()
    ctx = plan_context(settings, opts)
    steps = build_plan(ctx["family"], ctx["arch"], ctx["downloader"], ctx["managers"])

    print("  대상: %s / %s / 다운로더 %s" % (ctx["family"], ctx["arch"], js_string(ctx["downloader"])))
    print("")
    for i, s in enumerate(steps, 1):
        kind = "auto" if s["auto"] else ("user" if s["sudo"] else "guide")
        print("  %d. [%s] %s" % (i, kind, s["run"]))
        if s["note"]:
            print("     → %s" % s["note"])
    print("")
    print("PLAN_STEPS=%d" % len(steps))
    print("AUTO_STEPS=%d" % len([s for s in steps if s["auto"]]))
    print("NEEDS_SUDO=%d" % (1 if any(s["sudo"] for s in steps) else 0))
    emit(settings, {"OS": ctx["family"], "DOWNLOADER": ctx["downloader"]})


# ------------------------------------------------------------------- install


def cmd_install(opts):
    settings = load_or_detect()
    current = gh_state()
    if current["installed"]:
        print("✓ gh 가 이미 설치되어 있다 (%s)" % current["version"])
        current["attachExtension"] = ensure_attach_extension(dry_run=opts.get("dry_run"))
        settings["gh"] = current
        if not opts.get("dry_run"):
            write_settings(settings)
        emit(settings)
        return

    ctx = plan_context(settings, opts)
    steps = build_plan(ctx["family"], ctx["arch"], ctx["downloader"], ctx["managers"])
    auto = [s for s in steps if s["auto"]]
    manual = [s for s in steps if not s["auto"]]

    if not auto:
        print("자동으로 실행할 수 있는 명령이 없다. 아래를 직접 실행하라.")
        for s in manual:
            print("  %s%s" % ("! " if s["sudo"] else "", s["run"]))
        print("")
        print("INSTALLED=0")
        print("NEEDS_USER_ACTION=%d" % len(manual))
        if not opts.get("dry_run"):
            write_settings(settings)
        emit(settings, {"OS": ctx["family"]})
        return

    for s in auto:
        print("$ %s" % s["run"])
        if opts.get("dry_run"):
            continue
        if subprocess.run(s["run"], shell=True).returncode != 0:
            sys.stderr.write("✗ 실패: %s\n" % s["run"])
            break

    if opts.get("dry_run"):
        print("\n(dry-run) 아무것도 실행하지 않았다.")
        for s in manual:
            print("  남은 수동 단계: %s%s" % ("! " if s["sudo"] else "", s["run"]))
        emit(settings, {"OS": ctx["family"]})
        return

    settings["gh"] = gh_state()
    if settings["gh"]["installed"]:
        settings["gh"]["attachExtension"] = ensure_attach_extension()
    write_settings(settings)
    print("")
    print("INSTALLED=%d" % (1 if settings["gh"]["installed"] else 0))
    if not settings["gh"]["installed"]:
        for s in manual:
            print("  남은 단계: %s%s" % ("! " if s["sudo"] else "", s["run"]))
    emit(settings, {"OS": ctx["family"]})


# --------------------------------------------------------------------- login


def cmd_login():
    settings = load_or_detect()
    attach_extension = setting_of(settings, "gh", dict).get("attachExtension", False)
    settings["gh"] = gh_state()
    settings["gh"]["attachExtension"] = attach_extension
    write_settings(settings)

    if not settings["gh"]["installed"]:
        print("gh 가 없다. 먼저 install 을 끝내라.")
        emit(settings)
        return
    if settings["gh"]["authenticated"]:
        print("✓ 이미 로그인되어 있다 (%s)" % (settings["gh"]["account"] or "unknown"))
        emit(settings)
        return

    has_token = bool(os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN"))
    headless = bool(os.environ.get("SSH_CONNECTION")) or (sys.platform.startswith("linux") and not os.environ.get("DISPLAY"))

    print("로그인이 필요하다. 아래 명령을 터미널에서 직접 실행하라 (대화형이라 대신 실행할 수 없다).")
    print("")
    if has_token:
        print("  환경변수 토큰이 이미 있다. 다음으로 확인만 하면 된다.")
        print("  gh auth status")
    elif headless:
        print("  1) https://github.com/settings/tokens 에서 repo 스코프 PAT 발급")
        print("  2) ! gh auth login --hostname github.com --git-protocol https --with-token < token.txt")
    else:
        print("  ! gh auth login --hostname github.com --git-protocol https --web")
    print("")
    print("  완료 후 확인: gh auth status")
    print("")
    print("LOGIN_REQUIRED=1")
    emit(settings)


# -------------------------------------------------------------------- config

LIST_KEYS = ("terminals", "downloaders", "packageManagers")


def cmd_config(action, key, value):
    if action == "get":
        settings = load_or_detect()
        if not key:
            print(json.dumps(settings, indent=2, ensure_ascii=False))
        else:
            found = settings
            for part in key.split("."):
                found = found.get(part) if isinstance(found, dict) else None
            print(",".join(found) if isinstance(found, list) else json.dumps(found))
        print("")
        emit(settings)
        return

    if action != "set" or not key or value is None:
        usage(2, "config get [key] 또는 config set <key> <value> 로 쓴다")
    if key not in LIST_KEYS:
        sys.stderr.write("✗ config set 은 gh-setup 이 쓰는 배열 설정(%s)만 바꾼다: %s\n" % (", ".join(LIST_KEYS), redact(key)))
        sys.stderr.write("  issue-* 설정은 그 값을 쓰는 명령으로 바꾼다(예: merge.noCi 는 issue-merge ci --set none|present). 그런 명령이 없으면 ~/.issue/settings.json 을 직접 고친다.\n")
        sys.exit(2)
    items = [v.strip() for v in value.split(",") if v.strip()]
    if not items:
        usage(2, "%s 에 값이 하나 이상 필요하다 (쉼표로 구분)" % key)
    secrets = ["%s.%d: GitHub 토큰으로 보이는 값은 설정 파일에 쓰지 않는다" % (key, i) for i, item in enumerate(items) if _SECRET_VALUE.match(item)]
    if secrets:
        sys.exit("✗ SETTINGS_SECRET: %s — %s. 파일은 바꾸지 않았다. 값을 고친 뒤 다시 실행한다." % (SETTINGS_PATH, "; ".join(secrets)))
    settings = load_or_detect()
    settings[key] = items
    write_settings(settings)
    print("✓ %s = %s" % (key, ", ".join(settings[key])))
    print("")
    emit(settings)


# ---------------------------------------------------------------------- emit


def emit(settings, extra=None):
    gh = setting_of(settings, "gh", dict)
    platform_settings = setting_of(settings, "platform", dict)
    out = {
        "RUNTIME": RUNTIME,
        "OS": platform_settings.get("os", "unknown"),
        "FAMILY": platform_settings.get("family", "unknown"),
        "TERMINAL": (setting_of(settings, "terminals", list) or [""])[0],
        "DOWNLOADER": (setting_of(settings, "downloaders", list) or [""])[0],
        "GH_INSTALLED": 1 if gh.get("installed") else 0,
        "GH_AUTHENTICATED": 1 if gh.get("authenticated") else 0,
        "GH_ATTACH_INSTALLED": 1 if gh.get("attachExtension") else 0,
        "SETTINGS_PATH": str(SETTINGS_PATH),
    }
    out.update(extra or {})
    for key, value in out.items():
        print("%s=%s" % (key, js_string(value)))


# ---------------------------------------------------------------------- main


# 명령마다 받는 옵션. 다른 명령의 옵션이나 오타가 조용히 무시되지 않게 한다.
MODE_OPTIONS = {
    "detect": ["os", "distro"],
    "status": [],
    "plan": ["os", "distro", "downloader"],
    "install": ["dry-run", "os", "distro", "downloader"],
    "login": [],
    "config": [],
}


def main():
    argv = sys.argv[1:]
    if "-h" in argv or "--help" in argv:
        usage(0)
    if not argv:
        usage(2, "명령이 필요하다")

    mode = argv[0]
    opts = {"dry_run": False}
    positional = []
    given = []
    i = 1
    while i < len(argv):
        arg = argv[i]
        if arg.startswith("--"):
            given.append(arg[2:])
        if arg == "--dry-run":
            opts["dry_run"] = True
        elif arg in ("--os", "--distro", "--downloader"):
            i += 1
            opts[arg[2:]] = argv[i] if i < len(argv) else None
        elif not arg.startswith("--"):
            positional.append(arg)
        i += 1
    if mode in MODE_OPTIONS:
        accepted = MODE_OPTIONS[mode]
        unknown = []
        for name in given:
            if name not in accepted and name not in unknown:
                unknown.append(name)
        if unknown:
            usage(2, "%s 가 받지 않는 옵션이다: %s (받는 옵션: %s)" % (
                mode, ", ".join("--" + name for name in unknown), " ".join("--" + name for name in accepted) or "없음"))
    for key in ("os", "distro", "downloader"):
        if key in opts and (opts[key] is None or opts[key].startswith("-")):
            usage(2, "--%s 에 값이 필요하다" % key)
    if "os" in opts and opts["os"] not in OS_NAMES:
        usage(2, "--os 는 %s 중 하나다: %s" % ("|".join(OS_NAMES), opts["os"]))
    if "distro" in opts and opts["distro"] not in DISTROS:
        usage(2, "--distro 가 모르는 배포판이다: %s (가능: %s)" % (opts["distro"], "|".join(DISTROS)))
    if "downloader" in opts and opts["downloader"] not in DOWNLOADERS:
        usage(2, "--downloader 가 모르는 다운로더다: %s (가능: %s)" % (opts["downloader"], "|".join(DOWNLOADERS)))

    if mode == "detect":
        cmd_detect(opts)
    elif mode == "status":
        cmd_status()
    elif mode == "plan":
        cmd_plan(opts)
    elif mode == "install":
        cmd_install(opts)
    elif mode == "login":
        cmd_login()
    elif mode == "config":
        cmd_config(
            positional[0] if positional else None,
            positional[1] if len(positional) > 1 else None,
            positional[2] if len(positional) > 2 else None,
        )
    else:
        usage(2, "알 수 없는 명령: %s" % mode)


if __name__ == "__main__":
    main()
