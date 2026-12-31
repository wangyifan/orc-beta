#!/bin/sh
# Checks the first line of commit messages, because semantic-release makes the version from it.
# docs/development.md says what each type does.
#
# usage: commit-message.sh file <file>          checks one message, as the hook commit-msg
#        commit-message.sh range <revisions>    checks the commits of a branch, such as main..HEAD
set -eu
types='feat|fix|perf|docs|test|refactor|build|ci|chore'

matches() {
  printf '%s\n' "$1" | LC_ALL=C grep -Eq "$2"
}

# Prints why the message is wrong, or nothing.
problem_of() {
  first=$(printf '%s\n' "$1" | sed -n 1p)
  if matches "$first" "^($types)(\([^()]+\))?!?: [^ ]"; then return; fi
  case "$first" in
    # git writes these. semantic-release reads the commits that a merge brings, and not the merge itself.
    "Merge branch '"* | "Merge branches '"* | "Merge remote-tracking branch"* | "Merge commit '"* | "Merge tag '"*) return ;;
    'Merge pull request #'*) return ;;
    'fixup! '* | 'squash! '* | 'amend! '*)
      if [ "$2" = range ]; then echo 'Join it with its commit before the merge: git rebase --interactive --autosquash'; fi
      return
      ;;
    # semantic-release knows a revert only with the hash of one commit and a dot.
    'Revert "'*)
      if matches "$1" '^This reverts commit [0-9a-f]{7,64}\.'; then return; fi
      echo 'A revert needs the line of git, "This reverts commit <hash>.". Without it, or for a merge, use a type.'
      ;;
    # semantic-release does not know this form of a newer git, so the change would come back without a release.
    'Reapply "'*) echo 'Use the type of the change that comes back.' ;;
    *) echo 'The first line has the wrong form.' ;;
  esac
}

show_form() {
  cat >&2 <<'END'

The first line must be: <type>(<scope>)!: <text>
The scope and the "!" are optional. The type decides the next version:

  feat                                    something new that a user notices: 0.1.0 to 0.2.0
  fix, perf                               a repair or more speed that a user notices: 0.1.0 to 0.1.1
                                          Also a change of README.md, docs/ or examples/ that a reader
                                          notices: fix(readme), fix(docs)
  docs, test, refactor, build, ci, chore  a user or reader notices nothing: no release
                                          docs is for .claude/, CLAUDE.md and comments in the code
  feat!, fix!                             a user must change something: 0.1.0 to 0.2.0
                                          Or add a footer: BREAKING CHANGE: <what to change>

Example: feat(web): stop the turn with Escape
END
}

command="${1:-}"
if [ $# != 2 ]; then command=''; fi
case "$command" in
  file)
    # The file still has the comments of the editor.
    message=$(git stripspace --strip-comments <"$2")
    # git refuses an empty message by itself.
    if [ -z "$message" ]; then exit 0; fi
    problem=$(problem_of "$message" file)
    if [ -n "$problem" ]; then
      printf 'commit-msg: "%s"\n%s\n' "$(printf '%s\n' "$message" | sed -n 1p)" "$problem" >&2
      show_form
      exit 1
    fi
    ;;
  range)
    commits=$(git rev-list --reverse "$2" --)
    count=0 wrong=0
    for commit in $commits; do
      count=$((count + 1))
      problem=$(problem_of "$(git log -1 --format=%B "$commit")" range)
      if [ -n "$problem" ]; then
        wrong=$((wrong + 1))
        printf '%s\n  %s\n' "$(git log -1 --format='%h "%s"' "$commit")" "$problem" >&2
      fi
    done
    if [ "$wrong" != 0 ]; then
      show_form
      printf '\n%s of %s commits in %s have a wrong message.\n' "$wrong" "$count" "$2" >&2
      exit 1
    fi
    echo "$count commits in $2 have the right form."
    ;;
  *)
    echo 'usage: commit-message.sh file <file> | range <revisions>' >&2
    exit 1
    ;;
esac
