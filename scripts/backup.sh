#!/bin/sh
# Makes a snapshot of the home of orc ($ORC_HOME, or ~/.orc) in <directory>/<YYYY-MM-DD_HHMMSS>/, and keeps the newest 30.
# Files that did not change are hard links to the last snapshot, so they need no more space.
# The worktrees of the workers are not in it. docs/runbook.md has the setup and the restore.
#
# usage: backup.sh <directory>      (needs rsync and flock)
set -eu
export LC_ALL=C
keep=30

fail() {
  printf 'backup.sh: %s\n' "$1" >&2
  exit 1
}

# The names of the complete snapshots, the oldest first. They have no spaces.
snapshots() {
  for path in "$directory"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9]$1; do
    if [ -d "$path" ] && [ ! -L "$path" ]; then echo "${path##*/}"; fi
  done
}

# A directory without write permission would keep its files. The files keep their rights, because other snapshots share them.
remove() {
  { find "$directory/$1" -type d ! -perm -700 -exec chmod u+rwx {} \; && rm -rf "${directory:?}/$1"; } ||
    fail "cannot delete $directory/$1."
}

[ $# -eq 1 ] || fail 'usage: backup.sh <directory>'
for program in rsync flock; do
  command -v "$program" >/dev/null || fail "$program is not installed."
done
source=${ORC_HOME:-$HOME/.orc}
[ -d "$source" ] || fail "the home of orc does not exist: $source"
# Never create it: without the mount, the snapshots would fill the system disk.
[ -d "$1" ] || fail "$1 does not exist. If its disk is mounted, create the directory one time: mkdir -m 700 '$1'"
source=$(CDPATH='' cd -- "$source" && pwd -P)
directory=$(CDPATH='' cd -- "$1" && pwd -P)
case "$directory/" in "$source"/*) fail "$1 is inside of the home of orc." ;; esac
case $(ls -ld "$directory") in
  d???------*) ;;
  *) printf 'backup.sh: warning: other users can open %s, and the snapshots have secrets. Run: chmod 700 %s\n' "$1" "'$1'" >&2 ;;
esac

# The kernel releases the lock when this script and its rsync have ended, also after a crash.
exec 9<"$directory"
flock -n 9 || fail "another backup to $1 is running."

for old in $(snapshots .partial); do remove "$old"; done
last=$(snapshots '' | tail -n 1)
name=$(date +%Y-%m-%d_%H%M%S)
while [ -e "$directory/$name" ]; do
  sleep 1
  name=$(date +%Y-%m-%d_%H%M%S)
done

# Without --modify-window=-1, rsync ignores a change of the same size in the same second.
code=0
rsync -a --modify-window=-1 --exclude='/*/worktrees/' ${last:+"--link-dest=$directory/$last"} \
  "$source/" "$directory/$name.partial/" || code=$?
# 24: a file vanished during the copy. The agents write all the time.
if [ "$code" -ne 0 ] && [ "$code" -ne 24 ]; then
  fail "rsync failed with exit code $code. There is no new snapshot, and all old ones are still there."
fi
# The data must be on the disk before the name says that it is complete.
sync -f "$directory/$name.partial"
mv "$directory/$name.partial" "$directory/$name"

# du counts a file with several hard links only one time, so the last line has only what is new.
new=$(du -sh ${last:+"$directory/$last"} "$directory/$name" | tail -n 1 | cut -f 1)

# shellcheck disable=SC2046 # one word for each name
set -- $(snapshots '')
excess=$(($# - keep))
for old in "$@"; do
  [ "$excess" -gt 0 ] || break
  # After a change of the clock, the new snapshot can have the oldest name.
  if [ "$old" = "$name" ]; then continue; fi
  remove "$old"
  excess=$((excess - 1))
done
echo "$name: $new new, $(snapshots '' | wc -l) of at most $keep snapshots"
