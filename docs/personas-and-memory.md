# Personas and memory

## Personas

Each session gets a text in its system prompt. `orc persona show <domain> [--worker]` prints it. It has these parts:

1. The rules of the role: `personas/base-lead.md` or `personas/base-worker.md` in this repo. The lead of `orc-config`, which the page shows as `orc-assistant`, also gets `personas/orc-config.md`, which says how it writes a [draft](config.md#changes-with-a-draft).
2. The repos, checks and limits from `domains/<domain>.yaml`.
3. The goal and the notes from `~/.orc/personas/<domain>.md`. This file is optional.
4. The memory indexes.

A worker with a [board](tasks.md#a-board-for-workers-on-the-same-problem) also gets `personas/worker-board.md`. `orc persona show` does not print this part.

A change applies to new sessions. A lead that runs needs `orc lead restart <domain>`. The lead of `orc-config` writes the file for you as a [draft](config.md#changes-with-a-draft), or you edit it by hand. `orc` does not write a `CLAUDE.md` into a worktree.

## Memory

```
~/.orc/memory/
  global/       facts for all domains
  <domain>/     facts of one domain
  proposals/    facts that a lead proposes for global/
```

Each scope has a `MEMORY.md` index with one line per fact, and one file per fact. A session gets the indexes of `global` and its domain at the start, and reads a fact file when it needs it.

| | `global/` | own domain | other domains | `proposals/` | Config and personas |
|---|---|---|---|---|---|
| Lead | read | read, write | no write | `orc propose` | no write |
| Lead of `orc-config` | read | read, write | read | `orc propose` | read, and write a [draft](config.md#changes-with-a-draft) |
| Worker | read | read | no write | no write | no write |

"Config and personas" are `config.yaml`, `domains/`, `personas/` and the history `config.git/` in `~/.orc`. The lead of `orc-config` can also read the repos of all domains.

- `orc` sets these rights as permission rules of the session. They stop the file tools of Claude Code, and redirects and commands such as `cp` in Bash. **They do not stop a script that opens a file itself**, for example `python3 -c`. The persona forbids that.
- `orc` turns off the built-in auto memory of Claude Code for its sessions, because all workers of a repo would share it.

### After Claude Code compacts a conversation

A compaction replaces the conversation of a lead with a summary, and details get lost. So orc adds two texts to each compaction of a lead, also to `/compact` and to one while the lead is idle:

1. Before it, the instructions for the summary get a section "Facts for the memory": the lasting facts that are not in the memory yet.
2. After it, the lead gets the reminder to save these facts first, to say nothing about it, and to go on.

- The lead saves the facts in the same turn. After `/compact` or an idle compaction it does so with your next prompt.
- After `/compact`, Claude Code shows the first text in the terminal. An automatic compaction shows neither text.
- Workers get no text, because they cannot write memory. The status of the lead does not change.
- `orc compact` is something else: it cleans up the files of the memory.

A lead proposes a fact for all domains with `orc propose <file>`, and you decide:

```bash
orc proposals ls
orc proposals approve web-use-utc
```

`orc proposals reject web-use-utc` refuses it.

On the page, select "1 memory proposal" below the leads. An approved fact is in the index of each session after its next start.

`orc compact [<domain>]` asks the leads to clean up their memory. Run it each week with cron, for example on Sunday at 9:00. Cron has a short PATH, so give the full path of `node` and `orc`:

```
0 9 * * 0 /path/to/node /path/to/orc/dist/cli.js compact
```
