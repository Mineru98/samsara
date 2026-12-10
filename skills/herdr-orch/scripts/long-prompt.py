"""Prepare the first slash command before creating a tab. Print only what to send."""

import os
import re
import secrets
import stat
import sys
import time


def split_targets(prompt, agent):
    command, rest = re.fullmatch(r'(\S+)(.*)', prompt, re.S).groups()
    kind = re.sub(r'^/(?:samsara:)?', '', command)
    targets = [command]
    if kind in ('issue-start', 'issue-end', 'issue-review', 'issue-merge'):
        while (m := re.match(r'[ \t]*(#?[0-9]+)(?=$|\s|,(?:\s|#?[0-9]|$))', rest)):
            token = m[1]
            if not token.startswith('#') and kind != 'issue-merge' and agent != 'issue-' + token:
                break
            targets.append(token)
            rest = rest[m.end():]
            if rest.startswith(','):
                rest = rest[1:]
            if kind != 'issue-merge':
                break
    body = re.sub(r'^[ \t]*(?:\r?\n)?', '', rest, count=1)
    return ' '.join(targets), body


def prepare(prompt, agent):
    head, body = split_targets(prompt, agent)
    name = 'prompt-' + secrets.token_hex(8)
    root = os.getcwd()
    parts = ('.issue', 'herdr', 'prompts')
    send = f'{head} {os.path.join(root, *parts, name)} 의 지시를 Read 로 읽고 그대로 따른다'
    if len(send) > 700:
        raise ValueError('파일로 나눠도 명령과 대상 인자가 700자를 넘는다')

    # chdir through opened directories: never create a child through a symlink.
    for part in parts:
        try:
            os.mkdir(part, 0o700)
        except FileExistsError:
            pass
        fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fchdir(fd)
        finally:
            os.close(fd)
    os.chmod('.', 0o700)
    cutoff = time.time() - 8 * 86400
    with os.scandir('.') as entries:
        for entry in entries:
            if entry.name.startswith('prompt-'):
                try:
                    info = entry.stat(follow_symlinks=False)
                    if stat.S_ISREG(info.st_mode) and info.st_mtime <= cutoff:
                        os.unlink(entry.name)
                except FileNotFoundError:
                    pass  # Another launcher already removed this entry.
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as file:
        file.write(body + '\n')
    print(send)


if __name__ == '__main__':
    try:
        prepare(sys.argv[1], sys.argv[2])
    except (OSError, ValueError) as error:
        sys.exit(f'✗ 첫 프롬프트 파일을 준비하지 못했다: {error}')
