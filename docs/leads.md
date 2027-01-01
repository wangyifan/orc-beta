# Leads

| Command | What it does |
|---|---|
| `orc lead start web` | Starts the lead, or continues its last conversation |
| `orc attach web/lead` | Opens the lead in the terminal, so that you can give it work |
| `orc lead stop web` | Stops the lead |
| `orc lead restart web` | Stops and starts it: same conversation, present persona and rights |
| `orc lead handoff web` | Asks the lead to write down its work in progress |
| `orc lead new web` | Replaces the lead with one that has a new conversation |

Each lead is the expert for one domain: an area of your work, such as a product with several repos or your infrastructure. A new installation has one lead, `orc-assistant`. Its domain is `orc-config`, and commands need that name. To get another lead, tell `orc-assistant` "Add a lead for ~/projects/shop", see [Config](config.md#changes-with-a-draft).

A lead is a Claude Code session in `~/.orc/<domain>/`. It splits your request, starts workers with `orc new`, reviews their results and reports to you. After a crash or a reboot, the daemon starts it again: the conversation that it had last continues, also after `/clear`, `/resume` or `/branch`, with the present persona and memory. Close a lead with `orc lead stop`, or with `/exit` in the session.

A lead reads its persona and its permissions only at its start. `orc lead restart` gives it the present ones, for example after a [change of the config](config.md#what-a-change-needs-to-work). It refuses while the lead is in the middle of a turn or has a question open. It looks for the usual problems of a start before it stops the lead. If the start fails all the same, the daemon tries again. Background shells of the lead end. Only you can run it.

- A worker that is `done` or stops with an error reports to its lead. The daemon pastes the report when the lead is idle, so the lead does not poll.
- Workers that solve the same problem can share a [board](tasks.md#a-board-for-workers-on-the-same-problem). The lead reads it with `orc board <name>`.
- `orc mail <domain> <text|@file> [--subject S] [--reply-to ID]` writes to the lead of another domain. Only you and the leads can send mail. In the page, select "Mail" in the "⋯" menu of the lead and then "Write mail", or [type "@" in any chat](web-ui.md#a-message-to-another-lead).
- A lead answers with `--reply-to` and the id of the message. The id stands above each mail from another lead. orc refuses an id with other characters than letters, digits, `_` and `-`.
- Messages wait in `~/.orc/<domain>/mailbox/`. The daemon delivers them when the session is `done` or `waiting (idle)` and its input box is empty, and then deletes them.

## Repos and tools of a lead

A lead belongs to one domain, and a domain can have several [repos](config.md). For each task, the lead chooses the repo in which the worker gets its worktree.

- **Your tools work in leads and workers**: the programs on your computer, and the skills, plugins and MCP servers that you added to Claude Code for your user, for example with `claude mcp add --scope user`.
- **The tools of a repo work only in its workers**: its `.mcp.json` and its `.claude/skills/`. A lead runs in `~/.orc/<domain>/` and not in the repo, so it does not get them.

## A lead in the background

`/background` and the left arrow move a lead out of its terminal, into the background of Claude Code. It works on there, with its rights and its hooks.

- After `/background`, the daemon opens the lead in its terminal again. `orc lead start` does the same. The turn goes on, and the lead keeps its present persona until you stop and start it.
- After the left arrow, the terminal shows the list of agents of Claude Code, with all your sessions. Press Enter on the lead to return. `orc lead handoff` also brings the lead back.
- In such a lead, `/exit` only leaves the terminal, and the daemon opens it again. Close it with `orc lead stop`.
- `orc lead stop` and `orc lead new` also stop the lead in the background, with its older conversations there, for example from before a `/resume`. A turn that runs ends, with its tools. The conversations stay on disk.
- orc stops only a session that is the lead for sure. It names all others in the directory of the lead and leaves them alone, for example a session that you started from the list of agents. That one has the rights of the lead, and its status shows as the one of the lead.

## Start a new conversation

A long conversation loses details each time Claude Code compacts it. orc then reminds the lead to save the [lasting facts](personas-and-memory.md#after-claude-code-compacts-a-conversation), but not the work in progress. Start a new conversation when the topic changes:

1. Run `orc lead handoff web`. The lead saves lasting facts to its memory, and writes the work in progress to `~/.orc/web/handoff.md`.
2. When the lead is done, read the file. You can edit it.
3. Run `orc lead new web`. It stops the lead and starts a new one, with the present persona and memory. The new lead gets the handoff and the path of the old transcript, answers with a short status, and waits for you.

The web UI has the same steps: "Replace leader" in the "⋯" menu of the lead. See [Web UI](web-ui.md).

- Only you can run these two commands. A domain has one live lead, and orc never switches by itself.
- `orc lead new` refuses without a handoff. `--no-handoff` starts a lead without one: it gets only the path of the old transcript. Use it if the old lead is broken.
- It refuses while the lead is in the middle of a turn. Wait, or run `orc lead stop web` first. It also works for a lead that does not run.
- A handoff is used one time. orc then moves it to `~/.orc/web/state/handoff.old.md`, over the older one. `orc lead handoff` does the same with a file that nobody used.
- If the start fails, the handoff stays, and the old conversation is the present one again.
- Mail in the inbox goes to the new lead.
- The old conversation stays on disk, but orc does not continue it. Claude Code deletes a transcript after 30 days without a change (`cleanupPeriodDays` in its settings).

## Work with a worker directly

You can use `orc attach`, `orc send` and `orc interrupt` on every worker, and type in its terminal in the web UI. You then control that worker, and `orc ls` shows `[user]`. An answer to a dialog of Claude Code, such as a permission prompt, does not take the worker over:

- `orc send` of the lead waits, and the lead hears why.
- The lead gets a copy of each prompt that you write. The copy does not wake it.
- Your instruction wins over the task of the lead.

`orc release <session>` gives the worker back. If you wrote a prompt, the worker first writes a summary of what changed, and the lead gets it. The daemon releases a worker 10 minutes after your last prompt, your last key in the web terminal, or your detach. `orc attach` keeps the control while it is attached. An open web terminal does not.
