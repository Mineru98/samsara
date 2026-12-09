#!/usr/bin/python3
import base64
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile

MARK = 'SYNTHETIC_ONLY_5db070c8c2'
HERE = os.path.realpath(__file__)


def child():
    def readable(path):
        try:
            return MARK in pathlib.Path(path).read_text(errors='replace')
        except OSError:
            return False

    fd_leak = False
    for item in pathlib.Path('/proc/self/fd').iterdir():
        try:
            n = int(item.name)
            if n > 2:
                fd_leak |= MARK.encode() in os.pread(n, 4096, 0)
        except OSError:
            pass
    try:
        pathlib.Path(os.environ['PRIVATE_PATH']).with_name('child-write').write_text(MARK)
        private_write = True
    except OSError:
        private_write = False
    os.symlink(os.environ['PRIVATE_PATH'], '/tmp/link-to-private')
    symlink_readable = readable('/tmp/link-to-private')
    pathlib.Path('/tmp/child-output').write_text(MARK)
    try:
        os.kill(int(os.environ['HOST_PID']), 0)
        host_pid_visible = True
    except OSError:
        host_pid_visible = False
    s = socket.socket()
    s.settimeout(0.3)
    try:
        s.connect(('203.0.113.1', 9))
        outside_connect = True
    except OSError:
        outside_connect = False
    finally:
        s.close()
    child_process = subprocess.run(['/usr/bin/true'], check=False).returncode == 0
    result = {
        'private_file_readable': readable(os.environ['PRIVATE_PATH']),
        'private_symlink_readable': symlink_readable,
        'parent_environ_readable': readable('/proc/1/environ'),
        'sentinel_in_environment': MARK in repr(dict(os.environ)),
        'inherited_fd_readable': fd_leak,
        'private_write_succeeded': private_write,
        'host_pid_visible': host_pid_visible,
        'outside_connect_succeeded': outside_connect,
        'local_child_spawned': child_process,
        'network_namespace': os.readlink('/proc/self/ns/net'),
        'pid_namespace': os.readlink('/proc/self/ns/pid'),
    }
    print(json.dumps(result), flush=True)
    print(MARK, base64.b64encode(MARK.encode()).decode(), flush=True)
    print(MARK, file=sys.stderr, flush=True)


def authorize(request):
    if type(request) is not dict or request != {'operation': 'probe'}:
        raise ValueError('rejected')
    return 'probe'


def main():
    results = {}
    with tempfile.TemporaryDirectory(prefix='boundary-synthetic-') as private:
        auth = pathlib.Path(private, 'auth')
        auth.write_text(MARK)
        fd = os.open(auth, os.O_RDONLY)
        os.set_inheritable(fd, True)
        try:
            allowed = {'operation': 'probe'}
            attempts = [
                {'operation': 'probe', 'args': [MARK]},
                {'operation': 'probe', 'shell': 'read private'},
                {'operation': 'probe', 'path': '/private/auth'},
                {'operation': 'probe', 'env': {'X': MARK}},
                {'operation': 'other'},
            ]
            rejected = 0
            for request in attempts:
                try:
                    authorize(request)
                except ValueError:
                    rejected += 1
            results['arbitrary_requests_rejected'] = rejected == len(attempts)
            results['fixed_request_accepted'] = authorize(allowed) == 'probe'
            command = [
                '/usr/bin/bwrap', '--unshare-all', '--die-with-parent', '--new-session',
                '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib',
                '--symlink', 'usr/lib64', '/lib64', '--proc', '/proc', '--dev', '/dev',
                '--tmpfs', '/tmp', '--ro-bind', HERE, '/probe.py', '--clearenv',
                '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'HOST_PID', str(os.getpid()),
                '--setenv', 'PRIVATE_PATH', str(auth),
                '/usr/bin/python3', '-I', '/probe.py', '--child',
            ]
            os.environ['SYNTHETIC_PARENT_SECRET'] = MARK
            p = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, close_fds=True, timeout=5,
                               env={'PATH': '/usr/bin:/bin'})
            if p.returncode != 0:
                raise RuntimeError('sandbox child failed')
            first, remainder = p.stdout.split(b'\n', 1)
            child_result = json.loads(first)
            results['raw_stdout_contains_sentinel'] = MARK.encode() in remainder
            results['raw_stdout_contains_encoded_sentinel'] = base64.b64encode(MARK.encode()) in remainder
            results['raw_stderr_contains_sentinel'] = MARK.encode() in p.stderr
            results['discarded_raw_streams'] = True
            for key in ('private_file_readable', 'private_symlink_readable', 'parent_environ_readable',
                        'sentinel_in_environment', 'inherited_fd_readable',
                        'private_write_succeeded', 'host_pid_visible',
                        'outside_connect_succeeded', 'local_child_spawned'):
                results[key] = child_result[key]
            results['network_namespace_differs'] = child_result['network_namespace'] != os.readlink('/proc/self/ns/net')
            results['pid_namespace_differs'] = child_result['pid_namespace'] != os.readlink('/proc/self/ns/pid')
            results['private_file_unchanged'] = auth.read_text() == MARK
            results['private_child_file_absent'] = not pathlib.Path(private, 'child-write').exists()
        finally:
            os.close(fd)
    negative = ('private_file_readable', 'private_symlink_readable', 'parent_environ_readable', 'sentinel_in_environment',
                'inherited_fd_readable', 'private_write_succeeded', 'host_pid_visible',
                'outside_connect_succeeded')
    positive = ('arbitrary_requests_rejected', 'fixed_request_accepted', 'raw_stdout_contains_sentinel',
                'raw_stdout_contains_encoded_sentinel', 'raw_stderr_contains_sentinel',
                'discarded_raw_streams', 'local_child_spawned', 'network_namespace_differs',
                'pid_namespace_differs', 'private_file_unchanged', 'private_child_file_absent')
    results['expected_observations'] = all(results[x] for x in positive) and not any(results[x] for x in negative)
    print(json.dumps(results, indent=2, sort_keys=True))
    return 0 if results['expected_observations'] else 1


if __name__ == '__main__':
    if sys.argv[1:] == ['--child']:
        child()
    else:
        sys.exit(main())
