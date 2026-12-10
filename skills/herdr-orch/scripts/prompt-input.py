"""Classify a visible Herdr ANSI snapshot: sent text, paste chip, or unconfirmed."""

import re
import sys

SGR = re.compile(r'\x1b\[([0-9;]*)m')
RULE = re.compile(r'─{3,}')
BACKGROUND = re.compile(r'\x1b\[(48;(?:5;\d+|2;\d+;\d+;\d+))m')


def codex_band(lines, plain):
    # Inspect only the last › row. Earlier ones can be submitted user messages.
    marker = next((i for i in reversed(range(len(lines))) if plain[i].startswith('›')), -1)
    if marker < 1 or plain[marker - 1].strip():
        return None
    paint = BACKGROUND.search(lines[marker].partition('›')[0])
    if not paint or paint[0] not in lines[marker - 1]:
        return None
    end = marker + 1
    while end < len(lines) and paint[0] in lines[end]:
        end += 1
    if end <= marker + 1 or plain[end - 1].strip():
        return None
    footer = [row.rstrip() for row in plain[end:] if row.strip()]
    if not footer or not all(row.startswith('  ') and (' · ' in row or '? for shortcuts' in row) for row in footer):
        return None
    return marker, end - 1


def editor_rows(screen, agent):
    lines = screen.splitlines()
    plain = [SGR.sub('', line) for line in lines]
    band = codex_band(lines, plain) if agent == 'codex' else None
    if band:
        start, bottom = band
        rows = [row.rstrip(' ') for row in plain[start:bottom]]
        if any(row and not row.startswith('  ') for row in rows[1:]):
            return []
    else:
        bounds = [i for i, line in enumerate(plain) if RULE.fullmatch(line.strip())]
        if len(bounds) < 2:
            return []
        top, bottom = bounds[-2:]
        if any(line.strip() and not line.startswith('  ') for line in plain[bottom + 1:]):
            return []
        start = top + 1
        rows = plain[start:bottom]
    lines = lines[start:bottom]
    if not lines:
        return []
    for line in lines:
        for params in SGR.findall(line):
            # RGB colors contain a 2 of their own, not the dim style of a suggestion.
            styles = re.sub(r'(?:^|;)(?:38|48);(?:2;\d+;\d+;\d+|5;\d+)(?=;|$)', '', params)
            if '2' in styles.split(';'):
                return []
    marker = '›' if agent == 'codex' else '❯'
    prompt = re.fullmatch(marker + r'[  ](.*)', rows[0])
    return [prompt[1], *rows[1:]] if prompt else []


def matches(rows, sent):
    if not rows or not rows[0] or not sent.startswith(rows[0]):
        return False
    offsets = {len(rows[0])}
    for row in rows[1:]:
        # A display wrap may split a word or replace a space. Both editors indent continuations.
        parts = (row, row[2:]) if row.startswith('  ') else (row,)
        fragments = {gap + part for gap in ('', ' ', '\n') for part in parts}
        offsets = {at + len(text) for at in offsets for text in fragments if sent.startswith(text, at)}
    return len(sent) in offsets


rows = editor_rows(sys.stdin.read(), sys.argv[2])
chip = re.compile(r'\[Pasted (?:text|Content)\b[^\]]*\]')
if rows and chip.fullmatch(rows[0].strip()):
    print('pasted')
elif matches(rows, sys.argv[1]) and not any(chip.fullmatch(row.strip()) for row in rows[1:]):
    print('match')
else:
    print('unknown')
