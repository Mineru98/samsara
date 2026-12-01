#!/usr/bin/env bash
# explore I3 재현: 커밋 뒤 staged 가 빈 상태에서 issue-start commit-check (staged) 와 issue-end commit-check (range) 비교
set -u; REPO=$1; W=$2
case "$W" in /tmp/*|/home/*) ;; *) echo bad workdir; exit 9;; esac
rm -rf "${W:?}"; mkdir -p "$W/home"; export HOME="$W/home" GIT_CONFIG_GLOBAL="$W/home/.gitconfig" GIT_CONFIG_SYSTEM=/dev/null
git config --global user.email q@q.invalid; git config --global user.name q; git config --global init.defaultBranch main
git init -q --bare "$W/origin.git"; git init -q "$W/r"; cd "$W/r" || exit 9
echo base > README.md; git add .; git commit -qm base; git remote add origin "$W/origin.git"; git push -q origin main; git remote set-head origin main
git checkout -qb feat/21-x
echo "x=$(printf '%s_%s' ghp abcdefghijklmnopqrstuvwxyz0123456789)" > a.txt; echo 'A=1' > .env; git add -f a.txt .env; git commit -qm work
sm(){ node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log("source="+j.source,"status="+j.secrets.status,"targets="+j.secrets.targets,"findings="+j.secrets.findings.length,"requiresApproval="+j.requiresApproval)})'; }
echo "--- I3 issue-start commit-check (staged, 커밋 뒤 빈 index)"; node "$REPO/skills/issue-start/scripts/issue-start.mjs" commit-check 21 | sm
echo "--- I2 issue-end commit-check (range origin/main...HEAD)"; node "$REPO/skills/issue-end/scripts/issue-end.mjs" commit-check --issue 21 --base main | sm
