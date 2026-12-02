// c6a.log 의 NEW 행에서 같은 상태 x 명령의 py·node·sh 오류 줄 앞머리(`✗ <CODE>:`, 코드 없으면 `✗`, 오류 없으면 -)와 exit 를 대조한다.
import fs from 'node:fs';
const groups = new Map();
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  const m = line.match(/^NEW \S+\s+(\S+)\s+(py|node|sh)\s+exit=(\d+)\s+leak=\S+\s+(.{28})\s?(.*)$/);
  if (!m) continue;
  const [, state, impl, exit, cmd, first] = m;
  const head = (first.match(/^(✗ [A-Z_]+:)/) || first.match(/^(✗)/) || [, '-'])[1];
  const key = `${state} | ${cmd.trim()}`;
  if (!groups.has(key)) groups.set(key, {});
  groups.get(key)[impl] = `${exit} ${head}`;
}
let diff = 0;
for (const [key, v] of groups) {
  const same = new Set(Object.values(v)).size === 1;
  if (!same) diff++;
  console.log(`${same ? 'same' : 'DIFF'} ${key.padEnd(48)} py=${v.py} node=${v.node} sh=${v.sh}`);
}
const corrupt = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => /^NEW \S+\s+(settingsbad|legacy-corrupt)\s+py /.test(l));
const ok = corrupt.filter((l) => /exit=1 /.test(l) && /✗ SETTINGS_CORRUPT: /.test(l) && !/Expecting|char/.test(l));
console.log(`GROUPS=${groups.size} CODE_DIFF_GROUPS=${diff} CORRUPT_PY_ROWS=${corrupt.length} CORRUPT_PY_OK=${ok.length}`);
