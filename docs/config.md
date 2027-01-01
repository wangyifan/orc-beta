# Config

`orc` reads `~/.orc`. Set `ORC_HOME` to use another directory. A domain is one area of your work with its own lead, such as a product with several repos or your infrastructure.

| File | Required keys | Optional keys |
|---|---|---|
| `config.yaml` | `max_workers_total` | `web.port`, `web.bind`, `web.token_file`, `web.sounds` (see [Web UI](web-ui.md)), `worker.model`, `worker.effort` |
| [`personas/<domain>.md`](personas-and-memory.md#personas) | `goal` in the front matter | text below it |
| `domains/<domain>.yaml` | `name`, `repos`, `max_workers` | [`display_name`](#display-name), `copy`, `checks`, `permissions.allow`, [`notify`](status-and-pings.md), `worker.model`, `worker.effort`, `avatar`, `avatar_color` (see [Pictures of the leads](web-ui.md#pictures-of-the-leads)) |

`orc init` writes the first files: `config.yaml` and the domain [`orc-config`](#changes-with-a-draft). It writes only what is missing and never changes a file that is there, so you can run it at any time. Only you can run it, not an agent. After `orc init`, the page has no login. [`make web-token`](web-ui.md#login) adds one.

`web.token_file` is the path of another file for the token of the page. No other user can have the right to read it, and the token has at least 8 characters. `make web-token` writes this file. If the key is there and the file is missing, `orc web` does not start. `orc web` also needs a token if `web.bind` has an address of Tailscale.

The loader rejects unknown keys and reports all problems at once. A wrong file in `web.sounds` is not an error: the page then uses the sound of orc and says why. A wrong file or a wrong name in `avatar` is not an error either: the page then shows letters, and the log of `orc web` says why. But a wrong `avatar_color` is an error, as for the other keys. The loader also does not look at the repos or the personas: `orc config check` does.

The name of a domain or a repo has lowercase letters, digits, `-` and `_`, and starts with a letter or digit. A domain cannot have one of these names: `domains`, `logs`, `memory`, `personas`, `global`, `proposals`, `orc`, `user`, `lead`.

`permissions.allow` is a list of [permission rules](https://code.claude.com/docs/en/permissions) of Claude Code. They apply to every session of the domain and add to your own settings.

**A wrong file stops all domains**, because each `orc` command reads the whole config first. So run `orc config check` after a change by hand. It lists all problems at once: those of the loader, each wrong persona, a persona without a domain, and a repo that does not exist or is not a git repo. Only the repo of `orc-config` can be without git, because orc can come from an unpacked archive. The check only reads, and it also works while the config is broken.

## Changes with a draft

The lead of the domain `orc-config` writes the config and the personas for you, and sets up the lead of a new domain. The page shows it as `orc-assistant`. Say in its chat what you want. It writes a draft, and only you can make it live. No agent can edit the live files with its tools.

`orc init` creates this domain, also on a computer that has orc without it. Then run `orc lead start orc-config`. Its repo is the directory of orc, so that the lead can read these docs. If you move that directory, change the path in `~/.orc/domains/orc-config.yaml`. The name `orc-config` is fixed. The [display name](#display-name) is yours to change.

- Write to it as to each lead, for example "add a lead for ~/projects/shop" or "the web lead may run 3 workers". For a new domain, it looks at the repo, proposes the name, the goal, the checks and the number of workers, tries the checks in a temporary clone and writes the persona. Then it says which buttons start the new lead.
- Claude Code can ask you before this lead reads a repo that is in no domain yet.
- Its answer has the diff. A "yes" in the chat approves nothing: use ["Approve" on the page](web-ui.md#changes-of-the-config) or `orc config approve`.
- It works only when you or another lead ask for something. The rules for all leads and workers (`personas/base-*.md` in this repo) are not its work.
- Its own rules are in `personas/orc-config.md` in this repo, and orc adds them to its persona. Put your own notes for it into `~/.orc/personas/orc-config.md`.

| Command | Who | What it does |
|---|---|---|
| `orc config draft` | the lead, you | Copies the live files to `~/.orc/orc-config/draft/`. It refuses if a draft with changes is there. `--new` starts again and moves the old draft to `draft.old/`. |
| `orc config check` | all | Checks the draft, or the live files if there is no draft |
| `orc config diff` | all | Prints the changes, the problems, the id of this version and what to do after the approval |
| `orc config approve [<id>]` | you | Makes the draft live. With an id, it refuses if the draft is another version now. |
| `orc config reject` | you | Moves the draft to `draft.old/`. The command prints how to undo it. |

- The draft has the layout of `~/.orc`: `config.yaml`, `domains/*.yaml` and `personas/*.md`. A new file is a new domain or persona, and a deleted file is a removal. Any other file is an error.
- `message.txt` in the draft has one line: what changes and why. It becomes the message in the history.
- `orc config approve` refuses a draft with a problem, and the removal of a domain that still has a lead, workers or worktrees.
- It also refuses if somebody has changed a live file since the start of the draft, and names the file. The lead then runs `orc config draft --new` and makes its change again.
- After the removal of a domain, its directory, its memory and the [copies of its pictures](web-ui.md#pictures-in-an-answer) in `~/.orc/.pictures/<domain>/` stay.
- If the live config itself is broken, only `orc config check` works. Repair the file by hand, or [go back to an older version](runbook.md#go-back-to-an-older-config).

Each approval is a commit in `~/.orc/config.git`, a local git directory. If you changed a file by hand, that change gets its own commit first. orc creates the directory if it is missing, and never pushes it. If git fails, the change is live all the same, and orc prints a warning.

### What a change needs to work

`orc config approve` prints it:

| Change | Then |
|---|---|
| Persona, `repos`, `copy`, `max_workers`, `checks`, `permissions.allow` | `orc lead restart <domain>`, if the lead runs. The limit itself applies at once, and only the persona of the lead has the old number. |
| `repos` of a domain, or a new or removed domain | Also `orc lead restart orc-config`, because this lead can read the repos of all domains |
| A new domain | `orc lead start <domain>` |
| `web`, except `web.sounds` | A restart of `orc-web`, see the [runbook](runbook.md#runbook) or [macOS](macos.md#services). If the page then needs a login and has none, `make web-token`, which also restarts it. |
| `display_name`, `notify`, `worker`, `avatar`, `avatar_color`, `web.sounds`, `max_workers_total` | Nothing |

Workers that run keep what they had at their start.

The page has the same: the draft next to the chat of `orc-config`, with "Approve" and "Reject", and after the approval a button for each lead. See [Changes of the config](web-ui.md#changes-of-the-config).

## Add a domain by hand

You can also write the files yourself. A domain needs one file, here `~/.orc/domains/shop.yaml`:

```yaml
name: shop    # the same as the file name
repos:
  web-app: ~/projects/web-app    # any short name, and the path
max_workers: 2
checks:    # what a worker runs before it commits, in a new worktree without node_modules
  - npm ci
  - npm test
```

`~/.orc/personas/shop.md` is optional. It has the goal, and below it your notes for the agents:

```markdown
---
goal: "Build and maintain the online shop."
---
- Port 3000 is in use. Do not start a server there.
```

Keep the quotes around the goal: without them, a `:` in the text is an error. Then run `orc config check` and `orc lead start shop`. The files in [`examples/`](../examples) show all other keys.

A domain needs at least one repo, also for work without code, because its files must have a place. `git init -b main ~/projects/ads` makes a new one, and `git -C ~/projects/ads commit --allow-empty -m "Start the repo"` its first commit. Each repo needs a commit and a default branch: `origin/HEAD`, or a branch `main` or `master`. Workers need a name and an address in git, or they cannot commit.

## Display name

```yaml
name: web
display_name: Shop AI
```

The page and the Slack messages about a lead show `display_name` instead of `name`. Without the key, or with the same text as `name`, they show `name`.

- **`name` stays the id.** Commands, paths, branches, addresses of the page and all texts for agents use it. So `orc lead restart web` works, and `orc lead restart "Shop AI"` does not.
- It is one line with at most 40 characters. Capital letters, spaces, Chinese characters and emoji are allowed. An emoji can count as more than one character, because some have several parts.
- orc removes the spaces at the start and the end.
- **A wrong value is an error of the config**, which stops the commands of orc: an empty text, a number without quotes, a line break or a tab, and a hidden character, such as one that changes the direction of the text.
- Two domains can have the same display name. orc does not warn about it.
- A change shows after about a second, without a restart.

See [Web UI](web-ui.md) for where the page shows the id.

## Model and effort of workers

```yaml
worker:
  model: opus      # an alias or a full name
  effort: high     # low, medium, high, xhigh or max
```

- `config.yaml` has the values for all domains. Each key in a domain file wins over it, and `--model` and `--effort` of `orc new` win over both.
- Without a value, a worker starts with your settings of Claude Code. Leads always do.
- A worker keeps the values from the time of `orc new`: in the queue, after a crash and with `orc resume`. A change of the config applies to new workers. A worker from before orc had this part has no values, so `orc resume` starts it with your settings.
- With an effort from orc, the variable `CLAUDE_CODE_EFFORT_LEVEL` has no effect on the worker. Otherwise it would win.
- orc does not check if a model exists. With a wrong name, the worker stops with an API error.

## Domains

Each domain has its own tmux server (`tmux -L orc-<domain>`) and its own directory (`~/.orc/<domain>/`). Each session has `ORC_DOMAIN=<domain>` in its environment. With that variable, `orc` refuses to act on other domains. This stops mistakes of an agent. It is not a security boundary, because an agent can change its environment.
