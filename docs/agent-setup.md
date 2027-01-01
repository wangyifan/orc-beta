# Setup by an agent

This page is for a coding agent that sets up orc on the computer of its user. The shorter steps for people are in [Install details](../README.md#install-details).

You install orc and one lead, `orc-assistant`. The user adds the other leads later, in the chat with this lead: one for each domain of their work, such as a product with several repos or their infrastructure. So do not ask about their domains or repos here.

You can do the steps again at any time. Each step first looks at what is there, and no step writes over a file. If you cannot read this page on the web, clone the repo into a temporary directory to read it, and delete the clone after that.

## Rules

1. **Do not run `sudo`.** Give the user the exact command for their own terminal, and wait.
2. **Do not answer a question of Claude Code for the user.** This applies to the login, the question about trust in a folder, permission prompts, and each question about a setting.
3. **Do not start Claude Code in a mode that skips permissions, and do not add permission rules** that the user did not ask for.
4. **Do not print the token of the web UI**, in the chat or in a log. Do not read its file, and do not run `make web-token`: only the user may see the password. A new installation has no token.
5. If a command is refused or fails and this page has no answer, stop and tell the user. Do not find a way around it. If it looks like an error of orc or of this page, give them this address for a report: https://github.com/wangyifan/orc-beta/issues/new/choose. Everybody can read a report, so name the private names and paths in the output that they should replace. Do not send anything yourself.

## 1. Look at the computer

Start each command on this page with these two lines. Your shell can lack what a terminal of the user has:

```bash
export PATH="$HOME/.local/bin:$PATH" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
[ -s ~/.nvm/nvm.sh ] && . ~/.nvm/nvm.sh && nvm use 24 >/dev/null 2>&1
```

Then run this block. It changes nothing:

```bash
uname -s; grep PRETTY_NAME /etc/os-release
for p in git tmux make g++ python3 curl node claude orc tailscale; do
  printf '%-10s %s\n' "$p" "$(command -v "$p" || echo MISSING)"
done
tmux -V; node -v; ls ~/.nvm/versions/node
claude auth status >/dev/null 2>&1 && echo "claude login: yes" || echo "claude login: no"
echo "login shell: $(getent passwd "$(id -un)" | cut -d: -f7)"
systemctl --user show-environment >/dev/null 2>&1 && echo "systemd: yes" || echo "systemd: no"
loginctl show-user "$(id -un)" --property=Linger
ls -d ~/orc ~/.orc/config.yaml ~/.orc/web-token; ls ~/.orc/domains
tmux -L orcd ls
curl -s -o /dev/null -w 'port 4680: %{http_code}\n' http://127.0.0.1:4680/login
echo "inside orc: ${ORC_DOMAIN:-no}, over SSH: ${SSH_CONNECTION:-no}"
```

Errors such as "No such file" or "command not found" are answers too: the thing is not there. `tmux -L orcd ls` looks for the services of orc without systemd. Then decide:

| You see | Do this |
|---|---|
| `uname` is `Darwin` | Read [macOS](macos.md) first, because some steps are different there. Then follow this page with the changes in [On a Mac](#on-a-mac). |
| `uname` is something else than `Linux` or `Darwin` | Stop. Tell the user that orc does not run on Windows. Nobody has tested WSL. |
| `inside orc` is not `no` | Stop. You are an agent of orc, and only the user can set up orc. |
| `~/orc` or `~/.orc` is there, but `orc` is `MISSING` | A setup stopped in the middle, or the user has unpacked an archive of orc. Do all steps: each one does only what is missing. An archive has no `.git`, and orc needs none. |
| `orc` has a path | Read [orc is there already](#orc-is-there-already) before you go on. |
| Port 4680 has a code other than `000`, and orc is not there | Another program uses the port. Choose another one, and set it in step 5. |
| The login shell is not bash or zsh | Use the way without systemd in step 6. |

## 2. Ask the user

Ask everything in one message, with your proposal for each point. Leave out a question that does not apply:

| Question | Default |
|---|---|
| Only if Node is there, but older than 24: may new terminals use Node 24? Other projects of the user then get it too. | Yes. If no, orc gets its own Node 24, and the terminals and agents keep the old one. |
| Only if step 1 said `systemd: yes`: must orc start at boot, and run on when the user is logged out? | Yes |
| Does the user want to open orc from a phone or another computer? This needs [Tailscale](https://tailscale.com) on both, and a login for the page. | No, only this computer |
| Do other people have an account on this computer? Without a login for the page, they could control the agents of the user. | No. If yes, recommend a [login](web-ui.md#login). |

Say in the same message:

- what is missing on the computer, and the `sudo` command from step 3. If step 1 said `systemd: yes` and `Linger=no`, or nothing about linger, add `sudo loginctl enable-linger <their user name>`. The user leaves it out if they do not want orc at boot.
- that you will install orc in `~/orc`, with its data in `~/.orc`
- that you will start the lead `orc-assistant` at the end. It is a Claude Code session with the login of the user, and it does nothing until the user writes to it. The user then tells it which domains need a lead.
- that each lead and each worker is a full Claude Code session, so it counts toward the limits of their Claude subscription, or toward their API costs. More workers at the same time use them up faster.

## 3. Requirements

| Needs | Check |
|---|---|
| tmux 3.2 or later | `tmux -V` |
| git, a C++ compiler, `make`, Python 3, `curl` | step 1 |
| Node 24 or later | `node -v` |
| Claude Code with a login | `claude auth status` ends with 0 |

**Packages.** If one is missing, ask the user to run the command for their system:

Debian and Ubuntu:

```bash
sudo apt-get update && sudo apt-get install -y git tmux g++ make python3 curl
```

Fedora:

```bash
sudo dnf install -y git tmux gcc-c++ make python3 curl
```

Arch:

```bash
sudo pacman -S --needed git tmux gcc make python curl
```

If the user cannot use `sudo`, give them the command for their admin. Until then, you can do the rest of step 3 and the clone of step 4. Then stop. Do not install a compiler in another way.

**Node.** The packages of Debian, Ubuntu and Fedora can be too old. If `node -v` is below 24 or missing, install Node with [nvm](https://github.com/nvm-sh/nvm). It needs no `sudo`:

```bash
[ -s ~/.nvm/nvm.sh ] || curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh | bash
. ~/.nvm/nvm.sh && nvm install 24
```

- **New terminals may use Node 24**: the installer adds nvm to `~/.bashrc` or `~/.zshrc`. If nvm was there already, its default stays, so run `nvm alias default 24` too.
- **They must keep the old Node**: write `| PROFILE=/dev/null bash` at the end of the first command. Use the second of the two lines from step 1 only in step 4, and write the starter there.
- Do not put `| tail` behind `nvm`. Then it runs in a subshell, and `node` is not on PATH after it.

**Claude Code.** If `claude` is missing, install it:

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

Your shell has `~/.local/bin` on PATH from step 1, so the installer does not say if the terminals of the user lack it. Run the check of a new terminal at the end of step 4 now. If it prints no path for `claude`, add the line that is named there. `orc` is still missing.

If there is no login, tell the user: "Open a new terminal, run `claude`, and finish the first start and the login. Then type `/exit` and tell me." Claude Code can ask there if they trust the folder: that is their decision. Only step 7 needs the login, so do the steps before it in the meantime.

## 4. Build orc

All agents run from this directory later. Do not use `/tmp`, and do not move the directory after this step. If `~/orc` is there, also from an archive, the first line of the next block does nothing.

If the user has orc as an archive and `~/orc` is not there, unpack it first, with the real path of the archive. It has one directory with the version in its name, and `--strip-components 1` leaves it out:

```bash
mkdir ~/orc && tar xzf orc-<version>.tgz -C ~/orc --strip-components 1
```

Then, in each case:

```bash
[ -d ~/orc ] || GIT_TERMINAL_PROMPT=0 git clone https://github.com/wangyifan/orc-beta.git ~/orc
cd ~/orc && make build && node dist/cli.js --help | head -1
```

The last line must be `usage: orc <command> [args]`. If not:

| Message | Cause |
|---|---|
| `could not read Username` or `Repository not found` | The user has no access to the repo. Stop and say so. |
| `EBADENGINE` | `node` is older than 24. Do the part "Node" of step 3. |
| `npm: No such file or directory` | Some systems have Node and npm in two packages. Do the part "Node" of step 3. |
| `g++: No such file or directory`, `not found: make`, or `gyp ERR! find Python` | A package of step 3 is missing. |

Then put `orc` on PATH:

```bash
cd ~/orc && npm link
```

Write a small starter instead in these cases. It has the full path of Node 24, and orc uses this Node for everything that it starts by itself:

- `npm link` fails with `EACCES`. Do not use `sudo npm link`.
- New terminals of the user must keep an older Node.

```bash
mkdir -p ~/.local/bin
(set -C; printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$(command -v node)" ~/orc/dist/cli.js > ~/.local/bin/orc) && chmod +x ~/.local/bin/orc
```

Now check what a new terminal of the user finds. The services of orc use the same way:

```bash
s=$(getent passwd "$(id -un)" | cut -d: -f7)
env -i HOME="$HOME" USER="$(id -un)" SHELL="$s" TERM=dumb PATH=/usr/local/bin:/usr/bin:/bin "$s" -ic 'command -v tmux git claude orc; orc --help | head -1' 2>/dev/null
```

It must print four paths and the line `usage: orc <command> [args]`. Other lines do not matter. If a path is missing, add its directory to PATH in `~/.bashrc` or `~/.zshrc`, for example `export PATH="$HOME/.local/bin:$PATH"`. A line in `~/.profile` is not enough.

## 5. Config, token and first lead

```bash
orc init
```

It writes two files into `~/.orc` and prints `wrote` for each one, or `was there` for a file that it left alone:

| File | Content |
|---|---|
| `config.yaml` | The limit for workers in all domains: 4 |
| `domains/orc-config.yaml` | The lead `orc-assistant`. A domain is one area of work with one lead, and `orc-config` is the name of this domain in all commands. |

It also prints the next commands. Follow this page in place of them. Do not copy `examples/`: it has values of a project that does not exist. Do not write a domain for the work of the user: `orc-assistant` does it later, and the user approves it.

Only if the user needs it, add to `~/.orc/config.yaml`:

- For another port, `web: {port: 4681}`. Use that port in all addresses of this page.
- For a phone, the address from `tailscale ip -4`, as in [Web UI](web-ui.md). The user must agree, because the page gives control of their account. Tailscale must have its login first. The page also needs a login first, or it does not start.

**A login for the page**, only if the user wants one or needs it for a phone: ask them to run this in a new terminal of their own, and wait. They type a password there, or press Enter for a random one. You must not see it:

```bash
cd ~/orc && make web-token
```

At this point, the command also says that the services are not there. That is normal before step 6. It writes `~/.orc/web-token`.

Check the result:

```bash
orc config check && orc ls && orc persona show orc-config | sed -n '/^# Domain/,/^# Memory/p'
orc web-token --status
```

It must print `has no problem`, then `no sessions` or a table, then the directory of orc below "Repos", and at the end if the page has a login. An error names the file and the key. "other computers can reach the address" means that the user has to add the login first.

## 6. Start the services

`orc daemon` delivers messages between the agents. `orc web` is the page.

**With systemd** (step 1 said `systemd: yes`):

```bash
orc service install
```

Only if the user wants orc at boot, and has not done it in step 2:

```bash
loginctl enable-linger
```

- `orc service install` warns if linger is off. Without linger, the services and the agents stop when the user logs out. If `loginctl` fails, give the user `sudo loginctl enable-linger <their user name>`.
- `a daemon runs outside of the service`: somebody started `orc daemon` by hand. Stop it as below, then try again.

Check: `systemctl --user is-active orc-daemon orc-web` must print `active` two times. If not, read `journalctl --user -u orc-daemon -u orc-web -n 30`.

**Without systemd**, run both in a tmux server of their own:

```bash
mkdir -p ~/.orc/logs
tmux -L orcd new-session -d -s daemon 'orc daemon >> ~/.orc/logs/daemon.log 2>&1'
tmux -L orcd new-session -d -s web 'orc web >> ~/.orc/logs/web.log 2>&1'
```

Check after 3 seconds: `tmux -L orcd ls` must show `daemon` and `web`. If one is missing, its log has the error. `daemon.log` must have a line with `daemon started`, and `web.log` a line with the address. To stop both, run `tmux -L orcd kill-server`. They do not start at boot, so give the user the two `tmux` commands for after a reboot. The daemon then starts the leads again.

## 7. Start the lead and check everything

```bash
orc lead start orc-config
curl -sL -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4680/login
sleep 5; orc ls
```

The second command must print `200`. `orc lead start` must not warn that the daemon does not run. `already runs` is fine. The status of `orc-config/lead` in `orc ls` is one of these:

| Status | Meaning |
|---|---|
| `waiting (input)` | Normal at the first start. Claude Code asks the user if they trust the folder `~/.orc/orc-config`. `orc approve orc-config/lead` shows the question. |
| `waiting (idle)` or `done` | The lead is ready. |
| `starting` | Look again after 10 s. If it stays, `orc approve orc-config/lead` shows what Claude Code waits for. |
| `exited`, or no line | Claude Code ended, for example after the answer "No, exit". The daemon starts the lead again within about a minute, and then the question is back. If the user does not want the lead, run `orc lead stop orc-config`. If the lead ends again without an answer, ask the user to run `claude` in `~/.orc/orc-config` and to tell you what they see. |

If the status is `waiting (input)`, ask the user to answer, and wait. They can do it on the page (step 8), or in a terminal:

| Command | What it does |
|---|---|
| `orc approve orc-config/lead` | Shows the question and its options |
| `orc approve orc-config/lead 2` | Selects option 2, "Yes, I trust this folder" |

Claude Code can ask more after that, for example about autocompact, or "Make auto mode your default permission mode?". These are settings of Claude Code, and orc works with each answer. Run `orc approve orc-config/lead` again after each answer, and let the user answer these questions too. When it fails with `shows no dialog that orc can read`, no question is open.

If `orc approve` shows "Choose the text style" or a login, Claude Code is not set up yet. Do the part "Claude Code" of step 3, then run `orc lead stop orc-config` and `orc lead start orc-config`.

The setup is complete when the lead is ready. Do not send a test prompt: it uses the subscription of the user.

## 8. Report to the user

Tell the user, with the real values:

- **The page**: http://127.0.0.1:4680. If the user works over SSH, they first run `ssh -L 4680:127.0.0.1:4680 <this computer>` on their own computer.
- **The login**: the page has none, so each program and each user of this computer can control the agents there. The user adds a login with `make web-token` in `~/orc`. Recommend it if other people use this computer. If there is a login already, the user types their password. `cat ~/.orc/web-token` in their own terminal shows it. They must not share it.
- **What is where**: orc in `~/orc`, all data in `~/.orc`, the limit of 4 workers at the same time (`max_workers_total`), and what else you installed or changed (Node, Claude Code, a line in `~/.bashrc`, linger).
- **What to do now**: open the page, select `orc-assistant`, and answer the question about trust if it is open. Then write to it: "Add a lead for ~/projects/web-app", with the path of their own repo. The lead looks at the repo and proposes the rest. Claude Code can ask before the lead reads the repo. The user approves the result with "Approve" and starts the new lead with "Start". That lead gets the work, and it asks about trust one time too, as the first worker of each repo does.
- **After a reboot**, the page is there again after some seconds. A lead can show `exited` for up to about a minute, until the daemon starts it again. It then continues its conversation.
- **A later change of the config**, such as one more domain or worker: the user tells `orc-assistant`. In commands, its name is `orc-config`.
- **How to look at it and update it**: in `~/orc`, `make status` shows the services and all sessions, and `make beta-update` gets the new version and restarts all. An installation from an archive has [another way to update](runbook.md#update-orc-from-an-archive).
- **How to stop**: `orc lead stop orc-config` stops the lead. `orc service remove`, or `tmux -L orcd kill-server`, stops the page and the daemon.
- **What does not work yet**, if a check failed or a step is open.
- A terminal that was open before the setup does not know `orc`. The user opens a new one.
- If you used `npm link` with nvm: `orc` belongs to this version of Node. After a change to a newer default version, the user runs `npm link` in `~/orc` and `orc service install` again. For an older default version, orc needs the starter from step 4.

## On a Mac

The steps are the same, with these changes. What ran on a Mac so far is in [What is tested](macos.md#what-is-tested).

| Step | On a Mac |
|---|---|
| 1 | `getent` is not there. The login shell is `dscl . -read /Users/$(id -un) UserShell`. The lines about systemd and linger mean nothing. `git`, `make`, `g++` and `python3` always have a path, also if they are not installed: `xcode-select -p` must print a directory. |
| 2 | Leave out the question about the start at boot: orc starts at the login at the screen. Say that the agents stop while the Mac sleeps, and that a repo in `~/Documents`, `~/Desktop`, `~/Downloads` or iCloud Drive must move before it gets a lead. |
| 3 | Packages: the user runs `xcode-select --install`, and `brew install tmux`. If `node` is 24 or later, but its path has `homebrew` or `Cellar`, ask the user if you may install Node 24 with nvm, because [the next `brew upgrade` can stop orc](macos.md#setup). |
| 4 | In the last check, use the shell from step 1, and call it with `-lic` in place of `-ic`. A missing directory goes into PATH in `~/.zprofile` or `~/.bash_profile`. |
| 6 | Run `orc service install`, and nothing with `loginctl` or `systemctl`. The user must be logged in at the screen. Check: `launchctl print gui/$(id -u)/orc-daemon` and the same for `orc-web` must end with 0. If not, read `~/.orc/logs/daemon.log` and `~/.orc/logs/web.log`. If macOS or the company does not allow the services, or the login shell is not bash or zsh, use the two `tmux` commands of the way without systemd, in a terminal at the screen. |
| 7 | If you work over SSH, start the lead with the button on the page, so that Claude Code can read its login. |

## orc is there already

`orc --help | head -1` must print `usage: orc <command> [args]`. If it prints something else, the command is another program. Tell the user, and ask if orc can go before it on PATH: the lead calls `orc` by name. The programs `orcc` (GStreamer) and `orca` (a screen reader) have other names and are no problem.

If it is this orc, first do the checks of steps 5, 6 and 7, without `orc init`. In step 7, look at the leads that are there and start none. Tell the user what works and what does not, and ask what they want: repair it, add a lead, or update orc. Do not ask the questions of step 2 if the computer has the answer.

- **Find its directory**: `readlink -f "$(command -v orc)"` ends with `dist/cli.js`. Use that directory and not `~/orc`. If the file is a starter from step 4, `cat` it: it has the path.
- **Keep** the config, the login of the page and the services. Do not install a second copy, and do not run `make build` there without a question: running agents use these files.
- **A repair**: do only the step whose check failed. If one of the two services does not run, start only that one.
- **One more domain**: the user tells `orc-assistant`, for example "Add a lead for ~/projects/web-app", and approves the result. In an older installation, the page can show this lead as `orc-config`.
- **`~/.orc/domains/orc-config.yaml` is missing**: offer to add `orc-assistant`. After a yes, run `orc init` and `orc lead start orc-config`. `orc init` changes no file that is there. If it is an `unknown command`, orc needs an update first. The services and the other leads need no restart.
- **An update**: ask first, and say that each lead needs a restart after it. Then run `make beta-update` in its directory, see [Update orc](runbook.md#update-orc). Without `.git` in its directory, orc came [as an archive](runbook.md#update-orc-from-an-archive).

## Remove orc

Do this only if the user asks. **The last step deletes the worktrees, and all work in them that has no commit.**

1. Look at `orc ls`. For each worker, run `orc rm <domain>/<task>`. It refuses if work would be lost. Then ask the user.
2. Run `orc lead stop <domain>` for each lead.
3. Run `orc service remove`, or `tmux -L orcd kill-server`.
4. Run `npm unlink -g tmux_orca`, or remove `~/.local/bin/orc`.
5. After a yes of the user, remove `~/.orc` and `~/orc`.

Branches `orc/<domain>/<task>` with work that is not merged stay in the repos. Node, Claude Code, linger and the conversations of the agents in `~/.claude/projects/` stay too.
