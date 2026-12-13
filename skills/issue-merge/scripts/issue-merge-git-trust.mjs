/*
 * 호스트의 git 이 무엇을 실행할지 확신할 수 있는 설정과 환경만 받는다. 목록에 없으면 거부한다.
 * `writable(path)` 는 모델 명령이 그 경로를 바꿀 수 있는지 답한다.
 */

// 값이 프로그램이나 다른 설정 위치를 가리키지 않는 키. `section` 또는 subsection 이 있는 `section.*`.
const ANY = '*';
const DATA_KEYS = new Map(Object.entries({
  // git 은 내장 명령을 가리는 alias 를 무시한다. resolver 와 --continue 는 내장 명령만 부른다.
  alias: ANY,
  advice: ANY, apply: ANY, blame: ANY, clean: ANY, color: ANY, 'color.*': ANY, column: ANY, feature: ANY,
  fetch: ANY, format: ANY, grep: ANY, http: ANY, 'http.*': ANY, i18n: ANY, index: ANY, log: ANY, pack: ANY,
  pretty: ANY, push: ANY, rebase: ANY, rerere: ANY, stash: ANY, status: ANY, transfer: ANY, versionsort: ANY,
  am: 'threeway keepcr',
  branch: 'sort autosetupmerge autosetuprebase',
  'branch.*': 'merge rebase description vscode-merge-base github-pr-owner-number gh-merge-base',
  checkout: 'workers defaultremote guess thresholdforparallelism',
  commit: 'gpgsign verbose cleanup template status',
  core: 'repositoryformatversion filemode bare logallrefupdates ignorecase precomposeunicode symlinks autocrlf eol safecrlf '
    + 'quotepath untrackedcache preloadindex fsync fsyncmethod fsyncobjectfiles compression loosecompression bigfilethreshold '
    + 'abbrev longpaths protecthfs protectntfs commitgraph multipackindex whitespace sharedrepository trustctime checkstat '
    + 'warnambiguousrefs splitindex sparsecheckout sparsecheckoutcone fscache manyfiles excludesfile attributesfile hookspath '
    + 'notesref commentchar commentstring packedgitlimit packedgitwindowsize deltabasecachelimit hidedotfiles',
  credential: 'usehttppath username interactive',
  'credential.*': 'usehttppath username interactive',
  diff: 'algorithm renames renamelimit colormoved colormovedws mnemonicprefix noprefix context interhunkcontext '
    + 'indentheuristic submodule statgraphwidth tool guitool wserrorhighlight suppressblankempty relative orderfile',
  'diff.*': 'binary xfuncname funcname wordregex algorithm',
  difftool: 'prompt',
  extensions: 'worktreeconfig objectformat refstorage preciousobjects partialclone relativeworktrees compatobjectformat noop',
  'filter.*': 'required',
  gc: 'auto autopacklimit autodetach writecommitgraph cruftpacks reflogexpire reflogexpireunreachable pruneexpire '
    + 'aggressivewindow aggressivedepth',
  github: 'user',
  gpg: 'format mintrustlevel',
  'gpg.*': 'mintrustlevel allowedsignersfile revocationfile',
  help: 'autocorrect format',
  include: 'path',
  'includeif.*': 'path',
  init: 'defaultbranch defaultobjectformat defaultrefformat',
  interactive: 'singlekey',
  lfs: 'repositoryformatversion url pushurl locksverify concurrenttransfers fetchinclude fetchexclude',
  'lfs.*': 'access locksverify',
  maintenance: 'auto strategy repo',
  'maintenance.*': 'enabled schedule',
  merge: 'conflictstyle ff log renames renamelimit stat tool guitool verbosity autostash directoryrenames branchdesc suppressdest',
  mergetool: 'keepbackup prompt writetotemp',
  protocol: 'version',
  'protocol.*': 'allow',
  pull: 'rebase ff',
  'remote.*': 'url pushurl fetch push mirror prune prunetags tagopt skipdefaultupdate skipfetchall promisor '
    + 'partialclonefilter proxy gh-resolved followremotehead',
  safe: 'directory barerepository',
  submodule: 'recurse fetchjobs',
  tag: 'gpgsign sort forcesignannotated',
  'url.*': 'insteadof pushinsteadof',
  user: 'name email signingkey useconfigonly',
  worktree: 'guessremote userelativepaths',
  worktrunk: 'default-branch',
}).map(([shape, names]) => [shape, names === ANY ? ANY : new Set(names.split(' '))]));

// git-lfs 가 설치하는 값. PATH 의 git-lfs 만 부른다.
const LFS_FILTERS = new Set(['git-lfs clean -- %f', 'git-lfs smudge -- %f', 'git-lfs smudge --skip -- %f', 'git-lfs filter-process', 'git-lfs filter-process --skip']);
// git 에 딸린 helper. 점검을 마친 PATH 와 git exec-path 에서만 찾는다. macOS 는 osxkeychain 을 시스템 설정에 둔다.
const BUNDLED_HELPER = /^(store|cache( --timeout=\d+)?|osxkeychain|manager|manager-core|libsecret)$/;
// 기본값으로 흔히 쓰는 editor·pager 이름. 점검을 마친 PATH 에서만 찾는다.
const PATH_PROGRAMS = new Set([':', 'true', 'false', 'cat', 'less', 'more', 'most', 'vi', 'vim', 'nvim', 'nano', 'pico', 'ed', 'emacs', 'micro', 'hx', 'helix', 'code', 'code-insiders', 'cursor', 'delta', 'diff-so-fancy']);
const SHELL_SYNTAX = /[;&|<>()$`\\"'*?[\]{}#\n]/;

const DIRECT_ENV = new Set(['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SSH']);
const SHELL_ENV = new Set(['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_PAGER', 'EDITOR', 'VISUAL', 'PAGER']);
const DATA_ENV = /^GIT_((AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|TERMINAL_PROMPT|OPTIONAL_LOCKS|MERGE_AUTOEDIT|NO_REPLACE_OBJECTS|LITERAL_PATHSPECS|CEILING_DIRECTORIES|ADVICE|PROGRESS_DELAY|FLUSH|HTTP_USER_AGENT|LFS_SKIP_SMUDGE)$/;

function programRules(writable) {
  // git 은 셸 없이 실행하는 값의 `~` 를 펼치지 않고 워크트리 기준 상대 경로로 읽는다. 그래서 `/` 만 받는다.
  const fixed = (file) => file.startsWith('/') && !writable(file);
  // git 이 셸 없이 실행한다. 공백이 있는 경로도 프로그램 하나다.
  const direct = (value) => value === '' || fixed(value);
  // git 이 셸로 실행한다. 인자는 다른 파일을 부를 수 있어 받지 않는다.
  const single = (value) => !SHELL_SYNTAX.test(value) && !/\s/.test(value) && fixed(value);
  const viewer = (value) => {
    if (value === '') return true;
    if (SHELL_SYNTAX.test(value)) return false;
    const [program, ...args] = value.trim().split(/\s+/);
    return (PATH_PROGRAMS.has(program) || fixed(program)) && args.every((arg) => /^-[A-Za-z0-9-]*$/.test(arg));
  };
  const helper = (value) => {
    if (value === '' || BUNDLED_HELPER.test(value)) return true;
    if (SHELL_SYNTAX.test(value)) return false;
    const [program, ...args] = value.replace(/^!/, '').split(/\s+/);
    if (!fixed(program)) return false;
    return args.length === 0 || (/\/(gh|glab)$/.test(program) && args.join(' ') === 'auth git-credential');
  };
  return { fixed, direct, single, viewer, helper };
}

// 모델 결과를 읽는 git 에 넘기는 환경. push 의 인증 helper 와 issue 도구가 읽는 변수는 남긴다.
const KEPT_ENV = /^(PATH|HOME|USER|LOGNAME|LANG|LANGUAGE|LC_\w+|TZ|TMPDIR|TERM|XDG_\w+|SSH_AUTH_SOCK|DBUS_SESSION_BUS_ADDRESS|(https?|all|no)_proxy|(HTTPS?|ALL|NO)_PROXY|GH_(TOKEN|HOST|CONFIG_DIR|ENTERPRISE_TOKEN)|GITHUB_TOKEN|(ISSUE|SAMSARA|CLAUDE|CODEX)_\w+|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE))$/;
// 외부 프로그램을 부르는 설정을 끈다. filter 를 끈 저장소에 filter 대상 파일이 없다는 것은 배치 점검이 확인한다.
const OVERRIDES = [['core.fsmonitor', 'false'], ['filter.lfs.clean', ''], ['filter.lfs.smudge', ''], ['filter.lfs.process', ''], ['filter.lfs.required', 'false']];

export function controlledGitEnv(env) {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => KEPT_ENV.test(name))),
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_CONFIG_COUNT: String(OVERRIDES.length),
    ...Object.fromEntries(OVERRIDES.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

/** 허용할 수 없는 첫 환경 변수 이름. 없으면 null. */
export function untrustedGitEnv(env, { writable }) {
  const { fixed, direct, viewer } = programRules(writable);
  return Object.keys(env).find((name) => {
    if (env[name] === undefined) return false;
    // 로더는 빈 항목과 상대 항목을 cwd 에서 찾는다. 호스트 git 의 cwd 는 워크트리다.
    if (/^(LD|DYLD)_/.test(name)) return env[name] !== '' && !env[name].split(/[\s:;]/).every(fixed);
    if (DIRECT_ENV.has(name)) return !direct(env[name]);
    if (SHELL_ENV.has(name)) return !viewer(env[name]);
    return name.startsWith('GIT_') && !DATA_ENV.test(name);
  }) ?? null;
}

/** 허용할 수 없는 첫 설정 키. 없으면 null. `entries` 는 `git config --list` 의 [키, 값] 이다. */
export function untrustedGitConfig(entries, { writable }) {
  const { direct, single, viewer, helper } = programRules(writable);
  const boolean = (value) => /^(true|false|yes|no|on|off|1|0)?$/i.test(value);
  const remotes = new Set(entries.map(([key]) => key.match(/^remote\.(.+)\.url$/)?.[1]).filter(Boolean));
  const remoteName = (value) => value === '.' || remotes.has(value);
  // 호스트 git 에서는 이름이 lfs 인 filter 만 끄므로 다른 이름은 받지 않는다.
  const lfs = (value, key) => key.startsWith('filter.lfs.') && LFS_FILTERS.has(value);
  const rules = {
    'core.fsmonitor': boolean,
    'core.editor': viewer,
    'core.pager': viewer,
    'sequence.editor': viewer,
    'core.askpass': direct,
    'core.gitproxy': single,
    'core.sshcommand': single,
    'credential.helper': helper,
    'credential.*.helper': helper,
    'gpg.program': single,
    'gpg.*.program': single,
    'gpg.*.defaultkeycommand': single,
    'remote.*.receivepack': single,
    'remote.*.uploadpack': single,
    'remote.pushdefault': remoteName,
    'branch.*.remote': remoteName,
    'branch.*.pushremote': remoteName,
    'filter.*.clean': lfs,
    'filter.*.smudge': lfs,
    'filter.*.process': lfs,
  };
  return entries.find(([key, value]) => {
    const parts = key.split('.');
    const section = parts[0];
    const name = parts.at(-1);
    const shape = parts.length === 2 ? section : `${section}.*`;
    if (section === 'pager' && parts.length === 2) return !boolean(value) && !viewer(value);
    const rule = rules[`${shape}.${name}`];
    if (rule) return !rule(value, key);
    const names = DATA_KEYS.get(shape);
    return !(names === ANY || names?.has(name));
  })?.[0] ?? null;
}
