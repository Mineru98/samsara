import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '../skills/issue-create/scripts/issue-common.mjs';
import { resolveCreateMode } from '../skills/issue-create/scripts/issue-create.mjs';

// Recognize simple commands and literal cd paths without executing shell input.
function* creationDirectories(command, cwd) {
  const words = [];
  const heredocs = [];
  let heredoc;
  let operator;
  let status;
  const tokens = /#[^\n]*|\\\n|<<<|<<-?|(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s;&|<>'"\\])+|&&|\|\||[<>&;|\n]/gs;
  let match;
  while ((match = tokens.exec(command))) {
    const token = match[0].replace(/'[^']*'|\\\n/gs, part => part === "\\\n" ? '' : part);
    if (!token) continue;
    if (token.startsWith('#')) {
      const newline = command.indexOf('\n', tokens.lastIndex);
      tokens.lastIndex = newline < 0 ? command.length : newline;
      continue;
    }
    if (heredoc) {
      heredocs.push({ delimiter: token.replace(/(['"])(.*?)\1|\\(.)/gs, (_, quote, text, escaped) => text ?? escaped), stripTabs: heredoc === '<<-', quoted: /['"\\]/.test(token) });
      heredoc = undefined;
      continue;
    }
    if (token === '<<' || token === '<<-') {
      heredoc = token;
      continue;
    }
    if (!/^[;&|\n]+$/.test(token)) {
      words.push(token);
      continue;
    }
    const execute = operator === '&&' ? status !== false : operator === '||' ? status !== true : true;
    if (execute && isCreate(words)) yield cwd;
    if (execute && words.length) {
      if (words[0] === 'cd') {
        const target = words[1] === '--' ? words[2] : words[1];
        if (!target || /[$`~\\]/.test(target)) return;
        const next = path.resolve(cwd, target.replace(/^(['"])(.*)\1$/, '$2'));
        try {
          if (words.length > (words[1] === '--' ? 3 : 2)) throw new Error('too many arguments');
          if (!statSync(next).isDirectory()) throw new Error('not a directory');
          accessSync(next, constants.X_OK);
          cwd = next;
          status = true;
        } catch {
          status = false;
        }
      } else {
        status = words.length === 1 && words[0] === 'true' ? true : words.length === 1 && words[0] === 'false' ? false : undefined;
      }
    }
    if (words.length || token !== '\n' || !['&&', '||'].includes(operator)) operator = token;
    words.length = 0;
    if (token === '\n') {
      for (const { delimiter, stripTabs, quoted } of heredocs) {
        let logicalLine = '';
        while (tokens.lastIndex < command.length) {
          const start = tokens.lastIndex;
          const end = command.indexOf('\n', start);
          const line = command.slice(start, end < 0 ? command.length : end);
          tokens.lastIndex = end < 0 ? command.length : end + 1;
          const part = stripTabs ? line.replace(/^\t+/, '') : line;
          const trailing = part.match(/\\+$/)?.[0].length ?? 0;
          if (!quoted && trailing % 2 === 1 && end >= 0) {
            logicalLine += part.slice(0, -1);
            continue;
          }
          logicalLine += part;
          if (logicalLine === delimiter) break;
          logicalLine = '';
        }
      }
      heredocs.length = 0;
    }
  }
  if ((operator !== '&&' || status !== false) && (operator !== '||' || status !== true) && isCreate(words)) yield cwd;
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
    let settings;
    try {
      settings = resolveCreateMode({ root });
    } catch {
      console.error('issue-create hook: inspection failed (invalid settings)');
      return;
    }
    const { mode, valid } = settings;
    if (!valid) {
      console.error('issue-create hook: inspection failed (invalid settings)');
      return;
    }
    if (mode !== 'direct') {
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
} catch (error) {
  console.error(`issue-create hook: inspection failed (${error instanceof SyntaxError ? 'invalid JSON' : 'inspection error'})`);
}
