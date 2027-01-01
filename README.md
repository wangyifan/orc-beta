<p align="center">
  <a href="#orc-demo"><img src="docs/assets/banner.webp" alt="orc: One lead for each area of your work. It manages a group of Claude Code agents for you. Behind the text, the page of two leads and a phone with a question that waits for the user." width="100%" /></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4c4f57?style=flat" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-4c4f57?style=flat" alt="Platform: Linux and macOS" />
  <img src="https://img.shields.io/badge/Node-24%20or%20later-4c4f57?style=flat" alt="Node 24 or later" />
</p>

Starting five Claude Code sessions is easy. Keeping track of them is the hard part. orc gives each domain of your work a lead. A domain can be a product with several repos, your infrastructure, a data pipeline, or your ad campaigns. The lead is the expert for it: it knows the goal, remembers your decisions, and uses [your tools](docs/leads.md#repos-and-tools-of-a-lead).

Tell the lead what you want. It splits the work, starts workers in their own git worktrees, reviews their results, and reports to you. Follow and steer everything from the browser, your phone or the terminal.

**This is a beta.** If something does not work or is missing, [open an issue](https://github.com/wangyifan/orc-beta/issues/new/choose). &nbsp;·&nbsp; **[Watch the demo](#orc-demo)** &nbsp;·&nbsp; **[First task](#first-lead-and-first-task)** &nbsp;·&nbsp; **[Docs](#docs)**

# Install

## 1. Open Claude Code

On Linux or macOS. [Get Claude Code](https://code.claude.com/docs/en/overview)

## 2. Paste this

```text
Set up orc on this computer for me: https://github.com/wangyifan/orc-beta
Follow docs/agent-setup.md in that repo step by step.
```

## 3. Answer its questions

They are about `sudo`, your login and the trust in a directory. It takes about 5 minutes and downloads up to 550 MB.

## 4. Talk to orc-assistant

This lead creates your other leads, one for each domain of your work. Open http://127.0.0.1:4680, select `orc-assistant` and write:

```text
Add a lead for ~/projects/shop
```

Press "Approve", then "Start", and give the new lead its first task. [What happens on the way](#first-lead-and-first-task)

More: [requirements, installation by hand, update](#install-details)

<a name="orc-demo"></a>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/hero.png" />
    <img src="docs/assets/demo.webp" alt="A demo of orc in 80 seconds. 1: four leads, one for each area, take their places on the page. 2: the user asks the lead “shop” for gift cards, and it starts three workers. 3: the user adds that buyers pick the day of arrival, and the lead starts a fourth worker. 4: the user approves a command of a worker on a phone. 5: the lead reads a diff, finds a mistake and sends it back. 6: the lead reports four finished branches, and the user answers “merge”. 7: in the same chat, the user types @ and hands the launch over to the lead “marketing”. 8: three workers show a post, a picture and an email. 9: the lead sends the picture back, because it does not say that buyers pick the day. 10: the lead shows the finished launch, and sends nothing without approval." width="960" />
  </picture>
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Leads and workers

Talk to one lead per domain. The lead splits your request, starts a worker for each part, and reads the result before it reports. You do not have to watch: a worker that is done wakes its lead.

[Docs →](docs/leads.md)

</td>
<td width="50%">
  <img src="docs/assets/leads-and-workers.png" alt="A chat: the user asks for two things, and the lead “billing” starts one worker for each of them" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Parallel worktrees

Each task gets a new worktree on its own branch, so workers do not change the files of each other or your checkout. You set how many workers run at the same time, per domain and for the machine. More tasks wait in a queue.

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

A permission prompt or a question of Claude shows as buttons with the options of Claude Code. Only you can answer, not a lead. Your phone reaches the page through [Tailscale](https://tailscale.com), with a login.

[Docs →](docs/web-ui.md#login)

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

### "@" and quotes

Type "@" in any chat to send your message to another lead. Quote an earlier message, or a part of it, so that the lead knows what you mean. Quotes also work in the chat that is open.

[Docs →](docs/web-ui.md#a-message-to-another-lead)

</td>
<td width="50%">
  <img src="docs/assets/to-another-lead.png" alt="The chat of the lead “docs”: the message in the text field goes to the lead “mobile” and quotes the last answer of “docs”" width="100%" />
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Memory in plain files

A lead keeps the facts of its domain in Markdown files that you can read and edit. If all domains need a fact, the lead proposes it, and you approve or reject it.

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

- **[Config by chat](docs/config.md#changes-with-a-draft)**: tell the lead `orc-assistant` what to change, and approve its diff.
- **[Files in a prompt](docs/web-ui.md#files-in-a-prompt)**: add images, PDFs, text, HTML, Office and ZIP files.
- **[Slack pings](docs/status-and-pings.md)**: get a message when a session is done, needs you, or has an error.
- **[Recovery](docs/runbook.md#runbook)**: after a crash or a reboot, the leads continue their conversations.
- **[Model and effort](docs/config.md#model-and-effort-of-workers)**: set them for all workers, one domain, or one task.
- **[Env files](docs/tasks.md)**: orc copies ignored files that you name, such as `.env.local`, into each new worktree.
- **[Cleanup](docs/tasks.md)**: `orc gc` removes old workers whose work is merged.
- **[A command for everything](docs/tasks.md)**: what you do with an agent in the page also works with `orc`.

## How the swarm works

You talk to one lead for each domain. The lead splits your request into tasks and starts a worker for each task. The workers run at the same time, each in its own git worktree, so they do not change the files of each other.

There are two ways for messages. Workers always report to their lead. If several workers solve the same problem, the lead can also give them a board, where they tell each other what they find.

### The lead and its workers

<p align="center">
  <img src="docs/assets/swarm-messages.webp" alt="Picture with three floors: you on a phone at the top, the page of the lead below it, and the pages of three workers at the bottom. Five steps connect them. 1: you send a request to the lead. 2: the lead gives a task to each worker. 3: a worker reports, and the report goes into the inbox of the lead. 4: the lead reviews the work. 5: the lead sends you the result. A question or a permission prompt of a worker goes directly to you." width="640" />
</p>

1. **Request.** You tell the lead what you want.
2. **Task.** The lead starts a worker with `orc new`. It can write to the worker later with `orc send`.
3. **Report.** When a worker ends its turn, orc puts its last answer into the inbox of the lead. The daemon delivers it when the lead is idle. So the lead does not have to ask, and a report does not interrupt it.
4. **Review.** The lead reads the diff. If something is wrong, it sends the work back to the same worker.
5. **Result.** The lead reports to you.

A question or a permission prompt of a worker goes to you, because only you can answer it. You can also [write to a worker directly](docs/leads.md#work-with-a-worker-directly). The lead then gets a copy, and its own messages to that worker wait until the worker is released. Leads of different domains can send [mail](docs/leads.md) to each other.

### The board

<p align="center">
  <img src="docs/assets/swarm-board.webp" alt="Picture of the board “faster-tests”, and below it, side by side, the pages of the lead and of the three workers test-cache, test-runner and test-setup. The board has three posts. test-setup, 14:05: “Fact: setup takes 40 of 60 s. So I work on that now.” test-cache, 14:09: “Failed idea: a bigger cache. Still 60 s, so do not try it.” lead, 14:12: “test-cache: help test-setup. test-runner merges at the end.” All four write with “orc post”. New posts arrive at the workers by themselves. The lead has to read them with “orc board”." width="640" />
</p>

The board is a shared place for one problem. Each worker on it and the lead can write a post at any time, with `orc post`.

For example, three workers try to make the same slow test run faster. One finds out that the setup takes most of the time. Another one tries a bigger cache and gains nothing. Each of them writes this on the board, and the others know it while they still work.

- **A post comes by itself.** orc gives it to each other worker on the board one time: after its next tool call, or with its next prompt.
- **A post wakes nobody.** A worker that is done stays done, and sees the post with its next prompt.
- **The lead looks when it wants.** It reads the board with `orc board`, and gets no post by itself.

Use one board for each problem, and none for separate tasks: each post costs the attention of every other worker on the board. [More about boards →](docs/tasks.md#a-board-for-workers-on-the-same-problem)

### What runs on your machine

- **Leads and workers** are normal `claude` processes in tmux, with your login and your settings of Claude Code. orc adds hooks, permission rules and a text for the role.
- **The daemon** (`orc daemon`) delivers messages, starts tasks from the queue, and restarts leads that crashed.
- **The web UI** (`orc web`) reads the files of orc, tmux and the transcripts of Claude Code.
- **All state is in files** in `~/.orc`. You can restart the daemon and the web UI at any time, and the agents run on.

## Install details

Agents: read [docs/agent-setup.md](docs/agent-setup.md) before you run a command. It has the exact steps, the questions for the user, and the checks.

**Requirements.** Linux or macOS (some steps are [different on a Mac](docs/macos.md)), Node 24 or later, tmux 3.2 or later, git, a C++ compiler with `make` and Python 3 (npm compiles one package), and [Claude Code](https://code.claude.com/docs/en/overview) with a login.

**By hand.** Run these commands:

```bash
git clone https://github.com/wangyifan/orc-beta.git ~/orc
cd ~/orc
make build
npm link
orc init
orc service install
orc lead start orc-config
```

| Command | What it does |
|---|---|
| `git clone` | orc runs from `~/orc` later, so do not move this directory. |
| `npm link` | Puts `orc` on PATH |
| `orc init` | Writes the config and the first lead into `~/.orc`. It changes no file that is there. |
| `orc service install` | Starts the daemon and the page as two systemd user services, or as two LaunchAgents on macOS. On a Linux without systemd, run `orc daemon` and `orc web` in two terminals in its place. |

On Linux with systemd, also run `loginctl enable-linger`. The services then start at boot, and run on when you log out.

The lead that you start is `orc-assistant`: it creates all other leads. Commands call it `orc-config`. Go on with [step 4](#4-talk-to-orc-assistant).

**Update.** Run `make beta-update` in the directory of orc (since `v0.6.0`). It gets the new version, builds it, and restarts the services and the leads. An older version and an installation from an archive have [another way](docs/runbook.md#update-orc). `make status` shows what runs, and `make help` lists all targets.

**Remove.** Follow the steps in [Remove orc](docs/agent-setup.md#remove-orc). Commit or merge the work of your workers first.

### First lead and first task

**Each lead and each worker uses your limits.** It is a full Claude Code session, so it counts toward the limits of your Claude subscription, or toward your API costs. More workers at the same time use them up faster. You set how many run at the same time with [`max_workers` and `max_workers_total`](docs/config.md). With a subscription, the bar at the bottom of the left column shows how much of the [5-hour and the weekly limit](docs/status-and-pings.md#usage-limits) is used.

[Step 4](#4-talk-to-orc-assistant) of the installation creates your first lead. This happens on the way:

1. At the first start of a lead, Claude Code asks if you trust its directory. Answer in the chat, for `orc-assistant` and later for the new lead. After that, Claude Code can also ask "Make auto mode your default permission mode?". This is a question of Claude Code and not of orc, and orc works with both answers.
2. A domain needs at least one git repo, also for work without code: if you have none, `orc-assistant` helps you to make it. The repo needs a commit and a branch `main` or `master`, or a remote with a default branch. `orc-assistant` looks at the repo and proposes a name, a goal, the checks and the number of workers. Claude Code can ask you before it reads the repo.
3. Correct what is wrong in the chat before you press "Approve". Then "Start" is below "Next steps".
4. Select the new lead, and tell it what you want, for example: "Let a worker add a test for the login. Report when it is done."
5. The worker shows below the lead. For a new repo, it asks about trust one time too.
6. The lead reviews the result and reports to you. The work is on the branch `orc/shop/<task>`. Ask the lead to merge it, or do it yourself.

Tell `orc-assistant` also about each later change, for example "the shop lead may run 3 workers".

**Without `orc-assistant`**, you write the YAML yourself: [Add a domain by hand](docs/config.md#add-a-domain-by-hand). **Without the browser**, the same works with commands:

| Command | What it does |
|---|---|
| `orc approve shop/lead` | Shows the question about trust |
| `orc approve shop/lead 2` | Selects the answer with this number |
| `orc send shop/lead "Let a worker add a test for the login."` | Gives the lead a task |
| `orc ls` | Lists all sessions and their status |
| `orc read shop/lead` | Prints the last answer |

> [!WARNING]
> **A new installation has no login.** Each program and each user of this computer can open the page and control your agents, and so your user account. Other computers and other websites cannot.
>
> `make web-token` in the directory of orc adds a login. Use it if other people have an account on this computer. A phone or another computer needs it in each case: read [Login](docs/web-ui.md#login) first.

## What it does not do

orc works only with Claude Code, for one user on one machine with Linux or macOS. It has no version for Windows, runs no agents on other hosts, and has no accounts for a team. It does not open pull requests by itself.

orc is not a sandbox. An agent runs as your user, with the permission rules of Claude Code. The limits between domains and roles stop mistakes, not an agent that wants to get around them.

## Docs

| Page | What is in it |
|---|---|
| [Setup by an agent](docs/agent-setup.md) | The exact steps and checks for a coding agent that installs orc |
| [Setup and runbook](docs/runbook.md) | Services, logs, updates, what happens after a crash, and what to do if something does not work |
| [macOS](docs/macos.md) | What is different on a Mac, a trial that you can run, and what is tested there |
| [Config](docs/config.md) | All files and keys in `~/.orc`, the model and effort of workers, domains |
| [Tasks](docs/tasks.md) | `orc new`, `send`, `read`, `approve`, `rm`, `resume` and `gc`, the queue, names, boards |
| [Leads](docs/leads.md) | Start and stop a lead, mail, handoffs, direct work with a worker |
| [Web UI](docs/web-ui.md) | The page, access from a phone, themes, sounds, pictures of the leads, files and quotes in a prompt, "@" |
| [Personas and memory](docs/personas-and-memory.md) | What an agent knows at its start, who can write which facts |
| [Status and pings](docs/status-and-pings.md) | What each status means, and Slack messages |
| [Development](docs/development.md) | The modules, and what to look at when Claude Code changes |
| [Contributing](CONTRIBUTING.md) | How to report a problem, propose a change, or [report a security problem](SECURITY.md) in private |

`orc --help` lists all commands.

## Developing

```bash
make -j3 --output-sync test build
```

This checks the types, runs the unit tests, and compiles `src/` to `dist/`. The tests use a fake tmux and need no login. [Development](docs/development.md) has a map of the code, the rule for commit messages and the steps of a release.

## License

[MIT](LICENSE)
