"""Classify a visible Herdr ANSI snapshot before sending input."""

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


def editor(lines, plain, agent):
    band = codex_band(lines, plain) if agent == 'codex' else None
    if band:
        start, bottom = band
        rows = [row.rstrip(' ') for row in plain[start:bottom]]
        if any(row and not row.startswith('  ') for row in rows[1:]):
            return None
    else:
        bounds = [i for i, line in enumerate(plain) if RULE.fullmatch(line.strip())]
        if len(bounds) < 2:
            return None
        top, bottom = bounds[-2:]
        if any(line.strip() and not line.startswith('  ') for line in plain[bottom + 1:]):
            return None
        start = top + 1
        rows = plain[start:bottom]
    lines = lines[start:bottom]
    if not lines:
        return None
    for line in lines:
        for params in SGR.findall(line):
            # RGB colors contain a 2 of their own, not the dim style of a suggestion.
            styles = re.sub(r'(?:^|;)(?:38|48);(?:2;\d+;\d+;\d+|5;\d+)(?=;|$)', '', params)
            if '2' in styles.split(';'):
                return None
    marker = '›' if agent == 'codex' else '❯'
    prompt = re.fullmatch(marker + r'[  ](.*)', rows[0])
    return (start, bottom, [prompt[1], *rows[1:]]) if prompt else None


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


def classify(screen, sent, agent):
    lines = screen.splitlines()
    plain = [SGR.sub('', line) for line in lines]
    visible = '\n'.join(plain)
    if not visible.strip():
        return 'SCREEN_UNREADABLE'

    draft = editor(lines, plain, agent) if agent in ('claude', 'codex') else None
    state = 'unknown'
    if draft:
        start, bottom, rows = draft
        chip = re.compile(r'\[Pasted (?:text|Content)\b[^\]]*\]')
        if chip.fullmatch(rows[0].strip()):
            state = 'pasted'
        elif matches(rows, sent) and not any(chip.fullmatch(row.strip()) for row in rows[1:]):
            state = 'match'
            visible = '\n'.join(plain[:start] + plain[bottom:])

    if re.search(r'one you trust|I trust this folder|trust the contents of this directory', visible, re.I):
        return 'TRUST_PROMPT'
    if re.search(r'hooks? needs? review', visible, re.I):
        return 'HOOKS_REVIEW'
    if re.search(r'update available', visible, re.I) and re.search(r'update now|skip until next version', visible, re.I):
        return 'UPDATE_PROMPT'
    return state


print(classify(sys.stdin.read(), sys.argv[1], sys.argv[2]))
