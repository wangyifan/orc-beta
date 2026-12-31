#!/bin/sh
# Makes orc-<version>.tgz from a commit, with the one directory orc-<version>/ in it. .gitattributes says what stays out.
# The same commit and version give the same bytes, as long as git and gzip are the same.
#
# usage: archive.sh <version> [<commit>] [<directory>]    without them: HEAD, and the present directory
set -eu

fail() {
  printf 'archive.sh: %s\n' "$1" >&2
  exit 1
}

if [ $# = 0 ] || [ $# -gt 3 ]; then fail 'usage: archive.sh <version> [<commit>] [<directory>]'; fi
version=$1 commit=${2:-HEAD}
if ! printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?'; then
  fail "\"$version\" is not a version such as 0.1.0"
fi
directory=$(cd "${3:-.}" && pwd)
cd "$(dirname "$0")/.."

temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
# `orc --version` reads this file. git gives it the time of the commit.
printf 'v%s\n' "$version" >"$temporary/VERSION"
# The config of the user must not change the bytes. Not a pipe, because sh would hide a failure of git.
git -c tar.umask=0022 -c core.autocrlf=false -c core.attributesFile=/dev/null archive --format=tar \
  --prefix="orc-$version/" --add-file="$temporary/VERSION" --output="$temporary/tar" "$commit"
gzip -9n <"$temporary/tar" >"$temporary/tgz"
chmod 644 "$temporary/tgz"
mv "$temporary/tgz" "$directory/orc-$version.tgz"
echo "$directory/orc-$version.tgz"
