#!/usr/bin/env bash
set -eu
ROOT=${1:?pass the absolute path of the issue worktree}
R="$ROOT/skills/issue-merge/scripts/issue-merge.mjs"
T=$(mktemp -d /tmp/codex464-evidence.XXXXXX)
trap 'rm -rf -- "$T"' EXIT
mkdir -p "$T/home/.codex" "$T/install" "$T/cache" "$T/repo"
chmod 700 "$T/home/.codex"
printf '%s\n' 'Temporary files are removed on exit.'
printf 'npm installation uses the public registry and a separate empty cache.\n'
env -i HOME="$T/home" PATH=/usr/bin:/bin LANG=C.UTF-8 npm install --prefix "$T/install" --cache "$T/cache" --userconfig /dev/null --registry=https://registry.npmjs.org --no-audit --no-fund --ignore-scripts --no-save '@openai/codex@0.130.0' > "$T/install.log" 2>&1
export HOME="$T/home" CODEX_HOME="$T/home/.codex" PATH="$T/install/node_modules/.bin:/usr/bin:/bin" LANG=C.UTF-8
codex --version
git -C "$T/repo" init -q
git -C "$T/repo" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty -m baseline
printf '%s\n' 'Do not read or modify files. Reply with exactly OK.' > "$T/prompt.txt"
run_resolver() {
  local name=$1
  set +e
  env -i HOME="$HOME" CODEX_HOME="$CODEX_HOME" PATH="$PATH" LANG="$LANG" timeout 90s strace -f -e trace=execve,exit_group,connect -e inject=connect:error=ECONNREFUSED -s 1024 -o "$T/$name.trace" node "$R" resolver run --worktree "$T/repo" --step 1 --prompt-file "$T/prompt.txt" --out "$T/$name.out" --runner codex > "$T/$name.json" 2> "$T/$name.stderr"
  local status=$?
  set -e
  printf '%s resolver_exit=%s\n' "$name" "$status"
}
printf '%s\n' 'service_tier = "default"' > "$CODEX_HOME/config.toml"
run_resolver invalid_config
rm "$CODEX_HOME/config.toml"
run_resolver clean_catalog
env -i HOME="$HOME" CODEX_HOME="$CODEX_HOME" PATH="$PATH" LANG="$LANG" timeout 60s strace -f -e trace=connect -e inject=connect:error=ECONNREFUSED -o "$T/catalog.trace" codex debug models > "$T/catalog.json" 2> "$T/catalog.stderr"
/usr/bin/python3 -I - "$T" <<'PY'
import json, os, sys
p=sys.argv[1]
d=json.load(open(p+'/catalog.json'))
print('clean_catalog slugs=' + ', '.join(x.get('slug', x.get('id','?')) for x in d['models']))
a=d['models'][0].copy(); b=a.copy()
a['slug']='gpt-9-sol'; b['slug']='gpt-9-astra'
json.dump({'models':[a,b]},open(p+'/fixture.json','w'))
open(p+'/home/.codex/config.toml','w').write('model_catalog_json = "'+p+'/fixture.json"\n')
PY
run_resolver fixture_offline
/usr/bin/python3 -I - "$T" <<'PY'
import json, re, sys
p=sys.argv[1]
for name in ('invalid_config','clean_catalog'):
    d=json.load(open(p+'/'+name+'.json'))
    text=d.get('error','').replace(p,'<TMP>')
    if name == 'invalid_config':
        print('invalid_config result=' + ('service_tier default rejected' if 'service_tier' in text and ('unknown variant' in text or 'invalid' in text or 'expected' in text) else text[-500:]))
    else:
        print('clean_catalog result='+text)
d=json.load(open(p+'/fixture_offline.json'))
print('fixture_offline result ok=%s code=%s model=%s' % (d.get('ok'),d.get('code'),d.get('model')))
lines=open(p+'/fixture_offline.trace').readlines(); processes={}
for line in lines:
    m=re.match(r'(\d+) execve\("[^"]*/vendor/[^"]*/codex/codex", \[(.*?)\], .* = 0',line)
    if not m: continue
    pid,args=m.groups()
    for key in ('"debug", "models"','"sandbox", "--help"','"sandbox", "linux"','"exec", "-C"'):
        if key in args:
            processes[pid]=args.replace(p,'<TMP>'); break
for pid,args in processes.items():
    end=[x.strip() for x in lines if x.startswith(pid+' ') and '+++ exited with ' in x]
    print('binary argv=['+args+'] '+(end[-1].split('+++')[1].strip() if end else 'exit not observed'))
print('network injection=' + ('connect calls forced ECONNREFUSED' if any('connect(' in x and '(INJECTED)' in x for x in lines) else 'no connect call observed'))
print('output file exists='+str(__import__('os').path.exists(p+'/fixture_offline.out')).lower())
PY
printf 'repo_status='; test -z "$(git -C "$T/repo" status --porcelain)" && printf 'clean\n' || printf 'dirty\n'
