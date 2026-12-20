import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRepoRoot } from '../skills/issue-create/scripts/issue-common.mjs';
import { resolveCreateMode } from '../skills/issue-create/scripts/issue-create.mjs';
import { readStdin } from './read-stdin.mjs';

export function* shellCommands(command, cwd) {
  const words = [];
  const heredocs = [];
  let heredoc;
  let operator;
  let status;
  const tokens = /#[^\n]*|\\\n|<<<|<<-?|(?:\d*)>&(?:\d+|-)|\d+(?:>>|[<>])|>>|(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s;&|<>'"\\])+|&&|\|\||[<>&;|\n]/gs;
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
    if (execute && words.length) yield { cwd, words: [...words] };
    if (execute && words.length) {
      const { args, redirectOk } = commandArguments(words, cwd);
      if (redirectOk === false) {
        status = false;
      } else if (args[0] === 'cd') {
        const target = args[1] === '--' ? args[2] : args[1];
        if (!target || /[$`~\\]/.test(target)) return;
        const literal = target.replace(/^(['"])(.*)\1$/, '$2');
        const actual = path.isAbsolute(literal) ? literal : `${cwd}/${literal}`;
        const next = path.resolve(cwd, literal);
        try {
          if (args.length > (args[1] === '--' ? 3 : 2)) throw new Error('too many arguments');
          if (!statSync(actual).isDirectory()) throw new Error('not a directory');
          accessSync(actual, constants.X_OK);
          cwd = next;
          status = true;
        } catch {
          status = false;
        }
      } else {
        status = redirectOk === true && args.length === 1 && args[0] === 'true' ? true : args.length === 1 && args[0] === 'false' ? false : undefined;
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
          const part = line;
          const trailing = part.match(/\\+$/)?.[0].length ?? 0;
          if (!quoted && trailing % 2 === 1 && end >= 0) {
            logicalLine += part.slice(0, -1);
            continue;
          }
          logicalLine += part;
          if ((stripTabs ? logicalLine.replace(/^\t+/, '') : logicalLine) === delimiter) break;
          logicalLine = '';
        }
      }
      heredocs.length = 0;
    }
  }
  if ((operator !== '&&' || status !== false) && (operator !== '||' || status !== true) && words.length) yield { cwd, words: [...words] };
}

function commandArguments(words, cwd) {
  const args = [];
  let redirectOk = true;
  for (let i = 0; i < words.length; i++) {
    if (words[i] === '<<<') {
      i++;
      continue;
    }
    if (/^\d*>&(?:\d+|-)$/.test(words[i])) continue;
    const op = words[i].replace(/^\d+(?=[<>])/, '');
    if (!['>', '>>', '<'].includes(op)) {
      args.push(words[i]);
      continue;
    }
    const target = words[++i];
    if (!target || /[$`~\\]/.test(target)) {
      redirectOk = undefined;
      continue;
    }
    const literal = target.replace(/^(['"])(.*)\1$/, '$2');
    const file = path.isAbsolute(literal) ? literal : `${cwd}/${literal}`;
    try {
      const info = statSync(file, { throwIfNoEntry: false });
      if (op === '<') accessSync(file, constants.R_OK);
      else if (info) {
        if (info.isDirectory()) throw new Error('directory');
        accessSync(file, constants.W_OK);
      } else accessSync(path.dirname(file), constants.W_OK | constants.X_OK);
    } catch {
      return { args, redirectOk: false };
    }
  }
  return { args, redirectOk };
}

function isCreate(words) {
  const offset = words[0] === 'command' ? 1 : 0;
  return words[offset] === 'gh' && words[offset + 1] === 'issue' && ['create', 'new'].includes(words[offset + 2]);
}

function check(input) {
  const tool = input.tool_name ?? input.toolName;
  if (!['Bash', 'run_terminal_command'].includes(tool) || typeof input.cwd !== 'string') return;
  const command = (input.tool_input ?? input.toolInput)?.command;
  if (typeof command !== 'string') return;
  let deny = false;
  for (const { cwd, words } of shellCommands(command, input.cwd)) {
    if (!isCreate(words)) continue;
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

// ESM 로더는 import.meta.url 을 realpath 로 풀지만 argv[1] 은 링크 경로 그대로다. macOS 의 /tmp → /private/tmp 나
// 심볼릭 링크로 설치된 플러그인에서 두 값이 어긋나면 hook 이 검사 없이 통과했다(#606). 그래서 양쪽 모두 realpath 로 비교한다.
function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(import.meta.url);
  const resolved = path.resolve(entry);
  if (here === resolved) return true;
  try {
    return realpathSync(here) === realpathSync(resolved);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    // 입력이 닫히지 않아도 기한에서 안내를 남기고 통과시킨다(#605).
    check(JSON.parse(await readStdin()));
  } catch (error) {
    let reason = 'inspection error';
    if (error instanceof SyntaxError) reason = 'invalid JSON';
    else if (error?.code === 'STDIN_DEADLINE') reason = 'stdin timeout';
    console.error(`issue-create hook: inspection failed (${reason})`);
  }
  process.stdin.destroy();
}
