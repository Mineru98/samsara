import { realpathSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const harmlessAssignments = new Set(['LANG', 'LC_ALL', 'TZ', 'TERM', 'NO_COLOR']);
const diagnosticVariables = new Set(['HERDR_ENV', 'HERDR_WORKSPACE_ID', 'HERDR_TAB_ID', 'HERDR_PANE_ID', 'PATH', 'SHELL']);
const issueRef = value => /^[^/]+\/\d+-[^/]+$/.test(value);
const assignment = value => /^[a-zA-Z_][a-zA-Z0-9_]*=/.test(value);
const name = value => path.basename(value);
const shells = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const interpreters = new Set(['sh', 'bash', 'zsh', 'dash']);
const wrappers = new Set(['exec', 'xargs', 'env', 'nohup', 'timeout', 'command', 'builtin']);
const gitCommands = new Set(['branch', 'checkout', 'commit', 'describe', 'diff', 'grep', 'help', 'log', 'ls-files', 'merge', 'rev-parse', 'show', 'show-ref', 'status', 'switch', 'version', 'worktree']);
// 비관리 위치에서 위임하는 Git 하위 명령. 셸 실행(alias·`rebase -x`·`submodule foreach`·`bisect run`)과 설정 변경(`config`), 다른 저장소로 쓰는 `push`,
// 같은 명령에서 바꾼 `VISUAL`·`EDITOR` 로 편집기를 띄우는 `commit`·`tag`·`merge`·`pull` 은 뺐다(#603).
const relaxedGit = new Set(['add', 'blame', 'branch', 'checkout', 'describe', 'diff', 'fetch', 'grep', 'help', 'init', 'log', 'ls-files', 'ls-remote', 'mv', 'reflog', 'reset', 'restore', 'rev-parse', 'rm', 'shortlog', 'show', 'show-ref', 'stash', 'status', 'switch', 'version']);
// 허용 하위 명령 중 편집기를 띄우는 옵션(`-p` 의 hunk 편집 `e` 포함). 짧은 옵션 묶음과 long 옵션 약어도 본다.
const patchOptions = { short: 'p', long: ['patch'] };
const editorOptions = { add: { short: 'eip', long: ['edit', 'interactive', 'patch'] }, checkout: patchOptions, reset: patchOptions, restore: patchOptions, stash: patchOptions, branch: { short: '', long: ['edit-description'] } };
// `GIT_DIR=…` 대입뿐 아니라 `export`·`declare`·`printf -v`·`read`·`unset` 으로 정하는 `GIT_*` 변수 이름도 찾는다(#603).
const gitVariable = /(?:^|[^A-Za-z0-9_])GIT_[A-Za-z0-9_]*/;
const fileWriters = new Set(['tee', 'cp', 'mv', 'install', 'ln', 'dd', 'rsync', 'truncate']);
const issueStart = fileURLToPath(new URL('../skills/issue-start/scripts/issue-start.mjs', import.meta.url));

const grepShortOptions = /^-[inrRvclLwxFEqosHhb]+$/;
const grepLongOptions = ['--', '--ignore-case', '--recursive', '--dereference-recursive', '--line-number', '--invert-match', '--count', '--files-with-matches', '--files-without-match', '--word-regexp', '--line-regexp', '--fixed-strings', '--extended-regexp', '--quiet', '--only-matching', '--no-messages', '--with-filename', '--no-filename', '--byte-offset'];

function supportedSegment(words, cwd) {
  if (!words.length) return true;
  if (words.some(word => word.dynamic)) return false;
  const [command, ...args] = words.map(word => word.text);
  if (command === 'pwd') return args.length === 0;
  if (command === 'cd') return args.length <= 1;
  if (command === 'cat') return args.length > 0 && args.every(arg => !arg.startsWith('-'));
  if (command === 'grep') return args.length >= 2 && args.every(arg => !arg.startsWith('-') || grepShortOptions.test(arg) || grepLongOptions.includes(arg));
  if (command === 'find') return (args.length === 1 || (args.length === 3 && ['-name', '-iname'].includes(args[1]))) && !!args[0] && !args[0].startsWith('-');
  if (command === 'ls') return args.every(arg => !arg.startsWith('-') || ['-l', '-a', '-A', '-h', '--'].includes(arg));
  if (command === 'printf') return args.length > 0 && !args[0].startsWith('-') && !args[0].replace(/%(?:s|%)/g, '').includes('%');
  if (command === 'echo') return true;
  if (command === 'node') {
    return args.length === 3 && path.resolve(cwd, args[0]) === issueStart && args[1] === 'gate' && /^\d+$/.test(args[2]);
  }
  if (command === 'wt') return args[0] === 'switch';
  if (command !== 'git') return false;
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C' && args[i + 1] !== undefined) i += 2;
    else if (args[i] === '--no-pager') i++;
    else return false;
  }
  if (args[i] === 'status' && args.length === i + 2 && args[i + 1] === '--short') return true;
  if (['describe', 'diff', 'grep', 'help', 'log', 'ls-files', 'rev-parse', 'show', 'show-ref', 'status', 'version'].includes(args[i]) && args.length !== i + 1) return false;
  if (args[i] === 'branch' && args.slice(i + 1).some(arg => arg.startsWith('-') && !['--list', '-l', '--show-current'].includes(arg))) return false;
  return gitCommands.has(args[i]);
}

const count = value => /^\d+$/.test(value);
const literal = () => true;
const powershellReads = {
  'get-content': { flags: ['-raw', '-force'], values: { '-path': literal, '-literalpath': literal, '-totalcount': count, '-head': count, '-first': count, '-tail': count, '-last': count, '-readcount': count, '-encoding': value => /^[a-z0-9-]+$/i.test(value) } },
  'get-childitem': { flags: ['-recurse', '-force', '-file', '-directory', '-name', '-hidden'], values: { '-path': literal, '-literalpath': literal, '-filter': literal, '-include': literal, '-exclude': literal, '-depth': count } },
  'select-string': { flags: ['-simplematch', '-casesensitive', '-list', '-notmatch', '-quiet', '-allmatches', '-raw'], values: { '-path': literal, '-literalpath': literal, '-pattern': literal, '-context': value => /^\d+(,\d+)?$/.test(value), '-encoding': value => /^[a-z0-9-]+$/i.test(value) } },
};
const powershellAliases = { gc: 'get-content', cat: 'get-content', gci: 'get-childitem', dir: 'get-childitem', ls: 'get-childitem', sls: 'select-string' };
const selectObject = { flags: ['-unique'], values: { '-first': count, '-last': count, '-skip': count, '-skiplast': count, '-index': value => /^\d+(,\d+)*$/.test(value) }, positional: false };
const ripgrep = {
  flags: ['--files', '--hidden', '--no-ignore', '--line-number', '--ignore-case', '--smart-case', '--fixed-strings', '--files-with-matches', '--count', '--word-regexp', '--invert-match', '--no-heading', '--heading', '--'],
  values: Object.fromEntries(['-g', '-t', '-T', '-e', '-m', '-A', '-B', '-C', '--glob', '--type', '--type-not', '--regexp', '--max-count', '--after-context', '--before-context', '--context'].map(option => [option, literal])),
  match: arg => /^-[inSFwlcvuHhLx.]+$/.test(arg) || /^--(?:glob|type|type-not|regexp|max-count|after-context|before-context|context)=/.test(arg),
};
const lineTool = { values: { '-n': count, '-c': count }, match: arg => /^-(?:\d+|n\d+|c\d+|q)$/.test(arg) || /^--(?:lines|bytes)=\d+$/.test(arg) };

function optionsAllowed(spec, args, caseless) {
  for (let i = 0; i < args.length; i++) {
    const arg = caseless ? args[i].toLowerCase() : args[i];
    if (!arg.startsWith('-')) { if (spec.positional === false) return false; continue; }
    if (spec.flags?.includes(arg) || spec.match?.(arg)) continue;
    const check = spec.values?.[arg];
    if (!check || i + 1 >= args.length || !check(args[++i])) return false;
  }
  return true;
}

function powershellLiteral(command) {
  if (/[\u0000-\u0008\u000B-\u001F\u007F\u0085%]|[^\S \t]|\\['"]|['"]\\/.test(command)) return false;
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i], next = command[i + 1] ?? '';
    if (c === '`' || c === '$' || /[\u2013-\u2015\u2018-\u201F]/.test(c)) return false;
    const boundary = value => value === '' || ' \t|'.includes(value);
    if (quote === "'") { if (c === "'") { if (!boundary(next)) return false; quote = ''; } continue; }
    if (c === '\\' && (quote === '"' ? '"\\'.includes(next) : !/[A-Za-z0-9_.-]/.test(next))) return false;
    if (quote === '"') { if (c === '"') { if (!boundary(next)) return false; quote = ''; } continue; }
    if (c === "'" || c === '"') { if (!boundary(command[i - 1] ?? '')) return false; quote = c; }
    else if (c === '@') return false;
  }
  return !quote;
}

const remotePath = text => /(?:^|[=,])[\\/]{2}[^\s\\/]/.test(text);
const providerPath = text => text.includes(':') && !/^[A-Za-z]:[^:]*$/.test(text);

function readCommand(words, cwd, filter) {
  const [command = '', ...args] = words.map(word => word.text);
  if (args.some(remotePath)) return false;
  const cmdlet = powershellAliases[command.toLowerCase()] ?? command.toLowerCase();
  if ((powershellReads[cmdlet] || ['select-object', 'select'].includes(cmdlet)) && args.some(providerPath)) return false;
  if (filter && ['select-object', 'select'].includes(cmdlet)) return optionsAllowed(selectObject, args, true);
  if (powershellReads[cmdlet] && (!filter || cmdlet === 'select-string')) return optionsAllowed(powershellReads[cmdlet], args, true);
  if (command === 'head' || command === 'tail') return optionsAllowed(lineTool, args, false);
  if (command === 'wc') return args.every(arg => !arg.startsWith('-') || /^-[lwcmL]+$/.test(arg) || ['--lines', '--words', '--bytes', '--chars'].includes(arg));
  if (filter) return false;
  if (command === 'rg') return optionsAllowed(ripgrep, args, false);
  if (command === 'sed') return args.length >= 3 && args[0] === '-n' && /^\d+(?:,\d+)?p$/.test(args[1]) && args.slice(2).every(arg => !arg.startsWith('-'));
  if (command === 'grep') return supportedSegment(words, cwd);
  switch (command) {
    case 'printenv': return args.length > 0 && args.every(arg => diagnosticVariables.has(arg));
    case 'find': return args.length === 3 && Boolean(args[0]) && !args[0].startsWith('-') && args[1] === '-maxdepth' && /^\d+$/.test(args[2]);
    case 'gh': return args.length === 2 && args[0] === 'repo' && args[1] === 'view';
    case 'herdr': return args.length === 1 && args[0] === '--help';
    default: return false;
  }
}

function isUnmanagedRead(segments, cwd, command) {
  if (segments.some(({ words, redirection }) => redirection || !words.length || words.some(word => word.dynamic))) return false;
  if (segments.length > 2 || (segments.length === 2 && segments[0].following !== '|') || segments.at(-1).following !== null) return false;
  if (!powershellLiteral(command)) return false;
  const [first, filter] = segments;
  if (!filter && supportedSegment(first.words, cwd)) return false;
  return readCommand(first.words, cwd, false) && (!filter || readCommand(filter.words, cwd, true));
}

function reinterpretedWords(words) {
  const names = words.map(word => name(word.text));
  if (names.some((word, index) => shells.has(word) || ['eval', 'source'].includes(word)
    || (word === '.' && (words.slice(0, index).every(item => assignment(item.text)) || wrappers.has(names[index - 1]))))) return true;
  return names.some((word, index) => wrappers.has(word) && words.slice(index + 1).some(next => {
    const target = name(next.text);
    return next.dynamic || shells.has(target) || target === 'git' || (word === 'env' && ['-S', '--split-string'].includes(next.text));
  }));
}

// 리터럴 스크립트 경로를 넘긴 셸 실행은 `./x.sh` 와 같게 본다. `-c` 문자열은 다시 검사하도록 돌려준다(#599).
// 옵션처럼 보이는 단어(`bash -c -e …`)는 실제 실행 내용을 확정할 수 없다.
function shellScript(words) {
  const [command, target, inline] = words;
  const option = word => /^[-+]/.test(word.text);
  if (!command || command.dynamic || !target || target.dynamic) return null;
  const interpreter = interpreters.has(name(command.text));
  if (!interpreter && !['source', '.'].includes(command.text)) return null;
  // zsh 의 `-c` 문자열은 bash 문법으로 다시 판정할 수 없다(`=git`, 글롭 한정자).
  if (interpreter && target.text === '-c') return name(command.text) !== 'zsh' && inline && !inline.dynamic && !option(inline) ? { inline: inline.text } : null;
  return option(target) ? null : { inline: null, path: target.text };
}

function reinterpretedSyntax(input) {
  let quote = '', escaped = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\' && quote !== "'") { escaped = true; continue; }
    if (c === "'" && quote !== '"') { quote = quote ? '' : "'"; continue; }
    if (c === '"' && quote !== "'") { quote = quote ? '' : '"'; continue; }
    if (quote === "'") continue;
    if (c === '`' || (c === '$' && input[i + 1] === '(')) return true;
    if (!quote && ((c === '<' && ['<', '('].includes(input[i + 1])) || (c === '>' && input[i + 1] === '('))) return true;
  }
  return false;
}

function substitutions(input) {
  let output = '', quote = '', escaped = false;
  const nested = [];
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (escaped) { output += c; escaped = false; continue; }
    if (quote === 'ansi') {
      output += c;
      if (c === '\\') escaped = true;
      else if (c === "'") quote = '';
      continue;
    }
    if (!quote && c === '$' && input[i + 1] === "'") { output += "$'"; i++; quote = 'ansi'; continue; }
    if (c === '\\' && quote !== "'") { output += c; escaped = true; continue; }
    if (c === "'" && quote !== '"') { quote = quote ? '' : "'"; output += c; continue; }
    if (c === '"' && quote !== "'") { quote = quote ? '' : '"'; output += c; continue; }
    if (!quote && c === '#' && (i === 0 || /[\s;|&()]/.test(input[i - 1]))) {
      while (i < input.length && input[i] !== '\n') output += input[i++];
      if (i < input.length) output += '\n';
      continue;
    }
    if (quote !== "'" && (c === '`' || ((c === '$' || (!quote && (c === '<' || c === '>'))) && input[i + 1] === '('))) {
      const backtick = c === '`';
      const start = i + (backtick ? 1 : 2);
      let depth = 1, innerQuote = '', skip = false, end = start;
      for (; end < input.length; end++) {
        const d = input[end];
        if (skip) { skip = false; continue; }
        if (d === '\\' && innerQuote !== "'") { skip = true; continue; }
        if (d === "'" && innerQuote !== '"') { innerQuote = innerQuote ? '' : "'"; continue; }
        if (d === '"' && innerQuote !== "'") { innerQuote = innerQuote ? '' : '"'; continue; }
        if (backtick && d === '`' && innerQuote !== "'") break;
        if (!backtick && !innerQuote && d === '(') depth++;
        if (!backtick && !innerQuote && d === ')' && --depth === 0) break;
      }
      nested.push(input.slice(start, end));
      output += '$DYNAMIC';
      i = Math.min(end, input.length - 1);
      continue;
    }
    output += c;
  }
  return { output, nested };
}

function unsafeQuoted(input) {
  for (let i = 0; i < input.length - 1; i++) {
    if (input[i] !== '$' || !["'", '"'].includes(input[i + 1])) continue;
    const quote = input[i + 1];
    for (let j = i + 2; j < input.length && input[j] !== quote; j++) {
      if (quote === "'" && input[j] === '\\') return true;
      if (quote === '"' && (input[j] === '$' || input[j] === '`')) return true;
      if (quote === '"' && input[j] === '\\' && input[j + 1] === '"') j++;
    }
  }
  return false;
}

function tokenize(input) {
  const tokens = [];
  let text = '', active = false, dynamic = false, quoted = false, quote = '', escaped = false, brace = false;
  const emit = () => {
    if (active) tokens.push(brace ? { text, dynamic, quoted, brace } : { text, dynamic, quoted });
    text = ''; active = false; dynamic = false; quoted = false; brace = false;
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (escaped) { text += c; active = true; escaped = false; continue; }
    if (quote === 'ansi') {
      if (c === "'") quote = '';
      else if (c === '\\') { dynamic = true; if (i + 1 < input.length) i++; }
      else text += c;
      continue;
    }
    if (!quote && c === '$' && (input[i + 1] === "'" || input[i + 1] === '"')) {
      quote = input[++i] === "'" ? 'ansi' : '"'; quoted = true; active = true; dynamic = true; continue;
    }
    if (quote === "'") {
      if (c === "'") quote = '';
      else text += c;
      continue;
    }
    if (c === '\\') {
      if (quote === '"' && !'$`"\\\n'.includes(input[i + 1])) { text += c; continue; }
      escaped = true; active = true; continue;
    }
    if (quote === '"') {
      if (c === '"') quote = '';
      else { text += c; if (c === '$' || c === '`') dynamic = true; }
      continue;
    }
    if (c === "'" || c === '"') { quote = c; quoted = true; active = true; continue; }
    if (c === '$' || c === '`' || c === '*' || c === '?' || c === '[' || c === '~') dynamic = true;
    if (c === '#' && !active) { while (i + 1 < input.length && input[i + 1] !== '\n') i++; continue; }
    if (' \t\r'.includes(c)) { emit(); continue; }
    // 단어에 붙은 `{`·`}` 는 중괄호 확장(`GI{T,}_DIR`, `{a..b}`, `{git,-C,…}`)이라 셸이 단어를 바꾼다.
    // 셸처럼 한 단어로 두고 동적 단어로 본다(#603). 따로 선 `{`·`}` 만 묶음 연산자다.
    if ((c === '{' || c === '}') && (active || (i + 1 < input.length && !' \t\r\n;&|<>()'.includes(input[i + 1])))) {
      active = true; dynamic = true; brace = true; text += c; continue;
    }
    if (';\n&|<>(){}'.includes(c)) {
      emit();
      let op = c;
      if ((c === '&' || c === '|') && input[i + 1] === c) op += input[++i];
      tokens.push({ op });
      continue;
    }
    active = true; text += c;
  }
  if (quote || escaped) dynamic = true;
  emit();
  return tokens;
}

// 비관리 위치에서 본문 치환이 꺼진 따옴표 구분자 heredoc(`<<'EOF'`·`<<"EOF"`·`<<-'EOF'`·`<<-"EOF"`)만 분리한다(#611).
// here-string(`<<<`), 비인용 구분자, 동적·빈 구분자, 미종료 heredoc, CRLF, 여러 줄 따옴표 헤더는 안전하지 않은 것으로 본다.
function extractQuotedHeredocs(command) {
  if (!command.includes('<<')) return { hasHeredoc: false, safe: false };
  if (command.includes('\r')) return { hasHeredoc: true, safe: false };
  const pending = [], chunks = [];
  const pushText = text => {
    if (!text) return;
    if (typeof chunks.at(-1) === 'string') chunks[chunks.length - 1] += text;
    else chunks.push(text);
  };
  let idx = 0, heredocCount = 0, firstLine = true;
  const startLine = () => { if (!firstLine) pushText('\n'); firstLine = false; };
  while (idx < command.length) {
    if (pending.length) {
      const nl = command.indexOf('\n', idx);
      const line = nl < 0 ? command.slice(idx) : command.slice(idx, nl);
      idx = nl < 0 ? command.length : nl + 1;
      const document = pending[0];
      if ((document.stripTabs ? line.replace(/^\t+/, '') : line) === document.end) pending.shift();
      startLine();
      continue;
    }
    let line = '', quote = '', escaped = false;
    while (idx < command.length) {
      const c = command[idx++];
      if (escaped) { line += c; escaped = false; continue; }
      if (quote === 'ansi') {
        line += c;
        if (c === '\\' && idx < command.length) line += command[idx++];
        else if (c === "'") quote = '';
        continue;
      }
      if (!quote && c === '$' && command[idx] === "'") { line += "$'"; idx++; quote = 'ansi'; continue; }
      if (c === '\\' && quote !== "'") {
        if (command[idx] === '\n') { idx++; continue; }
        line += c; escaped = true; continue;
      }
      if (c === '\n') {
        if (quote) return { hasHeredoc: true, safe: false };
        break;
      }
      if (!quote && c === '#' && (line.length === 0 || /[\s;|&()]/.test(line.at(-1)))) {
        const nl = command.indexOf('\n', idx);
        if (nl < 0) { line += c + command.slice(idx); idx = command.length; }
        else { line += c + command.slice(idx, nl); idx = nl + 1; }
        break;
      }
      if (c === "'" && quote !== '"') quote = quote ? '' : "'";
      else if (c === '"' && quote !== "'") quote = quote ? '' : '"';
      line += c;
    }
    if (quote || escaped) return { hasHeredoc: true, safe: false };
    startLine();
    let strippedLine = '', scanQuote = '', scanEscaped = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (scanEscaped) { strippedLine += c; scanEscaped = false; continue; }
      if (scanQuote === 'ansi') {
        strippedLine += c;
        if (c === '\\' && i + 1 < line.length) strippedLine += line[++i];
        else if (c === "'") scanQuote = '';
        continue;
      }
      if (!scanQuote && c === '$' && line[i + 1] === "'") { strippedLine += "$'"; i++; scanQuote = 'ansi'; continue; }
      if (c === '\\' && scanQuote !== "'") { strippedLine += c; scanEscaped = true; continue; }
      if (c === "'" && scanQuote !== '"') { scanQuote = scanQuote ? '' : "'"; strippedLine += c; continue; }
      if (c === '"' && scanQuote !== "'") { scanQuote = scanQuote ? '' : '"'; strippedLine += c; continue; }
      if (!scanQuote && c === '#' && (i === 0 || /[\s;|&()]/.test(line[i - 1]))) {
        strippedLine += line.slice(i);
        break;
      }
      if (!scanQuote && c === '<' && line[i + 1] === '<') {
        heredocCount++;
        if (line[i + 2] === '<') return { hasHeredoc: true, safe: false };
        if (i > 0 && /[0-9&]/.test(line[i - 1])) return { hasHeredoc: true, safe: false };
        let j = i + 2, stripTabs = false;
        if (line[j] === '-') { stripTabs = true; j++; }
        while (line[j] === ' ' || line[j] === '\t') j++;
        const delimQuote = line[j];
        if (delimQuote !== "'" && delimQuote !== '"') return { hasHeredoc: true, safe: false };
        j++;
        let delimText = '', closed = false;
        for (; j < line.length; j++) {
          const d = line[j];
          if (d === delimQuote) { j++; closed = true; break; }
          if (delimQuote === '"' && (d === '$' || d === '`' || d === '\\')) return { hasHeredoc: true, safe: false };
          delimText += d;
        }
        if (!closed || !delimText) return { hasHeredoc: true, safe: false };
        const after = line[j] ?? '';
        if (after && !' \t;|&)'.includes(after)) return { hasHeredoc: true, safe: false };
        pending.push({ end: delimText, stripTabs });
        pushText(strippedLine);
        chunks.push({ heredoc: true });
        strippedLine = '';
        i = j - 1;
        continue;
      }
      strippedLine += c;
    }
    pushText(strippedLine);
  }
  if (!heredocCount) return { hasHeredoc: false, safe: false };
  if (pending.length) return { hasHeredoc: true, safe: false };
  return { hasHeredoc: true, safe: true, chunks, stripped: chunks.map(chunk => typeof chunk === 'string' ? chunk : ' ').join('') };
}

function readOnlyHeredocCommand(words) {
  if (!words.length || words[0].quoted || words.some(word => word.dynamic || word.brace)) return false;
  const [command, ...args] = words.map(word => word.text);
  if (args.some(remotePath)) return false;
  if (command === 'cat') {
    return args.every(arg => !arg.startsWith('-') || arg === '-' || /^-[AbeEnstTuv]+$/.test(arg)
      || ['--', '--show-all', '--number-nonblank', '--show-ends', '--number', '--squeeze-blank', '--show-tabs', '--show-nonprinting'].includes(arg));
  }
  if (command === 'grep') {
    return args.length >= 1 && args.every(arg => !arg.startsWith('-') || grepShortOptions.test(arg) || grepLongOptions.includes(arg));
  }
  if (command === 'head' || command === 'tail') return optionsAllowed(lineTool, args, false);
  if (command === 'wc') return args.every(arg => !arg.startsWith('-') || /^-[lwcmL]+$/.test(arg) || ['--lines', '--words', '--bytes', '--chars'].includes(arg));
  if (command === 'rg') return optionsAllowed(ripgrep, args, false);
  if (command === 'sed') return args.length >= 2 && args[0] === '-n' && /^\d+(?:,\d+)?p$/.test(args[1]) && args.slice(2).every(arg => !arg.startsWith('-'));
  return false;
}

function isSafeReadOnlyHeredoc(heredocInfo) {
  if (!heredocInfo.hasHeredoc || !heredocInfo.safe) return false;
  if (unsafeQuoted(heredocInfo.stripped) || reinterpretedSyntax(heredocInfo.stripped)) return false;
  const tokens = heredocInfo.chunks.flatMap(chunk => typeof chunk === 'string' ? tokenize(chunk) : [{ heredoc: true }]);
  if (tokens.some(token => token.brace || (token.op && !['|', '\n', ';', '&&'].includes(token.op)))) return false;
  let words = [], segmentCount = 0, expectSegment = false, segmentHasHeredoc = false;
  for (const token of [...tokens, { op: 'end' }]) {
    if (token.heredoc) { segmentHasHeredoc = true; continue; }
    if (!token.op) { words.push(token); continue; }
    if (words.length) {
      if (!readOnlyHeredocCommand(words)) return false;
      segmentCount++;
      words = [];
      expectSegment = false;
      segmentHasHeredoc = false;
    } else if (segmentHasHeredoc || expectSegment || token.op === '|') {
      return false;
    }
    if (token.op === '|' || token.op === '&&') expectSegment = true;
  }
  return segmentCount > 0 && !expectSegment;
}

function heredocs(input) {
  const lines = input.split('\n'), pending = [], nested = [];
  const output = [];
  for (const line of lines) {
    if (pending.length) {
      const document = pending[0];
      if ((document.stripTabs ? line.replace(/^\t+/, '') : line) === document.end) pending.shift();
      else if (!document.quoted) nested.push(...substitutions(line).nested);
      output.push('');
      continue;
    }
    output.push(line);
    const tokens = tokenize(line);
    for (let i = 0; i < tokens.length - 2; i++) {
      if (tokens[i].op !== '<' || tokens[i + 1].op !== '<' || tokens[i + 2].op) continue;
      let delimiter = tokens[i + 2];
      let stripTabs = false;
      if (delimiter.text.startsWith('-')) { stripTabs = true; delimiter = { ...delimiter, text: delimiter.text.slice(1) }; }
      if (delimiter.text) pending.push({ end: delimiter.text, quoted: delimiter.quoted, stripTabs });
      i += 2;
    }
  }
  return { output: output.join('\n'), nested };
}

function directory(cwd, value) {
  try {
    let target = path.isAbsolute(value) ? path.parse(value).root : realpathSync(cwd);
    for (const part of value.split(path.sep)) {
      if (!part || part === '.') continue;
      target = realpathSync(path.join(target, part));
      if (!statSync(target).isDirectory()) return null;
    }
    return target;
  } catch { return null; }
}

function localBranch(cwd, ref, deadline) {
  if (!ref || ref.startsWith('-')) return false;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const result = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${ref}`], {
    cwd, env, stdio: 'ignore', timeout: Math.max(1, Math.min(1500, remaining)),
  });
  return result.status === 0 ? true : result.status === 1 ? false : null;
}

function worktreeGuessRemote(cwd, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const result = spawnSync('git', ['config', '--bool', '--get', 'worktree.guessRemote'], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.max(1, Math.min(1500, remaining)),
  });
  if (result.status === 1) return false;
  if (result.status !== 0) return null;
  return result.stdout.trim() === 'true';
}

function branchAction(cwd, words, command, deadline) {
  const tokens = [...words];
  let options = true, unknown = false, createCount = 0, ref, refDynamic = false;
  const positional = [];
  const addRef = token => { createCount++; ref = token?.text; refDynamic = !token || token.dynamic; };
  let detach = false, listing = false, deleting = false, rename = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], value = token.text;
    if (options && value === '--') { options = false; continue; }
    if (options && value.startsWith('-') && value !== '-') {
      if (command === 'branch' && ['--list', '-l', '--show-current'].includes(value)) { listing = true; continue; }
      if (command === 'branch' && ['-d', '-D', '--delete'].includes(value)) { deleting = true; continue; }
      if (command === 'branch' && ['-m', '-M', '--move', '-c', '-C', '--copy'].includes(value)) { rename = true; continue; }
      if ((command === 'checkout' || command === 'worktree') && (value === '-b' || value === '-B')) { addRef(tokens[++i]); continue; }
      if ((command === 'checkout' || command === 'worktree') && /^-[bB].+/.test(value)) { addRef({ text: value.slice(2), dynamic: token.dynamic }); continue; }
      if (command === 'switch' && ['-c', '-C', '--create', '--force-create'].includes(value)) { addRef(tokens[++i]); continue; }
      if (command === 'switch' && /^-[cC].+/.test(value)) { addRef({ text: value.slice(2), dynamic: token.dynamic }); continue; }
      if (command === 'switch' && /^--(?:create|force-create)=/.test(value)) { addRef({ text: value.slice(value.indexOf('=') + 1), dynamic: token.dynamic }); continue; }
      if (command === 'wt' && ['-c', '--create'].includes(value)) { createCount++; continue; }
      if (command === 'wt' && ['--base', '-b', '--path', '--format'].includes(value)) { if (!tokens[++i]) unknown = true; continue; }
      if (command === 'wt' && /^--(?:base|path|format)=/.test(value)) continue;
      if (command === 'wt' && ['--no-cd', '--no-hooks'].includes(value)) continue;
      if (['--detach', '-d'].includes(value) && command !== 'branch') { detach = true; continue; }
      if (['--track', '--no-track'].includes(value) && ['branch', 'worktree'].includes(command)) continue;
      if (['-f', '--force'].includes(value) && ['branch', 'worktree'].includes(command)) continue;
      if (value === '--lock' && command === 'worktree') continue;
      unknown = true;
      continue;
    }
    positional.push(token);
  }
  if (listing || deleting || detach) return null;
  if (command === 'branch' && !rename && positional.length === 0) return null;
  if (command === 'branch') {
    ref = (rename ? positional.at(-1) : positional[0])?.text;
    refDynamic = (rename ? positional.at(-1) : positional[0])?.dynamic ?? true;
    if (rename) unknown = true;
    if (positional.length > 2) unknown = true;
    createCount = 1;
  }
  if (command === 'wt' && createCount) {
    ref = positional[0]?.text; refDynamic = positional[0]?.dynamic ?? true;
    if (positional.length !== 1) unknown = true;
  }
  if (createCount) {
    if (createCount !== 1 || !ref || refDynamic || unknown || (command === 'worktree' && positional.length !== 1 && positional.length !== 2) || (['switch', 'checkout'].includes(command) && positional.length > 1)) {
      return { kind: 'ambiguous', cwd, candidate: 'create' };
    }
    return { kind: 'create', cwd, ref };
  }
  if (unknown && (positional.length || command === 'worktree')) return { kind: 'ambiguous', cwd, candidate: 'create' };
  if (command === 'worktree') {
    if (!positional.length) return null;
    const item = positional[1] ?? positional[0];
    const target = positional[1] ? item.text : path.basename(item.text.replace(/[\\/]+$/, ''));
    if (item.dynamic) return { kind: 'ambiguous', cwd, candidate: 'create' };
    if (!issueRef(target)) return null;
    const exists = localBranch(cwd, target, deadline);
    if (exists === true) return null;
    if (!positional[1] && exists === false && worktreeGuessRemote(cwd, deadline) === false) return { kind: 'create', cwd, ref: target };
    return { kind: 'ambiguous', cwd, candidate: 'create' };
  }
  if (command === 'checkout' || command === 'switch' || command === 'wt') {
    if (!positional.length) return null;
    const target = positional[0];
    if (target.dynamic) return { kind: 'ambiguous', cwd, candidate: 'create' };
    if (!issueRef(target.text)) return null;
    if (localBranch(cwd, target.text, deadline) === true) return null;
    if (command === 'checkout') {
      try { if (statSync(path.resolve(cwd, target.text), { throwIfNoEntry: false })) return null; } catch {}
    }
    return { kind: 'ambiguous', cwd, candidate: 'create' };
  }
  return null;
}

function classify(words, cwd, deadline) {
  if (!words.length) return { action: null, changes: false };
  let i = 0, uncertain = false;
  while (i < words.length) {
    const word = words[i].text;
    if (assignment(word)) { if (!harmlessAssignments.has(word.slice(0, word.indexOf('='))) || words[i].dynamic) uncertain = true; i++; continue; }
    if (name(word) === 'sudo') {
      uncertain = true; i++;
      while (words[i]?.text.startsWith('-')) {
        const option = words[i++].text;
        if (['-u', '-g', '-h', '-p', '-C', '-D', '-R', '--user', '--group', '--host', '--chdir'].includes(option)) i++;
        if (option === '--') break;
      }
      continue;
    }
    if (name(word) === 'env' || name(word) === 'command') {
      const prefix = name(word); i++;
      if (prefix === 'command' && ['-v', '-V'].includes(words[i]?.text)) return { action: null, changes: false };
      if (words[i]?.text === '--') i++;
      else if (words[i]?.text.startsWith('-')) {
        uncertain = true;
        while (words[i]?.text.startsWith('-')) {
          const option = words[i++].text;
          if (prefix === 'env' && ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'].includes(option)) i++;
          if (option === '--') break;
        }
      }
      continue;
    }
    break;
  }
  if (words[i]?.dynamic) return { action: { kind: 'unresolved' }, changes: true };
  const executable = name(words[i]?.text ?? '');
  const args = words.slice(i + 1);
  const isStart = executable === 'issue-start' || executable === 'issue-start.mjs';
  const scriptIndex = executable === 'node' ? args.findIndex(w => name(w.text) === 'issue-start.mjs') : -1;
  if ((isStart || scriptIndex >= 0) && (isStart ? args : args.slice(scriptIndex + 1)).some(w => w.text === '--allow-pending-predecessors' && !w.dynamic)) return { action: { kind: 'override' }, changes: true };
  if ((isStart || scriptIndex >= 0) && (isStart ? args : args.slice(scriptIndex + 1)).some(w => w.dynamic)) return { action: { kind: 'unresolved' }, changes: true };
  if (isStart || scriptIndex >= 0) return supportedSegment(words, cwd)
    ? { action: null, changes: true }
    : { action: { kind: 'unresolved-managed', cwd }, changes: true };
  if (executable === 'cd' || executable === 'pushd' || executable === 'popd') return { cd: args, uncertain: true, action: null, changes: false };
  if (executable === 'wt' && args[0]?.text === 'switch') {
    const action = branchAction(cwd, args.slice(1), 'wt', deadline);
    return { action: uncertain && action?.kind === 'create' ? { ...action, kind: 'ambiguous', candidate: 'create' } : action, changes: true };
  }
  if (executable !== 'git') {
    if (!['pwd', 'cat', 'ls', 'printf', 'echo', ':', 'if', 'then', 'fi', 'time'].includes(executable) && !supportedSegment(words, cwd)) return { action: { kind: 'unresolved-managed', cwd }, changes: true };
    return { action: null, changes: false };
  }
  let j = 0, failed = false, dynamicDirectory = false;
  while (j < args.length && args[j].text.startsWith('-')) {
    const option = args[j++].text;
    if (option === '-C') {
      uncertain = true;
      const value = args[j++];
      if (!value) { failed = true; break; }
      if (value.dynamic) { uncertain = true; dynamicDirectory = true; continue; }
      if (dynamicDirectory && !path.isAbsolute(value.text)) continue;
      const next = directory(cwd, value.text);
      if (!next) { failed = true; break; }
      cwd = next;
    } else if (option.startsWith('-C')) { failed = true; break; }
    else if (['--git-dir', '--work-tree', '-c', '--config-env'].includes(option)) {
      uncertain = true;
      const value = args[j++];
      if (!value) failed = true;
      else if (['--git-dir', '--work-tree'].includes(option) && value.dynamic) dynamicDirectory = true;
    }
    else if (/^(--git-dir|--work-tree|--config-env)=/.test(option)) {
      uncertain = true;
      if (/^--(?:git-dir|work-tree)=/.test(option) && args[j - 1].dynamic) dynamicDirectory = true;
    }
    else { uncertain = true; }
  }
  if (failed) return { action: null, changes: false, unreachable: true };
  if (args[j]?.dynamic) return { action: { kind: 'unresolved' }, changes: true };
  const sub = args[j++]?.text;
  if (sub && !gitCommands.has(sub) && sub !== 'add') return { action: { kind: dynamicDirectory ? 'unresolved' : 'unresolved-managed', cwd }, changes: true };
  let action = null, switched = null, changes = !['status', 'log', 'show', 'diff', 'rev-parse', 'show-ref', 'ls-files', 'grep', 'describe', 'version', 'help'].includes(sub);
  if (sub === 'commit' || (sub === 'merge' && args.slice(j).some(w => w.text === '--continue'))) action = { kind: 'commit', cwd };
  else if (['switch', 'checkout', 'branch'].includes(sub)) {
    action = branchAction(cwd, args.slice(j), sub, deadline);
    const target = args[j];
    let plainSwitch = ['switch', 'checkout'].includes(sub) && args.length === j + 1 && target && !target.dynamic && !target.text.startsWith('-');
    if (plainSwitch && sub === 'checkout') {
      try { plainSwitch = !statSync(path.resolve(cwd, target.text), { throwIfNoEntry: false }); }
      catch { return { action: { kind: 'unresolved' }, changes: true }; }
    }
    if (plainSwitch && !uncertain && localBranch(cwd, target.text, deadline) === true) switched = { cwd, ref: target.text };
    changes = Boolean(action) || (sub !== 'branch' && !plainSwitch);
  } else if (sub === 'worktree' && args[j]?.text === 'add') {
    action = branchAction(cwd, args.slice(j + 1), 'worktree', deadline); changes = true;
  }
  if (dynamicDirectory && (changes || ['branch', 'switch', 'checkout'].includes(sub))) action = { kind: 'unresolved' };
  else if (uncertain && action && action.kind !== 'ambiguous') action = { ...action, kind: 'ambiguous', cwd, candidate: action.kind };
  return { action, changes, switched };
}

function discoverCandidates(words, cwd, deadline) {
  const commands = new Set(['commit', 'merge', 'branch', 'switch', 'checkout', 'worktree', 'status', 'log', 'show', 'diff', 'rev-parse', 'show-ref', 'ls-files', 'grep', 'describe', 'version', 'help']);
  if (['printf', 'echo', 'print'].includes(name(words[0]?.text ?? ''))) return [];
  for (let i = 0; i < words.length; i++) {
    const executable = name(words[i].text);
    if (!['git', 'wt'].includes(executable)) continue;
    const direct = classify(words.slice(i), cwd, deadline);
    const found = direct.nested ?? (direct.action ? [direct.action] : []);
    if (found.length) return found.map(action => action.kind === 'override' ? action : { ...action, kind: 'ambiguous', candidate: action.candidate ?? action.kind });
    if (executable !== 'git' || direct.unreachable) continue;
    const args = words.slice(i + 1);
    const index = args.findIndex(word => commands.has(word.text));
    if (index < 0) continue;
    const sub = args[index].text;
    const rest = args.slice(index + 1);
    let candidate = null;
    if (sub === 'commit' || (sub === 'merge' && rest.some(word => word.text === '--continue'))) candidate = 'commit';
    else if (['branch', 'switch', 'checkout'].includes(sub)) candidate = branchAction(cwd, rest, sub, deadline)?.kind;
    else if (sub === 'worktree' && rest[0]?.text === 'add') candidate = branchAction(cwd, rest.slice(1), 'worktree', deadline)?.kind;
    if (candidate) return [{ kind: 'ambiguous', cwd, candidate }];
  }
  return [];
}

function analyze(command, cwd, { deadline = Date.now() + 3500, worktree = () => null, managedPath = () => false } = {}) {
  if (typeof command !== 'string') return { actions: [], strict: false };
  const override = '--allow-pending-predecessors';
  if (command.includes(override)) return { actions: [{ kind: 'override' }], strict: false };
  let normalized = '', quote = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === 'ansi') {
      normalized += c;
      if (c === '\\' && i + 1 < command.length) normalized += command[++i];
      else if (c === "'") quote = '';
      continue;
    }
    if (!quote && c === '$' && command[i + 1] === "'") { normalized += "$'"; i++; quote = 'ansi'; continue; }
    if (c === '\\' && quote !== "'") {
      if (command[i + 1] === '\n') { i++; continue; }
      normalized += c;
      if (i + 1 < command.length && (quote !== '"' || '$`"\\'.includes(command[i + 1]))) normalized += command[++i];
      continue;
    }
    if ((c === "'" && quote !== '"') || (c === '"' && quote !== "'")) quote = quote ? '' : c;
    normalized += c;
  }
  if (normalized.includes(override) || tokenize(normalized).some(token => token.text?.includes(override) || (token.dynamic && token.text?.includes('--allow-pending-')))) return { actions: [{ kind: 'override' }], strict: false };
  if (typeof cwd !== 'string') return { actions: [], strict: false };
  const heredocInfo = extractQuotedHeredocs(command);
  const safeReadOnlyHeredoc = isSafeReadOnlyHeredoc(heredocInfo);
  const analysisSource = safeReadOnlyHeredoc ? heredocInfo.stripped : normalized;
  const documents = safeReadOnlyHeredoc ? { output: heredocInfo.stripped, nested: [] } : heredocs(normalized);
  const expanded = substitutions(documents.output);
  expanded.nested.push(...documents.nested);
  const tokens = tokenize(expanded.output);
  const segments = [];
  let words = [], targets = [], preceding = null, redirection = false, outputRedirect = false, unresolvedOutput = false, redirectTarget = '';
  for (const token of tokens) {
    if (!token.op) {
      if (redirectTarget) {
        if (redirectTarget === '>') {
          if (token.dynamic) unresolvedOutput = true;
          else targets.push(token.text);
        }
        redirectTarget = '';
      } else words.push(token);
      continue;
    }
    if (token.op === '<' || token.op === '>') { redirection = true; outputRedirect ||= token.op === '>'; redirectTarget = token.op; continue; }
    if (redirectTarget === '>') unresolvedOutput = true;
    segments.push({ words, targets, preceding, following: token.op, redirection, outputRedirect, unresolvedOutput });
    words = []; targets = []; preceding = token.op; redirection = false; outputRedirect = false; unresolvedOutput = false; redirectTarget = '';
  }
  if (redirectTarget === '>') unresolvedOutput = true;
  segments.push({ words, targets, preceding, following: null, redirection, outputRedirect, unresolvedOutput });
  const unsafeSyntax = safeReadOnlyHeredoc ? false : reinterpretedSyntax(normalized);
  const allWords = tokenize(analysisSource).filter(token => !token.op);
  // 셸 스크립트 실행 명령은 비관리 완화를 끄는 재해석 판정에서 뺀다. `-c` 문자열과 경로는 아래 명령 단위 판정에서 본다(#599).
  const plainWords = [], units = [];
  let unit = [];
  for (const token of [...tokenize(analysisSource), { op: 'end' }]) {
    if (!token.op) { unit.push(token); continue; }
    if (!shellScript(unit)) plainWords.push(...unit);
    units.push(unit);
    unit = [];
  }
  const hasUnsafeQuoted = safeReadOnlyHeredoc ? false : unsafeQuoted(command);
  const reinterpreted = hasUnsafeQuoted || unsafeSyntax || reinterpretedWords(allWords);
  if (!reinterpreted && command === expanded.output && !command.includes('\r') && isUnmanagedRead(segments, cwd, command)) {
    return { actions: [{ kind: 'unmanaged-read', cwd }], strict: false };
  }
  // 중괄호 확장 단어는 예전처럼 `{`·`}` 연산자가 든 명령과 같게 본다.
  // 안전한 읽기 전용 heredoc 도 관리 저장소에서는 기존 gate 판정을 유지한다(#611).
  const unsafe = reinterpreted || safeReadOnlyHeredoc || tokens.some(token => token.brace || (token.op && !['&&', ';', '\n'].includes(token.op)))
    || segments.some(segment => !supportedSegment(segment.words, cwd) || reinterpretedWords(segment.words));
  const nestedAction = action => {
    if (action.kind === 'commit' || action.kind === 'create') return { kind: 'ambiguous', cwd: action.cwd, candidate: action.kind };
    return action;
  };
  const actions = unsafeSyntax ? [] : expanded.nested.flatMap(text => shellActions(text, cwd, { deadline, worktree, managedPath }).map(nestedAction));
  if (unsafeSyntax || tokens.some(token => token.op === '>')) actions.push({ kind: 'unresolved-managed', cwd });
  if (unsafe && allWords.some(word => /^(?:-C|--(?:chdir|git-dir|work-tree)(?:=|$))/.test(word.text))) {
    actions.push({ kind: 'ambiguous', cwd });
  }
  let current = cwd, uncertain = false, stateChanged = false;
  // 위치 옵션이나 관리 저장소 경로가 보이면 비관리 위치 완화(#595)를 적용하지 않는다.
  const gitWord = text => /^(?:git(?:-.+)?|wt)$/.test(path.isAbsolute(text) ? name(text) : text);
  const locationOption = (text, index) => /^--(?:chdir|git-dir|work-tree|directory)(?:=|$)/.test(text)
    || (text === '-C' && allWords.slice(0, index).some(word => ['env', 'make', 'gmake'].includes(name(word.text))));
  // Git 은 명령 단위 맨 앞에서 전역 옵션 없이(`--no-pager` 만 허용) 셸을 실행하지 않는 하위 명령으로 부를 때만 완화한다(#603).
  // 래퍼·`-C`·`-c` 로 대상을 바꾸거나 alias·`rebase -x`·`submodule foreach`·`--upload-pack` 처럼 셸을 실행하는 Git,
  // `GIT_*` 환경 변수나 동적 단어(중괄호 확장 포함)가 함께 있는 Git 은 이전 판정을 따른다.
  const directGit = words => {
    const index = words.findIndex(word => gitWord(word.text));
    if (index < 0) return true;
    if (index > 0 || name(words[0].text) !== 'git' || words.slice(1).some(word => gitWord(word.text))) return false;
    // Git 은 모호하지 않은 long 옵션 약어(`--upl=…`)를 받으므로 접두어도 본다. `git grep -O` 는 셸 명령을 실행하고,
    // `--output` 은 같은 명령 안에서 `.git/config` 같은 파일을 쓴다.
    if (words.some(word => {
      const option = /^--([^=]+)/.exec(word.text)?.[1];
      return (option && ['upload-pack', 'receive-pack', 'exec', 'open-files-in-pager', 'output'].some(full => full.startsWith(option)))
        || (words.slice(1).find(item => item.text !== '--no-pager')?.text === 'grep' && /^-[^-]*O/.test(word.text));
    })) return false;
    let i = 1;
    while (words[i]?.text === '--no-pager') i++;
    const sub = words[i]?.text, editor = editorOptions[sub];
    if (editor && words.slice(i + 1).some(word => {
      const option = /^--([^=]+)/.exec(word.text)?.[1];
      return option ? editor.long.some(full => full.startsWith(option)) : Boolean(editor.short) && new RegExp(`^-[A-Za-z]*[${editor.short}]`).test(word.text);
    })) return false;
    return relaxedGit.has(sub);
  };
  // 같은 명령에서 `.git/config`·hook·`.gitattributes` 를 써 두면 뒤의 허용 하위 명령이 그 설정으로 셸을 실행할 수 있다.
  // 출력 리다이렉션과 파일 쓰기 명령이 Git 과 함께 있으면 완화하지 않는다. 다른 프로그램을 거친 쓰기는 확인하지 못한다.
  const writes = tokenize(analysisSource).some(token => token.op === '>') || units.some(words => words.some(word => fileWriters.has(name(word.text)))
    || (words.some(word => ['sed', 'perl'].includes(name(word.text))) && words.some(word => /^-[^-]*i/.test(word.text) || word.text.startsWith('--in-place'))));
  const gitRedirected = allWords.some(word => gitWord(word.text))
    && (writes || allWords.some(word => word.dynamic || gitVariable.test(word.text)) || !units.every(directGit));
  let strict = hasUnsafeQuoted || unsafeSyntax || reinterpretedWords(plainWords) || gitRedirected
    || allWords.some((word, index) => locationOption(word.text, index));
  const inspected = new Set(), switched = new Map();
  for (const [index, segment] of segments.entries()) {
    if (unsafe && !inspected.has(current)) { actions.push({ kind: 'managed-ambiguous', cwd: current }); inspected.add(current); }
    if (!strict && segment.words.some(word => (!word.dynamic || /^~(?:\/[^$`*?[~]*)?$/.test(word.text)) && managedPath(word.text, current))) strict = true;
    // `-c` 문자열은 앞의 `cd` 를 반영한 위치에서 다시 판정하고, 표준 입력을 읽는 경로(`/dev/stdin`)는 실행 내용을 확정할 수 없다(#599).
    const script = shellScript(segment.words);
    if (script?.inline != null) {
      const inner = analyze(script.inline, current, { deadline, worktree, managedPath });
      if (inner.strict) strict = true;
      actions.push(...inner.actions.map(nestedAction));
    } else if (script) {
      const resolved = path.resolve(current, script.path);
      let real = resolved;
      try { real = realpathSync(resolved); } catch {}
      if ([resolved, real].some(file => /^\/(?:dev|proc)(?:\/|$)/.test(file))) strict = true;
    }
    const result = classify(segment.words, current, deadline);
    const root = switched.size || result.switched ? worktree(current) : null;
    const ref = switched.get(root);
    if ((result.changes || segment.unresolvedOutput || (segment.outputRedirect && !segment.targets.length)) && ref) actions.push({ kind: 'create', cwd: current, ref });
    for (const target of segment.targets) actions.push({ kind: 'target', cwd: current, target, switched: new Map(switched) });
    if (result.switched && root) switched.set(root, result.switched.ref);
    if (result.changes && !result.action && !result.unreachable && name(segment.words[0]?.text ?? '') !== 'node') {
      actions.push({ kind: 'managed-ambiguous', cwd: current });
    }
    if (result.cd) {
      const args = result.cd[0]?.text === '--' ? result.cd.slice(1) : result.cd;
      const target = args[0];
      const explicit = target && (path.isAbsolute(target.text) || target.text.startsWith('./') || target.text.startsWith('../'));
      const bareCd = name(segment.words[0]?.text ?? '') === 'cd' && !process.env.CDPATH;
      const allowed = args.length === 1 && !target.dynamic && (explicit || bareCd);
      const next = allowed ? directory(current, target.text) : null;
      if (!next && segments.slice(index + 1).some(item => item.words.length)) actions.push({ kind: 'unresolved' });
      let logical = null;
      try { if (allowed) logical = realpathSync(path.resolve(current, target.text)); } catch {}
      uncertain = true;
      if (next && next === logical) current = next;
      continue;
    }
    const complex = segment.redirection || (segment.preceding && !['&&', ';', '\n'].includes(segment.preceding)) || (segment.following && !['&&', ';', '\n'].includes(segment.following));
    if (!result.action && !result.nested && !['printf', 'echo', 'print'].includes(name(segment.words[0]?.text ?? ''))
      && segment.words.some(word => ['cd', 'pushd', 'popd'].includes(name(word.text)))) uncertain = true;
    const found = result.nested ?? (result.action ? [result.action] : discoverCandidates(segment.words, current, deadline));
    for (let action of found) {
      if (!['override', 'unresolved', 'unresolved-managed', 'ambiguous'].includes(action.kind) && (complex || uncertain || stateChanged)) action = { ...action, kind: 'ambiguous', candidate: action.kind };
      actions.push(action);
    }
    if (result.changes) stateChanged = true;
  }
  return { actions, strict };
}

export function shellActions(command, cwd, options) {
  const { actions, strict } = analyze(command, cwd, options);
  return strict ? actions.map(action => ({ ...action, strict: true })) : actions;
}
