#!/bin/sh
# #302 재현. 저장소 루트에서 sh .issue/302/repro.sh
set -u
ROOT=$(pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

echo "## 1. 손상 사용자 설정에서 issue-create mode"
mkdir -p "$T/home/.issue"; echo '{"issue":' > "$T/home/.issue/settings.json"
HOME="$T/home" node "$ROOT/skills/issue-create/scripts/issue-create.mjs" mode >"$T/out" 2>&1; code=$?
echo "exit=$code lines=$(wc -l <"$T/out") stack=$(grep -c '^    at ' "$T/out")"
head -1 "$T/out" | sed "s#$T#<tmp>#g"

echo
echo "## 2. 세 스킬이 읽는 저장소 설정 (git.baseBranch)"
probe() {
  dir=$1
  common=$(cd "$dir" && node --input-type=module -e "const m = await import('$ROOT/skills/issue-start/scripts/issue-common.mjs'); console.log(m.readProjectSettings(process.cwd()).git?.baseBranch ?? '-')" 2>&1 | tail -1)
  review=$(cd "$dir" && node "$ROOT/skills/issue-review/scripts/issue-review.mjs" target --issue 1 2>&1 | grep -E '^BASE=|기준 브랜치|ERROR|SETTINGS' | head -1)
  version=$(cd "$dir" && node --input-type=module -e "const m = await import('$ROOT/skills/issue-version/scripts/issue-version.mjs'); console.log(m.baseBranch(m.repoRoot()))" 2>&1 | tail -1)
  echo "  common=$common | review=$review | version=$version"
}
seed() { mkdir -p "$1/.issue"; printf '{"git":{"baseBranch":"%s"}}\n' "$2" > "$1/.issue/settings.json"; }

git init -q -b trunk "$T/main"
(cd "$T/main" && printf '.issue/\n' > .gitignore && git add . && git commit -qm init && git branch -q other)
seed "$T/main" trunk
git -C "$T/main" worktree add -q "$T/wt" other
mkdir -p "$T/wt/sub"
echo "주 체크아웃:";        probe "$T/main"
echo "linked worktree:";   probe "$T/wt"
echo "worktree 하위 폴더:"; probe "$T/wt/sub"

git clone -q --bare "$T/main" "$T/bare.git"
git -C "$T/bare.git" worktree add -q "$T/b1" trunk
git -C "$T/bare.git" worktree add -q "$T/b2" other
(cd "$T/b1" && node --input-type=module -e "const m = await import('$ROOT/skills/issue-start/scripts/issue-common.mjs'); m.writeProjectSettings(process.cwd(), { git: { baseBranch: 'trunk' } })")
echo "bare 주 저장소의 워크트리 b1 에서 writeProjectSettings 로 기록(trunk) 후:"
echo " b1:"; probe "$T/b1"
echo " b2:"; probe "$T/b2"

echo
echo "## 3. 손상 저장소 설정에서 issue-review·issue-version"
echo '{"git":' > "$T/main/.issue/settings.json"
(cd "$T/main" && node "$ROOT/skills/issue-review/scripts/issue-review.mjs" target --issue 1 >"$T/out" 2>&1); echo "review exit=$? $(grep -m1 -E 'SETTINGS|^BASE=|ERROR' "$T/out" | sed "s#$T#<tmp>#g")"
(cd "$T/main" && node "$ROOT/skills/issue-version/scripts/issue-version.mjs" current >"$T/out" 2>&1); echo "version exit=$? $(grep -m1 -E 'SETTINGS|ERROR|^[A-Z_]+=' "$T/out" | sed "s#$T#<tmp>#g")"

echo
echo "## 4. gh-env.sh 폴백: 확인 뒤 다른 프로세스가 만든 설정"
mkdir -p "$T/sh/bin" "$T/sh/home"
for tool in sh uname grep cat cp mv rm date sed tr head dirname ln; do
  f=$(command -v $tool) && ln -s "$f" "$T/sh/bin/$tool"
done
cat > "$T/sh/bin/mkdir" <<EOF
#!$(command -v sh)
$(command -v mkdir) "\$@"
[ -f "$T/sh/home/.issue/settings.json" ] || printf '{"worktree":{"layout":"children"}}\n' > "$T/sh/home/.issue/settings.json"
EOF
chmod +x "$T/sh/bin/mkdir"
HOME="$T/sh/home" PATH="$T/sh/bin" sh "$ROOT/skills/gh-setup/scripts/gh-env.sh" detect >/dev/null 2>&1
echo "worktree 키 보존: $(grep -c '"worktree"' "$T/sh/home/.issue/settings.json")"
