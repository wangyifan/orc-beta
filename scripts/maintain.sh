#!/bin/sh
# The maintenance of orc: the state, the logs, the restarts and the update. The Makefile starts it, and `make help` lists all targets.
# It finds out by itself how the services run: with systemd, as LaunchAgents of macOS, or in the tmux server "orcd".
# It works with `orc` from PATH, because that one knows the right Node.
#
# usage: maintain.sh <target>      ($DOMAIN is the lead for restart-lead, and $MAKE the make for beta-update)
set -eu

target=${1:-help}
# Only test/mac-trial.ts sets this, because its LaunchAgents must have other names than the real ones.
label_prefix=${ORC_TRIAL_PREFIX:-orc}
tries=30 # One each second. The startup files of a shell can take some seconds.

fail() {
  printf 'make %s: %s\n' "$target" "$1" >&2
  exit 1
}

show_help() {
  cat <<'END'
Maintenance:
  make status                    Show the version, the services and all sessions
  make logs                      Follow the logs of both services until Ctrl+C
  make web-token                 Add a login to the page, or change its password
  make restart-web               Restart the page
  make restart-daemon            Restart the daemon
  make restart-services          Restart the page and the daemon
  make restart-leads             Restart each lead that runs
  make restart-lead DOMAIN=web   Restart one lead
  make restart                   Restart the services, then the leads
  make beta-update               Update an orc that you cloned from orc-beta: pull, build, restart all

Build and test:
  make build                     Install the packages and compile orc to dist/
  make test                      Run typecheck and unit
  make typecheck                 Check the types
  make unit                      Run the offline tests
  make node_modules              Install the packages (also "make" without a target)
  make pty-helper                Repair a file of node-pty on macOS (a part of build and unit)
  make hooks                     Switch on the git hooks of this clone
  make clean                     Delete dist/
  make help                      Show this list
END
}

# systemctl does not know the agents of orc, so this script must refuse. orc itself refuses in src/service.ts and src/lead.ts.
require_user() {
  if [ -n "${ORC_DOMAIN:-}" ]; then fail "only the user can $1"; fi
}

# Prints the directory of the orc on PATH. That is a link of npm to dist/cli.js, or the starter from docs/agent-setup.md.
orc_directory() {
  file=$(command -v orc) || fail 'orc is not on PATH (see docs/agent-setup.md, step 4)'
  while [ -L "$file" ]; do # The readlink of an older macOS has no -f.
    link=$(readlink "$file")
    case $link in /*) file=$link ;; *) file=$(dirname "$file")/$link ;; esac
  done
  case $file in
    */dist/cli.js) path=${file%/dist/cli.js} ;;
    *) path=$(LC_ALL=C sed -n "s|.*[\"' ]\\(/[^\"']*\\)/dist/cli\\.js.*|\\1|p" "$file" | head -n 1) ;;
  esac
  if [ -z "$path" ] || ! CDPATH='' cd -- "$path" 2>/dev/null; then fail "cannot find the directory of orc in $file"; fi
  pwd -P
}

find_orc() {
  used=$(orc_directory) || exit 1
}

# The restarts concern the orc that runs, and not the files next to this script.
name_other_orc() {
  if ! [ "$used" -ef "$root" ]; then printf 'note: orc on PATH uses %s, and not this directory.\n' "$used"; fi
}

# Sets $way to systemd, launchd, tmux or nothing.
find_way() {
  way=
  if [ "$(uname)" = Darwin ]; then
    if launchctl print "$(launchd_name web)" >/dev/null 2>&1; then way=launchd; fi
  elif systemctl --user cat orc-web.service >/dev/null 2>&1; then
    way=systemd
  fi
  if [ -z "$way" ] && { has_session daemon || has_session web; }; then way=tmux; fi
  case $way in
    systemd) way_text='systemd' ;;
    launchd) way_text='LaunchAgents' ;;
    tmux) way_text='the tmux server orcd' ;;
  esac
}

launchd_name() {
  echo "gui/$(id -u)/$label_prefix-$1"
}

no_services() {
  echo 'the services are not there: no systemd service, no LaunchAgent and no tmux server "orcd". Start them with:'
  if [ "$(uname)" = Darwin ] || systemctl --user show-environment >/dev/null 2>&1; then
    echo '  orc service install'
  else
    printf "  mkdir -p '%s'\n" "$logs"
    for service in daemon web; do
      printf '  tmux -L orcd new-session -d -s %s "%s"\n' "$service" "$(tmux_command "$service")"
    done
  fi
}

require_way() {
  find_way
  if [ -z "$way" ]; then fail "$(no_services)"; fi
}

has_session() {
  tmux -L orcd has-session -t "=$1" 2>/dev/null
}

tmux_command() {
  printf "orc %s >> '%s' 2>&1" "$1" "$logs/$1.log"
}

is_running() {
  case $way in
    systemd) systemctl --user is-active --quiet "orc-$1.service" ;;
    launchd) launchctl print "$(launchd_name "$1")" >/dev/null 2>&1 ;;
    tmux) has_session "$1" ;;
  esac
}

# The command that shows the end of a log.
log_command() {
  if [ "$way" = systemd ]; then
    echo "journalctl --user -u orc-$1 -n 30"
  else
    echo "tail -n 30 '$logs/$1.log'"
  fi
}

count_lines() {
  if [ -f "$logs/$1.log" ]; then wc -l <"$logs/$1.log" | tr -d ' '; else echo 0; fi
}

# Remembers where the logs end now. What comes later is from the new process.
mark_logs() {
  mark_time=$(date +%s)
  mark_daemon=$(count_lines daemon)
  mark_web=$(count_lines web)
}

new_log() {
  if [ "$way" = systemd ]; then
    journalctl --user -u "orc-$1" --since "@$mark_time" -o cat --no-pager 2>/dev/null || true
    return
  fi
  if [ "$1" = web ]; then mark=$mark_web; else mark=$mark_daemon; fi
  # The daemon empties a large log on macOS.
  if [ "$(count_lines "$1")" -lt "$mark" ]; then mark=0; fi
  tail -n "+$((mark + 1))" "$logs/$1.log" 2>/dev/null || true
}

# A process that runs is not enough: it can end a moment later, and the page can have no address yet.
is_ready() {
  is_running "$1" || return 1
  if [ "$1" = daemon ]; then
    new_log daemon | grep 'daemon started' >/dev/null
    return
  fi
  addresses=$(new_log web | grep '^http://') || return 1
  for address in $addresses; do
    curl -fs -o /dev/null --noproxy '*' --max-time 3 "$address/login" || return 1
  done
}

# wait_for <service> <what a failure means for the rest>
wait_for() {
  count=0
  until is_ready "$1"; do
    count=$((count + 1))
    if [ "$count" -ge "$tries" ]; then
      if [ "$1" = web ]; then problem='the page does not answer'; else problem='the daemon does not run'; fi
      fail "$problem after $tries s. $2Read its log:
  $(log_command "$1")"
    fi
    sleep 1
  done
  if [ "$1" = web ]; then
    echo "  orc-web     answers at $(printf '%s' "$addresses" | tr '\n' ' ')"
  else
    echo '  orc-daemon  runs'
  fi
}

stop_session() {
  has_session "$1" || return 0
  process=$(tmux -L orcd list-panes -t "=$1:" -F '#{pane_pid}' | head -n 1)
  tmux -L orcd kill-session -t "=$1"
  # The new process needs the lock or the port of the old one.
  count=0
  while [ -n "$process" ] && kill -0 "$process" 2>/dev/null; do
    count=$((count + 1))
    if [ "$count" -ge "$tries" ]; then fail "the old orc $1 (process $process) does not stop"; fi
    sleep 1
  done
}

start_session() {
  mkdir -p "$logs"
  count=0
  # After the end of its last session, the old tmux server can need a moment to go away.
  until problem=$(tmux -L orcd new-session -d -s "$1" -c "$HOME" "$(tmux_command "$1")" 2>&1); do
    count=$((count + 1))
    if [ "$count" -ge 5 ]; then fail "tmux cannot start orc $1: $problem"; fi
    sleep 1
  done
}

# restart_services <what a failure means for the rest> <service>...
restart_services() {
  rest=$1
  shift
  # Without curl, each restart of the page would look like a failure.
  case " $* " in *' web '*) command -v curl >/dev/null || fail 'curl is not installed. Nothing was restarted.' ;; esac
  echo "Restarting $(printf 'orc-%s ' "$@")with $way_text"
  mark_logs
  case $way in
    systemd)
      for service in "$@"; do
        systemctl --user restart "orc-$service.service" || fail "systemctl cannot restart orc-$service. ${rest}Read its log:
  $(log_command "$service")"
      done
      ;;
    launchd)
      for service in "$@"; do
        launchctl kickstart -k "$(launchd_name "$service")" >/dev/null || fail "launchctl cannot restart orc-$service. ${rest}\"orc service install\" writes and starts both services again."
      done
      ;;
    tmux)
      # First stop all, so that a new server gets the present environment, for example a new Node.
      for service in "$@"; do stop_session "$service"; done
      for service in "$@"; do start_session "$service"; done
      ;;
  esac
  for service in "$@"; do wait_for "$service" "$rest"; done
}

show_status() {
  echo "orc $(orc --version) in $used"
  name_other_orc
  find_way
  if [ -z "$way" ]; then
    no_services
  else
    echo "The services run with $way_text:"
    for service in daemon web; do
      case $way in
        systemd) state=$(systemctl --user is-active "orc-$service.service" || true) ;;
        launchd) state=$(launchctl print "$(launchd_name "$service")" 2>/dev/null | sed -n 's/^[[:space:]]*state = //p' | head -n 1) ;;
        tmux) if has_session "$service"; then state=running; else state=; fi ;;
      esac
      printf '  %-10s  %s\n' "orc-$service" "${state:-not running}"
    done
  fi
  echo
  # A wrong token is only one part of the state.
  orc web-token --status 2>&1 || true
  orc ls
}

# The restart ends the pages that are open without the new login.
set_token() {
  orc web-token || exit 1 # orc says why.
  find_way
  if [ -z "$way" ]; then
    printf '\nThe page does not run as a service. If "orc web" runs in a terminal, stop it there and start it again. Otherwise, '
    no_services
    return
  fi
  echo
  restart_services 'The new token is there. ' web
}

follow_logs() {
  require_way
  if [ "$way" = systemd ]; then exec journalctl --user -u orc-daemon -u orc-web -f; fi
  exec tail -F "$logs/daemon.log" "$logs/web.log"
}

# Goes on after a refusal, and names each one at the end.
restart_leads() {
  sessions=$(orc ls) || fail 'orc cannot list the sessions. No lead was restarted.'
  # The columns are SESSION, REPO, BRANCH and STATUS. The name "lead" is only for leads.
  leads=$(echo "$sessions" | awk '$1 ~ /\/lead$/ && $4 != "exited" { sub(/\/lead$/, "", $1); print $1 }')
  off=$(echo "$sessions" | awk '$1 ~ /\/lead$/ && $4 == "exited" { sub(/\/lead$/, "", $1); print $1 }')
  if [ -z "$leads" ]; then echo 'No lead runs.'; else echo 'Restarting the leads'; fi
  restarted='' reasons='' commands=''
  for domain in $leads; do
    if output=$(orc lead restart "$domain" 2>&1); then
      echo "$output" | sed 's/^/  /'
      restarted="$restarted $domain"
    else
      # A refusal has a line with "orc: ". A crash has none.
      reason=$(echo "$output" | sed -n 's/^orc: //p' | head -n 1)
      reasons="$reasons
  $domain: ${reason:-$output}"
      commands="$commands
  orc lead restart $domain"
    fi
  done
  if [ -n "$restarted" ]; then echo "Restarted:$restarted"; fi
  if [ -n "$off" ]; then echo "Did not run, and stay off: $(printf '%s' "$off" | tr '\n' ' ')"; fi
  if [ -n "$reasons" ]; then
    printf 'Not restarted:%s\nRun this later:%s\n' "$reasons" "$commands" >&2
    exit 1
  fi
}

restart_lead() {
  if [ -z "${DOMAIN:-}" ]; then
    domains=
    for file in "$home"/domains/*.yaml; do
      if [ -f "$file" ]; then domains="$domains $(basename "$file" .yaml)"; fi
    done
    fail "the domain is missing. Run \"make restart-lead DOMAIN=<domain>\" with one of these:${domains:- (none in $home/domains)}"
  fi
  orc lead restart "$DOMAIN"
}

update() {
  unchanged='Nothing was changed.'
  # An unpacked archive can be in a git repo of the user.
  if ! [ "$(git rev-parse --show-toplevel 2>/dev/null)" -ef "$root" ]; then
    fail "$root is not a git clone. $unchanged See docs/runbook.md, \"Update orc from an archive\"."
  fi
  if ! [ "$used" -ef "$root" ]; then
    fail "orc on PATH uses $used, and not this directory. $unchanged Run \"make beta-update\" there."
  fi
  changes=$(git status --porcelain --untracked-files=no) || fail "git cannot read $root. $unchanged"
  if [ -n "$changes" ]; then
    fail "$root has local changes. $unchanged Commit or remove them first. For another way, see docs/runbook.md, \"Update orc from an archive\".
$changes"
  fi
  command -v curl >/dev/null || fail "curl is not installed. $unchanged"
  require_way
  before=$(orc --version)
  commit=$(git rev-parse --short HEAD)

  echo 'Getting the new version'
  git pull --ff-only || fail 'git pull failed. The files, the services and the leads are as before.'
  echo 'Building'
  "${MAKE:-make}" build || fail "the build failed. The services and the leads still run the old version ($before, commit $commit), but dist/ and node_modules/ can be incomplete, and each orc command uses them. Repair the problem, then run \"make beta-update\" again."

  rest='The new version is built. The leads still have the old rules: run "make restart-leads" when the services run. '
  if [ "$way" = tmux ]; then
    restart_services "$rest" daemon web # `orc service install` refuses here.
  else
    mark_logs
    orc service install || fail "orc service install failed. $rest"
    for service in daemon web; do wait_for "$service" "$rest"; done
  fi
  echo "The services run $(orc --version) (before: $before). Reload the page in each browser."
  restart_leads
}

main() {
  root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
  cd "$root"
  home=${ORC_HOME:-$HOME/.orc}
  logs=$home/logs
  case $target in
    help) show_help ;;
    status)
      find_orc
      show_status
      ;;
    logs) follow_logs ;;
    web-token)
      require_user 'set the login of the page'
      find_orc
      name_other_orc
      set_token
      ;;
    restart-web | restart-daemon | restart-services | restart)
      require_user 'restart the services'
      find_orc
      name_other_orc
      require_way
      case $target in
        restart-web) restart_services '' web ;;
        restart-daemon) restart_services '' daemon ;;
        restart-services) restart_services '' daemon web ;;
        restart)
          restart_services 'No lead was restarted. ' daemon web
          restart_leads
          ;;
      esac
      ;;
    restart-leads | restart-lead)
      require_user 'restart a lead'
      find_orc
      name_other_orc
      if [ "$target" = restart-lead ]; then restart_lead; else restart_leads; fi
      ;;
    beta-update)
      require_user 'update orc'
      find_orc
      update
      ;;
    *) fail 'unknown target (run "make help")' ;;
  esac
}

# The update replaces this file. The shell has read all of it before `main` starts, and ends here.
main
exit
