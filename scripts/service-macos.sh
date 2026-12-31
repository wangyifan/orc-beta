#!/bin/sh
# Runs a program with the environment of a new terminal, for launchd. This is service.sh for macOS, with two differences:
# - A new terminal on a Mac is a login shell, and Homebrew writes its PATH to ~/.zprofile or ~/.bash_profile. Thus "-l".
# - launchd has no journal, so the program appends to a log. The daemon keeps the log small.
#
# The new shell opens the log itself, because the bash of macOS (3.2) closes the files that it inherits, from 3 on.
# The log is its $0, because a variable could reach the program. This shell opens the log first, for two reasons:
# an error shows before the startup files run, and with "noclobber" zsh does not create a file for ">>".
#
# usage: service-macos.sh <log> <program> [args]      ($SHELL must be bash or zsh)
: >>"$1" || exit 1
exec </dev/null >/dev/null 2>&1
exec "$SHELL" -lic 'exec "$@" >>"$0" 2>&1' "$@"
