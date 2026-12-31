#!/bin/sh
# Looks for secrets with gitleaks. The git hooks and the GitHub Action use this script,
# so all of them have the same version, rules and allowed findings.
#
# usage: gitleaks.sh install                 downloads the program to the cache directory
#        gitleaks.sh staged                  scans the staged changes
#        gitleaks.sh history <revisions>     scans commits, with revisions as for `git log`
#
# The checksums are in gitleaks_<version>_checksums.txt of the release. Change them together with the version.
set -eu
version=8.30.1
sha256_linux_x64=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
sha256_darwin_arm64=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
sha256_darwin_x64=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709

directory="${XDG_CACHE_HOME:-$HOME/.cache}/orc/gitleaks-$version"
program="$directory/gitleaks"

fail() {
  printf 'gitleaks.sh: %s\n' "$1" >&2
  exit 1
}

install_program() {
  if [ -x "$program" ]; then return; fi
  case "$(uname -sm)" in
    'Linux x86_64') platform=linux_x64 sha256=$sha256_linux_x64 ;;
    'Darwin arm64') platform=darwin_arm64 sha256=$sha256_darwin_arm64 ;;
    'Darwin x86_64') platform=darwin_x64 sha256=$sha256_darwin_x64 ;;
    *) fail "no checksum for the system \"$(uname -sm)\". Only Linux x64 and macOS are supported." ;;
  esac
  mkdir -p "$directory"
  temporary=$(mktemp -d "$directory/download.XXXXXX")
  trap 'rm -rf "$temporary"' EXIT
  curl --fail --silent --show-error --location --retry 3 --output "$temporary/archive" \
    "https://github.com/gitleaks/gitleaks/releases/download/v$version/gitleaks_${version}_$platform.tar.gz"
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum <"$temporary/archive")
  else
    actual=$(shasum -a 256 <"$temporary/archive")
  fi
  if [ "${actual%% *}" != "$sha256" ]; then
    fail "wrong checksum of the download: ${actual%% *}, expected $sha256"
  fi
  tar -xzf "$temporary/archive" -C "$temporary" gitleaks
  mv "$temporary/gitleaks" "$program"
}

# Prints the result to stdout if the scan finds nothing, and to stderr if it stops the caller.
scan() {
  if [ ! -x "$program" ]; then fail "gitleaks $version is not installed, so nothing was scanned. Run \`make hooks\`."; fi
  cd "$(dirname "$0")/.."
  # The rules come only from the repo.
  unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML
  # gitleaks reads the output of git. With `color.ui=always` in the config of the user, it finds nothing.
  export GIT_CONFIG_COUNT=3
  export GIT_CONFIG_KEY_0=color.diff GIT_CONFIG_VALUE_0=never
  export GIT_CONFIG_KEY_1=diff.noprefix GIT_CONFIG_VALUE_1=false
  export GIT_CONFIG_KEY_2=diff.mnemonicPrefix GIT_CONFIG_VALUE_2=false
  code=0
  output=$("$program" git --redact --verbose --no-banner --no-color --exit-code 3 "$@" . 2>&1) || code=$?
  if [ "$code" = 3 ]; then
    cat >&2 <<END
$output

gitleaks found a secret. The list above has the rule, the file and the line.
- If it was pushed before, revoke it first.
- Take the secret out. If a commit has it already, change that commit: a new commit that deletes it is not enough.
- If it is not a secret, add its "Fingerprint" to .gitleaksignore, with a comment that says why.
END
    exit 1
  fi
  # If git fails, gitleaks logs an error, but it reports "no leaks found" and exits with 0.
  if [ "$code" != 0 ] || printf '%s\n' "$output" | grep -q ' ERR '; then
    printf '%s\n' "$output" >&2
    fail 'the scan failed, so there can be secrets that it did not see.'
  fi
  printf '%s\n' "$output"
}

command="${1:-}"
if [ $# -gt 0 ]; then shift; fi
case "$command" in
  install) install_program ;;
  staged) scan --staged ;;
  history)
    # gitleaks takes two spaces in --log-opts as an empty argument, so split the words and join them again.
    set -f
    set -- $*
    if [ $# = 0 ]; then fail 'history needs a revision. Without one, gitleaks scans all branches.'; fi
    # git shows no changes for a merge commit, so --diff-merges adds them.
    scan --log-opts="--diff-merges=first-parent $*"
    ;;
  *) fail 'usage: gitleaks.sh install | staged | history <revisions>' ;;
esac
