# orc on macOS

orc runs on Linux and macOS. This page has only what is different on a Mac. The rest of the docs applies to both.

## Setup

1. Install the Command Line Tools of Apple: `xcode-select --install`. They have git, `make`, Python 3 and a C++ compiler.
2. Install tmux, for example with [Homebrew](https://brew.sh): `brew install tmux`.
3. Install Node 24 or later with [nvm](https://github.com/nvm-sh/nvm). With the Node of Homebrew, each `brew upgrade` deletes the directory that the services and the hooks of running agents use.
4. Follow the installation by hand in [Install details](../README.md#install-details). Leave out `loginctl enable-linger`. If you work over SSH, start the lead `orc-config` on the page, see [below](#what-is-different-for-you).

- **An archive of orc that came through a browser or AirDrop** has a mark of macOS (`com.apple.quarantine`), and `tar` copies it to each file. Nobody has tested if macOS then blocks the services. Compare the checksum of the archive with the one of its sender. If it is right, remove the mark before you unpack: `xattr -d com.apple.quarantine orc-<version>.tgz`. "No such xattr" means that there is no mark.
- The `make` of Apple does not know `--output-sync`. Run `make test build`.
- Your login shell must be zsh or bash. The services start through a login shell, as a new terminal does. So they find what `~/.zprofile` and `~/.zshrc`, or `~/.bash_profile`, put on PATH.
- **Do not put repos, or the clone of orc, in `~/Documents`, `~/Desktop`, `~/Downloads` or iCloud Drive.** macOS protects these directories, and an agent that a service has started can fail to read them. `orc service install` warns about such a repo. Use for example `~/projects`.
- `~/.orc` must be on a disk of the Mac. The locks of orc do not work on each network drive, and orc reports an error there.

## Services

`orc service install` writes two LaunchAgents to `~/Library/LaunchAgents`, `orc-daemon` and `orc-web`, and starts them. After a crash, launchd starts them again within about 10 s.

The `make` targets of the [runbook](runbook.md#runbook), such as `make status`, `make logs` and `make restart-web`, also work here. The commands behind them:

| Task | Command |
|---|---|
| Look at a service | `launchctl print gui/$(id -u)/orc-daemon` |
| Read their logs | `tail -F ~/.orc/logs/daemon.log ~/.orc/logs/web.log` |
| Restart one, for example after a change of `web` in `config.yaml` | `launchctl kickstart -k gui/$(id -u)/orc-web` |

- They start at your login at the screen, not at boot. An SSH login does not start them, and `orc service install` needs a login at the screen.
- If they do not start, look at System Settings > General > Login Items. The user can switch background items off there.
- The daemon moves a log above 1 MB to `daemon.log.1` or `web.log.1`.
- `orc service remove` stops the services. The agents run on.

## What is different for you

- **While the Mac sleeps, all agents stop.** They go on when it wakes up. orc does not change your energy settings. `caffeinate -s` in a terminal keeps a Mac on power awake for as long as the command runs. A MacBook with a closed lid sleeps in most cases.
- **Over SSH, Claude Code can fail to read its login**, because the login is in the Keychain, and the Keychain can be locked there. All sessions of a domain belong to the tmux server that the first one started. So start the first session of a domain on the page or in a terminal at the screen. If Claude Code asks for a login although you have one, stop all sessions of the domain, and start the lead again from there. The [docs of Claude Code](https://code.claude.com/docs/en/troubleshoot-install.md) say how to unlock the Keychain.
- After you log out or restart the Mac, the daemon starts the leads again at the next login. A worker needs `orc resume`, as after a reboot of Linux.
- With an address of Tailscale in `web.bind`, the firewall of macOS can ask if `node` may accept connections. If `tailscale` is not on PATH, the app shows the address.
- `orc rm` does not look for background shells that still run after a worker has ended. After you remove a worker that was in the background of Claude Code, look for them with `ps`.
- Homebrew has a newer tmux than most Linux systems. From 3.8 on, tmux takes the mouse: see [the terminal of the page](web-ui.md#the-mouse-in-the-terminal).

## Remove orc

`orc service remove` deletes the two LaunchAgents. The other steps are in [Remove orc](agent-setup.md#remove-orc). Do not delete `~/.orc/.locks` while orc runs: two daemons could then run at the same time, or two answers could mix in one text field.

## Trial

The trial checks orc on your Mac. You can run it, but orc does not need it. It builds orc, runs the tests, and then runs `orc init`, the services, the page, a draft of the config, a lead, a worker and the restarts with `make`. It prints "ok" or "FAIL" for each step. It needs a clone of this repo or an unpacked archive, and the programs from [Setup](#setup), but no config. Log in at the screen of the Mac first. Then you can also start it over SSH, but not with `--claude`: the Keychain is closed there, and Claude Code finds no login. Start that one in a terminal at the screen.

| Command | What it uses |
|---|---|
| `node test/mac-trial.ts` | A stand-in for Claude Code: no login, no cost |
| `node test/mac-trial.ts --claude` | The real Claude Code: you answer its questions about trust |

- It uses its own directory in `/tmp`, its own home of orc, tmux sockets, port and LaunchAgents (`orc-trial-daemon` and `orc-trial-web`). It does not write to `~/.orc` or `~/Library/LaunchAgents`. At the end it stops and deletes all of this. Only `node_modules` and `dist` in the directory of orc stay. macOS can show a notification about new background items.
- With `--claude`, the trial writes the draft of the config itself, and skips the picture, the usage limits, `orc interrupt` and `make restart-leads`. Claude Code also writes to its own files. The trial deletes its transcripts, but `~/.claude.json` keeps the trusted folders of the trial.
- The services use your login shell. `--shell /bin/bash` or `--shell /bin/zsh` tries another one.
- `--keep` does not delete the directory, so you can read the logs.

The trial does not log you out. To test the start after a login, install orc, log out and in again, and run `orc ls`.

## What is tested

The first three points ran on one Mac with Apple silicon, and the last one on a second Mac:

- **The [trial](#trial) with the stand-in for Claude Code**, over SSH. On 2026-12-30 it passed from an unpacked archive, with zsh and with bash as the login shell (macOS 26.5.2, Node 25.8.1, tmux 3.6a from Homebrew). It ran `orc init`, the services, a draft of the config with its approval, a lead, a worker, the page and the locks. On 2026-12-31 it passed from a clone, with zsh. It also ran the [maintenance targets](runbook.md#runbook) with the `make` of Apple (3.81): `make status`, the restarts of the services and the leads, and the pull and the build of `make beta-update`.
- **An older version of the trial with the real Claude Code**, one time (2026-12-29: 2.1.358, with a subscription, started at the screen, zsh). A lead gave a task to a worker, and orc read the transcripts of both. After a crash of the daemon and of tmux, the service started the lead again, and the lead could read its login and continued its conversation. One step failed because of an error in the trial itself. The error is fixed. The trial has not run again with the real one.
- **Parts of [Setup by an agent](agent-setup.md#on-a-mac)**, by hand on 2026-12-30, over SSH, from an unpacked archive, with a temporary home and the stand-in: the checks of step 1, the build, step 5, step 6 with the two `tmux` commands, and step 7 with the page. A browser on another computer used the page through `ssh -L`: the login, a new lead from a draft with "Approve" and "Start", a picture in an answer, the bar with the usage limits, and "Stop".
- **A normal installation on the second Mac**, with the real services and the real Claude Code. Claude did the whole [Setup by an agent](agent-setup.md), from the start to the end. `orc-assistant` made a lead for a project, and a browser on the Mac itself shows the page. After a restart of the Mac or a new login, orc started by itself. On 2026-12-31, `make beta-update` ran to its end: it got `v0.7.1` from GitHub, built it, ran `orc service install`, and restarted the leads.

Not tested yet:

- a plan that you refuse on the page
- `/compact`
- a lead or a worker in the background
