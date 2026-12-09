const rustTrim = value => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const rustTrimEnd = value => value.replace(/\p{White_Space}+$/u, '');

export function patchTargets(command) {
  if (typeof command !== 'string') return null;
  const lines = rustTrim(command).split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line);
  if (rustTrim(lines.shift() ?? '') !== '*** Begin Patch' || rustTrim(lines.pop() ?? '') !== '*** End Patch') return null;
  if (rustTrim(lines[0] ?? '').startsWith('*** Environment ID: ')) {
    if (!rustTrim(rustTrim(lines.shift()).slice('*** Environment ID: '.length))) return null;
  }
  const targets = [];
  let kind = null;
  let canMove = false;
  let hasContent = false;
  for (const line of lines) {
    const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/s.exec(kind === 'Update' ? rustTrimEnd(line) : rustTrim(line));
    if (header) {
      if (kind === 'Update' && !hasContent) return null;
      if (header[2].includes('\r') || header[2].includes('\0')) return null;
      targets.push(header[2]);
      kind = header[1];
      hasContent = false;
      canMove = kind === 'Update';
      continue;
    }
    if (canMove && line.startsWith('*** Move to: ')) {
      const target = rustTrimEnd(line).slice('*** Move to: '.length);
      if (!target || target.includes('\r') || target.includes('\0')) return null;
      targets.push(target);
      canMove = false;
      continue;
    }
    canMove = false;
    if (kind === 'Add' && line.startsWith('+')) continue;
    if (kind === 'Update' && (line === '' || /^[ +\-]/.test(line))) { hasContent = true; continue; }
    if (kind === 'Update' && (line === '@@' || line.startsWith('@@ ') || line === '*** End of File')) continue;
    return null;
  }
  if (kind === 'Update' && !hasContent) return null;
  return targets.length ? targets : null;
}
