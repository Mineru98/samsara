#!/usr/bin/env bash
set -u
set -o pipefail
source_root="$HOME"/Documents/Github/samsara-issue-456/skills
scratch=$(mktemp -d /tmp/issue-456-rolecheck.XXXXXXXX) || exit 1
printf 'scratch=%s\n' "$scratch"
printf 'utc='; date -u +%FT%TZ
codex --version
bwrap --version
printf 'Role/model invocation is prohibited if the isolation preflight fails. Empty homes contain no credentials; authentication is not tested.\n'

while IFS='|' read -r skill role task; do
  case_dir="$scratch/$skill-$role"
  home="$case_dir/home"
  repo="$case_dir/repo"
  mkdir -p "$home/.agents/skills" "$home/.codex" "$repo" || exit 1
  cp -a "$source_root/$skill" "$home/.agents/skills/$skill" || exit 1
  git -C "$repo" init -q || exit 1
  printf '\n=== %s/%s ===\n' "$skill" "$role"
  printf 'planned task: %s\n' "$task"
  printf 'installed skills: '
  find "$home/.agents/skills" -mindepth 1 -maxdepth 1 -printf '%f '
  printf '\nsource and installed role SHA-256:\n'
  sha256sum "$source_root/$skill/agents/roles/$role.toml" "$home/.agents/skills/$skill/agents/roles/$role.toml"
  printf 'command: HOME=%q CODEX_HOME=%q codex sandbox -c %q -- /bin/pwd (cwd=%q)\n' "$home" "$home/.codex" 'sandbox_mode="workspace-write"' "$repo"
  (cd "$repo" && HOME="$home" CODEX_HOME="$home/.codex" codex sandbox -c 'sandbox_mode="workspace-write"' -- /bin/pwd) 2>&1
  status=$?
  printf 'preflight exit=%s\n' "$status"
  if [ "$status" -ne 0 ]; then
    printf 'RESULT: UNVERIFIED; sandbox failed, role and model not invoked; role performance and authentication not tested.\n'
  else
    printf 'RESULT: UNVERIFIED; sandbox passed, but this script does not invoke the model. A separate role execution is required.\n'
  fi
done <<'CASES'
issue-create|neji-verifier|Classify a synthetic backend change using actual diff content.
issue-start|neji-verifier|Check Git repository and Node version from command output.
issue-end|neji-verifier|Judge whether synthetic before and after evidence and report are complete.
issue-merge|neji-verifier|Judge synthetic three-tree test outcomes using the role verdict table.
issue-merge|shikamaru-merge-analyst|Analyze a temporary worktree and distinguish missing issue, evidence, and CI facts.
issue-merge|itachi-merge-critic|Critique a synthetic merge plan that closes an issue before verification.
issue-merge|yamato-merge-resolver|Resolve a synthetic two-sided conflict in a temporary repository without staging or committing.
CASES
