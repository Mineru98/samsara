import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '../skills/issue-create/scripts/issue-common.mjs';
import { resolveCreateMode } from '../skills/issue-create/scripts/issue-create.mjs';

function check(input) {
  const tool = input.tool_name ?? input.toolName;
  if (!['Bash', 'run_terminal_command'].includes(tool) || typeof input.cwd !== 'string') return;
  const command = (input.tool_input ?? input.toolInput)?.command;
  if (typeof command !== 'string') return;
  if (!/^\s*(?:command[ \t]+)?gh[ \t]+issue[ \t]+create(?=$|[\s;&|])/.test(command.replace(/\\\n/g, ''))) return;
  const root = findRepoRoot(input.cwd);
  if (!root || !statSync(path.join(root, '.issue')).isDirectory()) return;
  const { mode, valid } = resolveCreateMode({ root });
  if (!valid || mode === 'direct') return;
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
