"""Classify a visible Herdr ANSI snapshot: sent text, paste chip, or unconfirmed."""

import re
import sys

SGR = re.compile(r'\x1b\[([0-9;]*)m')
RULE = re.compile(r'─{3,}')


def editor_rows(screen):
    lines = screen.splitlines()
    plain = [SGR.sub('', line) for line in lines]
    bounds = [i for i, line in enumerate(plain) if RULE.fullmatch(line.strip())]
    if len(bounds) < 2:
        return []
    top, bottom = bounds[-2:]
    if any(line.strip() and not line.startswith('  ') for line in plain[bottom + 1:]):
        return []
    lines = lines[top + 1:bottom]
    if not lines:
        return []
    for line in lines:
        for params in SGR.findall(line):
            # RGB colors contain a 2 of their own, not the dim style of a suggestion.
            styles = re.sub(r'(?:^|;)(?:38|48);(?:2;\d+;\d+;\d+|5;\d+)(?=;|$)', '', params)
            if '2' in styles.split(';'):
                return []
    rows = plain[top + 1:bottom]
    prompt = re.fullmatch(r'[❯›][  ](.*)', rows[0])
    return [prompt[1], *rows[1:]] if prompt else []


def matches(rows, sent):
    if not rows or not rows[0] or not sent.startswith(rows[0]):
        return False
    offsets = {len(rows[0])}
    for row in rows[1:]:
        # A display wrap may split a word or replace a space. Both editors indent continuations.
        fragments = {gap + part for gap in ('', ' ', '\n') for part in (row, row.removeprefix('  '))}
        offsets = {at + len(text) for at in offsets for text in fragments if sent.startswith(text, at)}
    return len(sent) in offsets


rows = editor_rows(sys.stdin.read())
chip = re.compile(r'\[Pasted (?:text|Content)\b[^\]]*\]')
if rows and chip.fullmatch(rows[0].strip()):
    print('pasted')
elif matches(rows, sys.argv[1]) and not any(chip.fullmatch(row.strip()) for row in rows[1:]):
    print('match')
else:
    print('unknown')
