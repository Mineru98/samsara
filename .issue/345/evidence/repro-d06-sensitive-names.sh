#!/usr/bin/env bash
# D06 재현: 민감 파일명이 commit-check 에서 sensitive 로 분류되는지, 환경 cache 거부 목록과 같은 판정인지
set -u; REPO=$1; W=$2
case "$W" in /tmp/*|/home/*) ;; *) echo bad workdir; exit 9;; esac
rm -rf "${W:?}"; mkdir -p "$W/home" "$W/r"; export HOME="$W/home" GIT_CONFIG_GLOBAL="$W/home/.gitconfig" GIT_CONFIG_SYSTEM=/dev/null
git config --global user.email q@q.invalid; git config --global user.name q; git config --global init.defaultBranch main
cd "$W/r" || exit 9; git init -q; echo base > README.md; git add .; git commit -qm base
for f in .npmrc .git-credentials .aws/credentials terraform.tfvars kubeconfig .kube/config src/app.js; do mkdir -p "$(dirname "$f")"; echo "k=v" > "$f"; git add -f "$f"; done
node "$REPO/skills/issue-start/scripts/issue-start.mjs" commit-check | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const e of j.scope.entries)console.log("commit-check",e.path,e.classification);console.log("secrets.status="+j.secrets.status)})'
node --input-type=module -e "const m=await import('$REPO/skills/issue-start/scripts/worktree-environment.mjs');for(const p of ['.npmrc','.git-credentials','.aws/credentials','terraform.tfvars','kubeconfig','.kube/config','src/app.js'])console.log('cache-deny',p,m.cacheEntryProblem(p)==='denied')"
