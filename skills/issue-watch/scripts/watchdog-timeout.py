#!/usr/bin/env python3
import os
import signal
import subprocess
import sys

try:
    child = subprocess.Popen(sys.argv[2:], start_new_session=True)
except FileNotFoundError:
    sys.exit(127)
except PermissionError:
    sys.exit(126)


def stop(signum, _frame):
    try:
        os.killpg(child.pid, signum)
    except ProcessLookupError:
        pass


for sig in (signal.SIGINT, signal.SIGTERM):
    signal.signal(sig, stop)

try:
    code = child.wait(timeout=int(sys.argv[1]))
except subprocess.TimeoutExpired:
    stop(signal.SIGTERM, None)
    try:
        child.wait(timeout=1)
    except subprocess.TimeoutExpired:
        stop(signal.SIGKILL, None)
        child.wait()
    sys.exit(124)

sys.exit(128 - code if code < 0 else code)
