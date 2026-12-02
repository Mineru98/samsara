// 61-ghenv-content.txt 의 시나리오 x 명령마다 node 와 py 의 rc 와 stderr 첫 줄 `✗ <CODE>:` 앞부분을 대조한다.
import fs from 'node:fs';
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n');
const code = (row) => (row.match(/\| (✗ [A-Z_]+:)/) || row.match(/\| (✗)/) || [, ''])[1];
const rc = (row) => row.match(/rc=(\d+)/)?.[1];
let scen = '', cmd = '', node = '', rows = 0, bad = 0;
for (const line of lines) {
  if (line.startsWith('######## ')) scen = line.slice(9);
  else if (/^  \[/.test(line)) cmd = line.trim();
  else if (line.startsWith('    node:')) node = line;
  else if (line.startsWith('    py  :')) {
    rows++;
    const same = rc(node) === rc(line) && code(node) === code(line);
    if (!same) bad++;
    console.log(`${same ? 'same' : 'DIFF'} ${scen.padEnd(15)} ${cmd.padEnd(28)} node rc=${rc(node)} ${code(node) || '-'} | py rc=${rc(line)} ${code(line) || '-'}`);
  }
}
console.log(`ROWS=${rows} MISMATCH_ROWS=${bad}`);
