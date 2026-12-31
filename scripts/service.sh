#!/bin/sh
# Runs a program with the environment of your interactive shell, for systemd.
# The agents inherit PATH and the tokens from it, the same as from a terminal.
# The startup files of the shell can print a lot, so only the program writes to the journal.
#
# usage: service.sh <program> [args]      ($SHELL must be bash or zsh)
exec 3>&1 4>&2 </dev/null >/dev/null 2>&1
exec "$SHELL" -ic 'exec "$@" >&3 2>&4 3>&- 4>&-' orc "$@"
