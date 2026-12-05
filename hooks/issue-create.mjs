import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '../skills/issue-create/scripts/issue-common.mjs';
import { resolveCreateMode } from '../skills/issue-create/scripts/issue-create.mjs';

// Recognize simple commands and literal cd paths without executing shell input.
function* creationDirectories(command, cwd) {
  const words = [];
  const tokens = command.replace(/\\\n/g, '').matchAll(/(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s;&|'"\\])+|&&|\|\||[;&|\n]/gs);
  for (const match of tokens) {
    const token = match[0];
    if (words.length === 0 && token.startsWith('#')) return;
    if (token.startsWith('<<')) return; // A here-document can contain command-looking text.
    if (!/^[;&|\n]+$/.test(token)) {
      words.push(token);
      continue;
    }
    if (isCreate(words)) yield cwd;
    if (words[0] === 'cd') {
      const target = words[1] === '--' ? words[2] : words[1];
      if (!target || /[$`~\\]/.test(target)) return;
      cwd = path.resolve(cwd, target.replace(/^(['"])(.*)\1$/, '$2'));
    }
    words.length = 0;
  }
  if (isCreate(words)) yield cwd;
}

function isCreate(words) {
  const offset = words[0] === 'command' ? 1 : 0;
  return words[offset] === 'gh' && words[offset + 1] === 'issue' && words[offset + 2] === 'create';
}

function check(input) {
  const tool = input.tool_name ?? input.toolName;
  if (!['Bash', 'run_terminal_command'].includes(tool) || typeof input.cwd !== 'string') return;
  const command = (input.tool_input ?? input.toolInput)?.command;
  if (typeof command !== 'string') return;
  let deny = false;
  for (const cwd of creationDirectories(command, input.cwd)) {
    const root = findRepoRoot(cwd);
    if (!root || !statSync(path.join(root, '.issue'), { throwIfNoEntry: false })?.isDirectory()) continue;
    const { mode, valid } = resolveCreateMode({ root });
    if (valid && mode !== 'direct') {
      deny = true;
      break;
    }
  }
  if (!deny) return;
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: '이슈 본문을 검사하려면 issue-create.mjs create --title <제목> --body-file <파일>을 사용하세요.',
  } }));
}

try {
  check(JSON.parse(readFileSync(0, 'utf8')));
} catch {
  // A missing workspace or unreadable input/settings should allow the tool call.
}
