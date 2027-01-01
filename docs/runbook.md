# Setup and runbook

`orc` runs many Claude Code agents on one machine. Each task gets its own git worktree, tmux session and `claude` process.

`orc --help` lists the commands.

## Setup

The steps by hand are in [Install details](../README.md#install-details). A coding agent uses [Setup by an agent](agent-setup.md), which also has a check for each step and says how to remove orc.

`orc init` writes the first files into `~/.orc`: the config and the lead `orc-assistant` (domain `orc-config`), which [sets up all other leads](config.md#changes-with-a-draft) in its chat. It changes no file that is there. The page of a new installation has [no login](web-ui.md#login).

The daemon delivers messages, starts queued tasks, and starts leads again after a crash or a reboot. The other commands work without it, but print a warning if they need it.

`orc service install` writes two systemd user services, `orc-daemon` and `orc-web`. They get the environment of your interactive shell (`$SHELL` must be bash or zsh). Without `loginctl enable-linger`, the services start at your first login, and at your last logout they stop, together with the agents that they started. The command warns if linger is off. If `enable-linger` fails, run `sudo loginctl enable-linger <user>`. Without systemd, run `orc daemon` and `orc web` in two terminals.

The commands on this page are for Linux. [macOS](macos.md#services) has LaunchAgents and other commands for the services and their logs.

## Runbook

Run the `make` targets in the directory of orc. `make help` lists all of them. They find out if the services run with systemd, as LaunchAgents of macOS or in the tmux server `orcd`, and check that a service works after its restart. Only you can restart something: a target refuses in a session of orc.

| Task | Command |
|---|---|
| Look at the services and all sessions | `make status`, or `systemctl --user status orc-daemon orc-web` |
| Read the logs of the services | `make logs`, or `journalctl --user -u orc-daemon -u orc-web -f` |
| Restart the services | `make restart-services`, or `systemctl --user restart orc-daemon orc-web` |
| Restart all leads that run | `make restart-leads`, or `orc lead restart <domain>` for each one. A lead that is in a turn or has a question refuses. The target goes on with the others, and prints the command for later. |
| Restart the services and all leads | `make restart` |
| Read errors of hooks and pings | `~/.orc/logs/hooks.log` (moves to `hooks.log.1` above 1 MB) |
| Update orc | See [Update orc](#update-orc) |
| Use a new Node version or a changed `~/.zshrc` | `npm link` for a new Node, then `orc service install` |
| Add the lead `orc-assistant` to an installation without it | `orc init`, then `orc lead start orc-config`. Nothing else changes. |
| Change `config.yaml`, a domain or a persona | Use a [draft](config.md#changes-with-a-draft), or edit the file and run `orc config check`. Then see [what the change needs](config.md#what-a-change-needs-to-work). |
| Restart the page after a change of `web` | `make restart-web`, or `systemctl --user restart orc-web` |
| Add a [login](web-ui.md#login) to the page, change its password, or log all browsers out | `make web-token` |
| Switch the login of the page off | Delete `~/.orc/web-token`, then run `make restart-web` |
| Clean up | `orc gc --dry-run`, then `orc gc` |
| Stop orc | `orc service remove`. The agents run on. `orc lead stop <domain>` stops a lead. |

The agents run in tmux servers. A restart or a crash of a service does not stop them.

What happens when something ends:

| Event | Result |
|---|---|
| Reboot, or a lead crashes | The daemon starts the lead again, usually within 10 s. It waits until one minute after the last start of this lead, so the lead can show `exited` for up to about a minute, for example after a reboot. The lead continues its conversation. If it was in the middle of a turn, it gets a message. |
| A worker crashes, or a reboot stops it | The status is `exited`. The lead gets a message and can run `orc resume`. Without a lead, you get a ping. |
| You close a session with `/exit` or Ctrl-C | It stays closed. The lead hears about a worker that was not done. |
| A lead or a worker goes to the background of Claude Code | Its turn goes on. The daemon opens it in the terminal again within 10 s, at most once a minute. |
| `orc lead stop` | The lead stops, also in the background, and stays stopped, also after a reboot. The next `orc lead start` continues its conversation. |
| `orc lead new` | The lead starts with an empty conversation. All rows above then apply to the new conversation. |

If something does not work:

- **A command warns that the daemon does not run**: look at `systemctl --user status orc-daemon` and its log.
- **`make build` fails**: `EBADENGINE` means that Node is older than 24. `g++: No such file` or `find Python` means that npm cannot compile `node-pty`: install a C++ compiler, `make` and Python 3.
- **The web page does not open**: read the log of `orc-web`. After a boot, it tries again every 5 s until Tailscale has its address. An address of Tailscale also needs a login: run `make web-token`.
- **The web page says "this page has no login, so it answers only at localhost"**: open it at http://127.0.0.1:4680, or run `make web-token` to use another name.
- **A new session shows `waiting (input)`**: run `orc approve <session>`. Claude Code can show the folder trust dialog. If it stays `starting`, look at it with `orc attach <session>`.
- **A lead went to the background of Claude Code**, for example with `/background` or the left arrow: see [Leads](leads.md#a-lead-in-the-background).
- **`orc lead stop` says that it cannot see if the lead runs in the background, or that it left a session alone**: look with `claude agents`, and run `claude stop <id>` if the session is the old lead. orc needs `claude agents --json`, which an older Claude Code does not have. If the lead still runs there, each `orc lead start` ends at once.
- **`orc rm` says that it removed nothing** because of a session in the background: see [Tasks](tasks.md#a-worker-in-the-background).
- **`orc rm` says that it left a process alone**: look at it with `ps -fp <number>`, and see [Tasks](tasks.md#tasks).
- **No Slack message**: run `orc notify <session>`. A tmux server keeps the environment of its start, so a new token applies after all sessions of the domain have ended.

## Update orc

`orc --version` shows which version you have. `~/.orc` does not change. For an orc without git, see [below](#update-orc-from-an-archive). In a clone, for example of `orc-beta`, run this in the directory of orc:

```bash
make beta-update
```

It gets the new version, builds it, and restarts the services and all leads that run. It changes nothing if you have local changes. If a step fails, it stops and says what runs now. If a lead refuses the restart, it prints the command for later. Then [reload the page](web-ui.md#after-an-update) in each browser. Workers that run keep what they had at their start.

An older version does not have this target. Run `git pull && make build && orc service install` there, and then the steps below.

### After an update by hand

- **Without systemd**, `orc service install` refuses, because a daemon runs outside of the service. Stop `orc daemon` and `orc web`, and start both again. With the tmux server of [Setup by an agent](agent-setup.md#6-start-the-services), run `tmux -L orcd kill-server` and the two `tmux` commands from there.
- **Restart each lead** with `orc lead restart <domain>`. A lead gets new rules for its role and new permission rules only at its start. It continues its conversation. The command refuses while the lead is in a turn or has a question for you, so run it again later. `make restart-leads` does this for all leads.
- Workers that run keep what they had at their start. [Reload the page](web-ui.md#after-an-update) in each browser.

### Update orc from an archive

Do not unpack a new archive over the old directory: files that the new version does not have would stay there, and `make build` would compile them. Build the new version next to the old one, and then exchange the two directories. `orc-<version>.tgz` is the archive of the release:

```bash
mkdir ~/orc-new && tar xzf orc-<version>.tgz -C ~/orc-new --strip-components 1
make -C ~/orc-new build
mv ~/orc ~/orc.old && mv ~/orc-new ~/orc
orc service install
```

The agents run on, because the path stays the same. Now do the steps of [After an update by hand](#after-an-update-by-hand). To go back, exchange the directories again, run the last command, and do the same steps. Delete `~/orc.old` when all is well.

## Go back to an older config

`~/.orc/config.git` has each approved version of `config.yaml`, `domains/*.yaml` and `personas/*.md`. A change by hand gets there with the next approval. Run these commands in `~/.orc`:

| Command | What it does |
|---|---|
| `git --git-dir config.git log --stat` | Lists all versions |
| `git --git-dir config.git show 936a50f` | Shows one change |
| `git --git-dir config.git --work-tree . diff` | Shows the changes by hand since the last approval |

Then bring back the files of the version that you want:

```bash
git --git-dir config.git --work-tree . checkout 936a50f -- domains/web.yaml personas/web.md
orc config check
```

- `checkout` overwrites the live files that you name, also a change by hand that is not in the history. Look at the `diff` first.
- To bring back a removed file, use the version before the removal: `checkout <commit>~ -- <file>`.
- Then see [what the change needs](config.md#what-a-change-needs-to-work). The next approval saves the result in the history.
- Do not run a plain `git init` in `~/.orc`. With a `.git` there, Claude Code takes `~/.orc` as the project of all leads, and an approval in one lead counts for all.

## Backup

`scripts/backup.sh <directory>` makes a snapshot of `~/.orc` (or of `ORC_HOME`) in `<directory>/<YYYY-MM-DD_HHMMSS>/`. Each snapshot has all files. A file that did not change is a hard link to the snapshot before, so it needs no more space. The script keeps the newest 30 snapshots. It needs `rsync` and `flock`, and macOS has no `flock`.

A second disk in the same machine helps if a disk breaks, or if somebody deletes a file by mistake. It does not help if the machine is lost.

### Setup

1. Create the directory on the other disk. The snapshots have the token of the web UI, so only you may open it:

   ```bash
   mkdir -m 700 /mnt/disk2/orc-backups
   ```

   The script never creates this directory. If the disk is not mounted, it stops with an error and does not fill the system disk.
2. Make the first snapshot:

   ```bash
   /path/to/orc/scripts/backup.sh /mnt/disk2/orc-backups
   ```

3. Run the script once a day with cron, for example at 4:15. Add the line with `crontab -e`, because orc does not change your crontab:

   ```
   15 4 * * * /path/to/orc/scripts/backup.sh /mnt/disk2/orc-backups 2>&1 | logger -t orc_backup
   ```

   If your home of orc is not `~/.orc`, put `ORC_HOME=/path/to/home` before the path of the script.
4. Look at the result with `journalctl -t orc_backup`. A good run writes one line, such as `2026-12-29_041500: 1.2M new, 12 of at most 30 snapshots`. orc sends no message if a backup fails.

A run that fails deletes no snapshot. It can leave a directory with the ending `.partial`, which the next run removes. A snapshot without this ending is complete.

### What is in a snapshot

| In it | Not in it |
|---|---|
| The memory, with the proposals | The worktrees (`~/.orc/<domain>/worktrees/`). Work that a worker has not committed is in no backup. Its commits are only in the repo. |
| `config.yaml`, the domains, your personas, their history (`config.git`) and sounds, the token of the web UI | The repos |
| The state, tasks, messages and handoffs of all sessions, the other files of the leads, and the order of the leads on the page (`lead-order.json`) | The conversations of Claude Code (`~/.claude/projects/`) |

### Get one file back

Do not edit a file in a snapshot: the other snapshots can share it. Copy it. Here, `ls` lists all versions of a memory fact:

```bash
cd /mnt/disk2/orc-backups
ls -l */memory/web/use-utc.md
diff 2026-12-28_041500/memory/web/use-utc.md ~/.orc/memory/web/use-utc.md
cp -p 2026-12-28_041500/memory/web/use-utc.md ~/.orc/memory/web/use-utc.md
```

If a fact was deleted, its line in `MEMORY.md` of the same directory is gone too. Copy that line back.

### Restore all

Restore to the same path as before, because the state files have full paths. If the repos are lost too, clone them to their old paths first.

1. Stop the services, first of all. The daemon would start the leads again:

   ```bash
   systemctl --user stop orc-daemon orc-web
   ```

2. End the agents that still run. This stops each turn. Run the command for each domain:

   ```bash
   tmux -L orc-<domain> kill-server
   ```

3. If there still is a `~/.orc`, keep it: `mv ~/.orc ~/.orc.old`.
4. Copy the snapshot. The `/` at the end of both paths is necessary:

   ```bash
   rsync -a /mnt/disk2/orc-backups/2026-12-28_041500/ ~/.orc/
   ```

5. If `~/.orc.old` still has the worktrees, move them back, for each domain. This also saves work without a commit:

   ```bash
   mv ~/.orc.old/<domain>/worktrees ~/.orc/<domain>/
   ```

6. Look at `orc ls` and `orc gc --dry-run`. All sessions are `exited` or `queued`.
7. Start the services: `systemctl --user start orc-daemon orc-web`.

The daemon then does the same as after a reboot:

- It starts the leads again, except those that you had stopped. A lead continues its conversation. If `~/.claude/projects/` is lost, it starts with an empty one.
- It tells each lead which workers ended before they were done. This message says that the worktree is still there, also if it is gone.
- It starts the tasks that were in the queue at the time of the snapshot, and delivers the messages that waited then, also if this happened already.

A worker whose worktree is gone stays in `orc ls` as `exited`:

- `orc gc --dry-run` prints `orphan: session web/fix-login has no worktree (remove it with "orc rm web/fix-login")`.
- `orc resume` refuses with `web/fix-login has no worktree any more`.
- To continue it, make the worktree again from its branch. `-f` is necessary, because git still knows the old one:

  ```bash
  git -C <repo> worktree add -f ~/.orc/web/worktrees/fix-login/<repo name> orc/web/fix-login
  orc resume web/fix-login "Your worktree is new. Work without a commit is lost."
  ```

- To give it up, run `orc rm web/fix-login`. It keeps the branch if the branch has commits that are not in the default branch.
