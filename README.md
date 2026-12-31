<h1 align="center">
  <img src="web/icon.svg" alt="" width="56" valign="middle" />&nbsp; orc
</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4c4f57?style=flat" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20(experimental)-4c4f57?style=flat" alt="Platform: Linux, and macOS (experimental)" />
  <img src="https://img.shields.io/badge/Node-24%20or%20later-4c4f57?style=flat" alt="Node 24 or later" />
</p>

<h3 align="center">Many Claude Code agents on one machine, and one lead per project to talk to.</h3>

<p align="center">
  You tell a lead what you want. The lead plans the work, gives tasks to workers, reviews the results and reports to you.
  Each worker is a Claude Code session with its own git worktree, branch and tmux session.
  You see and steer all of them from the browser, the phone or the terminal.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> &nbsp;·&nbsp; <a href="#first-lead-and-first-task"><b>First task</b></a> &nbsp;·&nbsp; <a href="#docs"><b>Docs</b></a>
</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="The web UI of orc: six leads with their pictures in the left column, the five workers of the lead “shop” below it, and the chat in which this lead starts a worker, reads its result and reports to the user" width="960" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Leads and workers

Talk to one lead per project. The lead splits your request, starts a worker for each part, and reads the result before it reports. You do not have to watch: a worker that is done wakes its lead.

[Docs →](docs/leads.md)

</td>
<td width="50%">
  <img src="docs/assets/leads-and-workers.png" alt="A chat: the user asks for two things, and the lead “billing” starts one worker for each of them" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Parallel worktrees

Each task gets a new worktree on its own branch, so workers do not change the files of each other or your checkout. You set how many workers run at the same time, per project and for the machine. More tasks wait in a queue.

[Docs →](docs/tasks.md)

</td>
<td width="50%">
  <img src="docs/assets/workers.png" alt="The five workers of the lead “shop”: two are done and one of these results is not read yet, one asks for the approval of a command, one is under the control of the user, and one is in the queue" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Chat or terminal

Read a session as a chat, or open the real Claude Code terminal in the browser. Both show the same session. `orc attach` opens it in your own terminal.

[Docs →](docs/web-ui.md)

</td>
<td width="50%">
  <img src="docs/assets/terminal.png" alt="The Terminal tab of a worker with the screen of Claude Code" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Take a worker over

Write to a worker yourself when you want to change its course. Its lead waits and gets a copy of what you wrote. When you release the worker, it writes a summary for the lead, and the lead goes on.

[Docs →](docs/leads.md#work-with-a-worker-directly)

</td>
<td width="50%">
  <img src="docs/assets/take-over.png" alt="A worker under the control of the user: two messages of the lead wait, and a button releases the worker" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Answer from the phone

A permission prompt or a question of Claude shows as buttons with the options of Claude Code. Only you can answer, not a lead. Your phone reaches the page through [Tailscale](https://tailscale.com).

[Docs →](docs/web-ui.md)

</td>
<td width="50%">
  <img src="docs/assets/approve.png" alt="A permission prompt for a shell command on a phone, with the command in its own block and four answers, from “Yes” to “No”" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Review a diff with notes

See all changes of a branch, also those without a commit. Select lines, write notes, and send them to the worker as one prompt.

[Docs →](docs/web-ui.md)

</td>
<td width="50%">
  <img src="docs/assets/review.png" alt="The Changes tab: a diff with a note below a changed line and the button “Send review”" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Memory in plain files

A lead keeps the facts of its project in Markdown files that you can read and edit. If all projects need a fact, the lead proposes it, and you approve or reject it.

[Docs →](docs/personas-and-memory.md#memory)

</td>
<td width="50%">
  <img src="docs/assets/memory.png" alt="A proposal for the global memory with the buttons “Reject” and “Approve”" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A fresh conversation

A long conversation loses details. Ask the lead for a handoff, edit it, and start a new conversation with it. The workers run on.

[Docs →](docs/leads.md#start-a-new-conversation)

</td>
<td width="50%">
  <img src="docs/assets/handoff.png" alt="The dialog “Replace the leader of infra” with the handoff of the lead in a text field" width="100%" />
</td>
</tr>
</table>

**Also in the box:**

- **[Files in a prompt](docs/web-ui.md#files-in-a-prompt)**: add images, PDFs and text files to a prompt in the chat.
- **[Slack pings](docs/status-and-pings.md)**: get a message when a session is done, needs you, or stops with an error.
- **[Sounds](docs/web-ui.md#sounds-of-your-own)**: the page rings when a session needs you and when a lead is done. You can use your own sound files.
- **[Dark and light theme](docs/web-ui.md)**: the page follows your system, or the choice that you make with a button.
- **[Recovery](docs/runbook.md#runbook)**: after a crash or a reboot, the daemon starts the leads again, and they continue their conversations.
- **[Model and effort](docs/config.md#model-and-effort-of-workers)**: set a default for all workers, for one project, or for one task.
- **[Personas](docs/personas-and-memory.md#personas)**: give the agents of a project a goal and your own notes, without a change in its repo.
- **[Config by chat](docs/config.md#changes-with-a-draft)**: tell the lead `orc-assistant` which project to add or what to change. It drafts the config and the personas, and you approve the diff.
- **[Mail between leads](docs/leads.md)**: the lead of one project can ask the lead of another one for something.
- **[Names](docs/tasks.md)**: `/rename` gives a worker a name that you recognize.
- **[Pictures of the leads](docs/web-ui.md#pictures-of-the-leads)**: each lead gets one of ten robots automatically, or a picture that you choose: a robot, one of ten flowers or your own file. A large preview opens when the mouse is over the picture.
- **[Env files](docs/tasks.md)**: orc copies the ignored files that you name, such as `.env.local`, into each new worktree. It refuses a file that git does not ignore.
- **[Cleanup](docs/tasks.md)**: `orc gc` removes old workers whose work is merged, and keeps those with work that you could lose.
- **[A command for everything](docs/tasks.md)**: what you do with an agent in the page, you can also do with an `orc` command.

## How it works

```
┌────────────────────────────────────┐
│ you: browser, phone or terminal    │
└──┬─────────────────────────────────┘
   │ web UI or `orc` commands
   ▼
┌────────────┐  mail  ┌──────────────┐
│ lead shop  │◄──────►│ lead billing │
└──┬───────▲─┘        └──────────────┘
   │ tasks │ reports, by the daemon
   │       └─────────────────────────┐
   │  ┌───────────────────────────┐  │
   ├─►│ check-address-at-checkout ├──┤
   │  │ worktree, tmux            │  │
   │  └───────────────────────────┘  │
   │  ┌───────────────────────────┐  │
   └─►│ check-csv-import-rows     ├──┘
      │ worktree, tmux            │
      └───────────────────────────┘
```

- **Lead and worker** are normal `claude` processes in tmux. They use your login and your settings of Claude Code. orc adds hooks, permission rules and a text for the role.
- **The daemon** (`orc daemon`) delivers messages, starts tasks from the queue, and starts leads again that crashed.
- **The web UI** (`orc web`) reads the files of orc, tmux and the transcripts of Claude Code.
- **All state is in files** in `~/.orc`. You can restart the daemon and the web UI at any time. The agents run on.

## Install

**With your coding agent.** Give it this prompt:

```text
Set up orc on this computer for me: https://github.com/wangyifan/orc-beta
Follow docs/agent-setup.md in that repo step by step.
```

Agents: read [docs/agent-setup.md](docs/agent-setup.md) before you run a command. It has the exact steps, the questions for the user, and the checks.

**By hand.** You need Linux, or macOS (experimental: read [macOS](docs/macos.md) first), Node 24 or later, tmux 3.2 or later, git, a C++ compiler with `make` and Python 3 (npm compiles one package), and [Claude Code](https://code.claude.com/docs/en/overview) with a login.

```bash
git clone https://github.com/wangyifan/orc-beta.git orc
cd orc                    # orc runs from this directory later, so do not move it
make build
npm link                  # puts `orc` on PATH
orc init                  # writes the config, the token of the page and the first lead into ~/.orc
orc service install       # two systemd user services, or two LaunchAgents on macOS
loginctl enable-linger    # only Linux: start them at boot, and keep them when you log out
orc lead start orc-config
```

On a Linux without systemd, run `orc daemon` and `orc web` in two terminals in place of the two lines with `service` and `loginctl`.

`orc init` changes no file that is there. The lead that you start is `orc-assistant`: it creates all other leads. Commands call it `orc-config`.

### First lead and first task

1. Open http://127.0.0.1:4680 and log in with the token. `cat ~/.orc/web-token` shows it.
2. Select `orc-assistant`. At the first start, Claude Code asks if you trust its directory. Answer in the chat.
3. Tell it which project needs a lead, for example: "Add a lead for ~/projects/shop". The repo needs a commit and a branch `main` or `master`, or a remote with a default branch. `orc-assistant` looks at the repo and proposes a name, a goal, the checks and the number of workers. Claude Code can ask you before it reads the repo.
4. Correct what is wrong in the chat. Then press "Approve", and "Start" for the new lead.
5. Select the new lead, answer the same question about trust, and tell it what you want, for example: "Let a worker add a test for the login. Report when it is done."
6. The worker shows below the lead. For a new repo, it asks about trust one time too.
7. The lead reviews the result and reports to you. The work is on the branch `orc/shop/<task>`. Ask the lead to merge it, or do it yourself.

Tell `orc-assistant` also about each later change, for example "the shop lead may run 3 workers".

**Without `orc-assistant`**, you write the YAML yourself: [Add a domain by hand](docs/config.md#add-a-domain-by-hand). **Without the browser**, the same works with commands:

```bash
orc approve shop/lead      # shows the question about trust
orc approve shop/lead 2    # selects the answer with this number
orc send shop/lead "Let a worker add a test for the login. Report when it is done."
orc ls                     # all sessions and their status
orc read shop/lead         # the last answer
```

> [!WARNING]
> The token of the web UI gives full control of your agents, and so of your user account. The page listens only on localhost and Tailscale addresses. Read [Web UI](docs/web-ui.md) before you open it to your phone.

## What it does not do

orc works only with Claude Code, for one user on one machine. It runs on Linux. macOS is experimental: a trial ran on one Mac with Apple silicon, also with the real Claude Code, but nobody has tested an Intel Mac, a normal setup, or the start after a reboot. See [macOS](docs/macos.md). It has no version for Windows, runs no agents on other hosts, and has no accounts for a team. It does not open pull requests by itself.

orc is not a sandbox. An agent runs as your user, with the permission rules of Claude Code. The limits between projects and roles stop mistakes, not an agent that wants to get around them.

## Docs

| Page | What is in it |
|---|---|
| [Setup by an agent](docs/agent-setup.md) | The exact steps and checks for a coding agent that installs orc |
| [Setup and runbook](docs/runbook.md) | Services, logs, updates, what happens after a crash, and what to do if something does not work |
| [macOS](docs/macos.md) | Experimental: what is different on a Mac, what is tested there, and the trial |
| [Config](docs/config.md) | All files and keys in `~/.orc`, the model and effort of workers, domains |
| [Tasks](docs/tasks.md) | `orc new`, `send`, `read`, `approve`, `rm`, `resume` and `gc`, the queue, names |
| [Leads](docs/leads.md) | Start and stop a lead, mail, handoffs, direct work with a worker |
| [Web UI](docs/web-ui.md) | The page, access from a phone, sounds, pictures of the leads, files in a prompt |
| [Personas and memory](docs/personas-and-memory.md) | What an agent knows at its start, who can write which facts |
| [Status and pings](docs/status-and-pings.md) | What each status means, and Slack messages |
| [Development](docs/development.md) | The modules, and what to look at when Claude Code changes |

`orc --help` lists all commands.

## Developing

```bash
make -j3 --output-sync test build    # type check, offline unit tests, compile src/ to dist/
```

The tests use a fake tmux and need no login. [Development](docs/development.md) has a map of the code, the rule for commit messages and the steps of a release.

## License

[MIT](LICENSE)
