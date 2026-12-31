#!/bin/sh
# Switches on the git hooks in .githooks/ for this clone of orc, and for no other repo. `make hooks` starts it.
# All worktrees of a clone share the setting.
set -eu
cd "$(dirname "$0")/.."

fail() {
  printf 'make hooks: %s Nothing was changed.\n' "$1" >&2
  exit 1
}

# In a copy of the files below another repo, `git config --local` would change that repo.
if [ "$(git rev-parse --show-toplevel 2>/dev/null)" != "$(pwd -P)" ] ||
  ! git ls-files --error-unmatch .githooks/commit-msg .githooks/pre-commit .githooks/pre-push \
    scripts/commit-message.sh scripts/gitleaks.sh >/dev/null 2>&1; then
  fail "$(pwd -P) is not the root of a clone of orc."
fi

current=$(git config --get core.hooksPath || true)
if [ "$current" != .githooks ]; then
  if [ -n "$current" ]; then
    fail "core.hooksPath is \"$current\" already, and .githooks would switch those hooks off."
  fi
  hooks="$(git rev-parse --git-common-dir)/hooks"
  for hook in "$hooks"/*; do
    case "$hook" in *.sample) continue ;; esac
    if [ -f "$hook" ] && [ -x "$hook" ]; then
      fail "$hook is active, and .githooks would switch it off."
    fi
  done
fi

scripts/gitleaks.sh install
git config --local core.hooksPath .githooks
echo 'The hooks commit-msg, pre-commit and pre-push are on for this clone and all its worktrees.'
