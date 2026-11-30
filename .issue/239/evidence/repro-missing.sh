#!/usr/bin/env bash
# 사용법: repro-missing.sh <watchdog.sh 경로>
# 850 닫힘 + 999 없는 번호, 릴리즈 있음, PR·워크트리 없음 → 완료가 선언되는지 본다
set -u
W=$1; R=$(mktemp -d); trap 'rm -rf "$R"' EXIT
mkdir -p "$R/bin"
cat > "$R/bin/herdr" <<'H'
#!/usr/bin/env bash
case "$1 $2" in "agent list") echo '{"result":{"agents":[{"workspace_id":"w9","name":"orch-1","pane_id":"p1","agent_status":"idle"}]}}';; esac
H
cat > "$R/bin/gh" <<'G'
#!/usr/bin/env bash
case "$1 $2" in
  "issue list") echo "850:CLOSED";;
  "issue view") case "$3" in 850) echo CLOSED;; *) echo "GraphQL: Could not resolve to an issue or pull request with the number of $3. (repository.issue)" >&2; exit 1;; esac;;
  "release view") echo "v9.9.9 https://example.test/releases/v9.9.9";;
esac
G
chmod +x "$R/bin/"*
git init -q --bare "$R/origin.git"; git init -q -b main "$R/repo"
git -C "$R/repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
git -C "$R/repo" remote add origin "$R/origin.git"; git -C "$R/repo" push -q origin main
PATH="$R/bin:$PATH" bash "$W" --repo "$R/repo" --version 9.9.9 --orch orch-1 --workspace w9 --interval 1 --issues 850,999 --rounds 3 >/dev/null 2>&1
echo "exit=$?"
D=$R/repo/.issue/watchdog
if [ -f "$D/DONE" ]; then echo "DONE: 생성됨"; else echo "DONE: 없음"; fi
echo "--- status.txt (마지막 회차)"
grep -E '^(조회 오류|  #)' "$D/status.txt"
