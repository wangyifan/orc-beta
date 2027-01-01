# Status and pings

Claude Code hooks write the status of each session. An open question on the screen wins over them, because Claude Code asks some questions without a hook, for example after a change of the account. `orc ls` shows the status:

| Status | Meaning |
|---|---|
| `queued` | The task waits for a free slot. |
| `starting` | No hook ran yet. |
| `working (<tool>)` | Claude works. |
| `waiting (permission)` | A permission dialog is open. |
| `waiting (input)` | Claude or Claude Code asks a question, for example if you trust the folder. `orc approve <session>` shows it. |
| `waiting (error)` | An API error stopped the turn. |
| `waiting (idle)` | The session waits for a prompt, for example after an interrupt. |
| `done` | The turn is complete. If a message waited for its end, the next turn begins at once, and the status stays `working`. |
| `running` | orc did not create this tmux session, so it knows no more about it. |
| `exited` | Claude does not run any more, or it has been [in the background](tasks.md#a-worker-in-the-background) for some seconds. Use `orc resume` or `orc rm`. |

`done (2 tasks)` and `waiting (idle, 1 task)`: the turn is over, but something still runs in the conversation.

- A background task is, for example, a shell that Claude started with `run_in_background`, or a monitor. It is not a session [in the background of Claude Code](tasks.md#a-worker-in-the-background).
- The status stays `done`. The slot of a worker is free, its lead gets the report, and messages arrive.
- While a subagent or a workflow runs, the status stays `working`, because the turn goes on when it ends.
- A scheduled prompt (`/loop`, `CronCreate`) does not count. Nothing runs until its time, and then a new turn begins.
- When a task ends by itself, Claude begins a new turn. If you stop a task in the list of Claude Code, or if a move to the background stops it, the number changes without a turn.

orc knows the tasks from the end of the last turn. So the number can be too low, but it does not show a task that Claude Code noted as ended:

- After an interrupt or an error, there is no number until the next turn ends.
- After `/resume`, `orc resume` or a restart of a lead, there is no number until the next turn ends.
- A session that is `exited` has no number, also if a program that it started still runs.

The state file also keeps the `result` of the last turn, its time and its first line, until the next turn begins. A lead that the daemon starts again is `waiting (idle)`, but its result is still there. The web page uses this time to show what you have not read.

To get a Slack message, use a Slack app with a bot token and the scope `chat:write`, and add this to the domain file:

```yaml
notify:
  slack_channel: U012AB3CD      # a user ID for a direct message, or the ID of a channel with the bot
  slack_token_env: MY_BOT_TOKEN  # the environment variable that has the token
```

- Export the variable in `~/.zshrc` or `~/.bashrc`, so that your shells and the services have it. A tmux server keeps the environment of its start. If you add the variable later, the running sessions of the domain do not have it.
- `orc notify <session>` sends a test ping.
- You get one ping per change to `done`, or to `waiting` with the reason permission, input or error.
- For a question without a hook, the ping comes from the daemon within about 2 seconds. After a restart, the daemon sends it again if the question is still open.
- The ping has the first line of the command, question or answer. For a plan, it says "Approve the plan" and the title of the plan.
- A ping about a lead starts with the [`display_name`](config.md#display-name) of its domain, if there is one. A ping about a worker starts with `<domain>/<worker>`. The command at the end always has the id.
- Errors of hooks and pings go to `~/.orc/logs/hooks.log`. Errors of the pings that the daemon sends are in its own log.

A menu that you opened with a command, such as `/model`, does not count as a question. It changes no status and sends no ping. Until you close it, the session takes no prompt.

`orc new` writes the hooks to `~/.orc/<domain>/state/<task>.settings.json` and passes that file with `claude --settings`. It does not edit your settings or those of the repo.

## Usage limits

Each lead and worker reports how much of the 5-hour limit and of the weekly limit of Claude is used. Claude Code gives these numbers only to the command of a [status line](https://code.claude.com/docs/en/statusline), and only for a claude.ai subscription. So orc sets a `statusLine` in the settings of each session. It costs no tokens.

`~/.orc/usage.json` has the numbers of all sessions together:

```json
{
  "periods": [
    {
      "id": "2026-12-30T21:54:18.018Z",
      "account": "3f1c0a9be27d4465",
      "five_hour": { "used": 41, "resets": 1798683000, "time": "2026-12-30T21:54:46.873Z" },
      "seven_day": { "used": 38, "resets": 1798804800, "time": "2026-12-30T21:54:18.018Z" }
    }
  ]
}
```

- `used` is a percentage, `resets` is in epoch seconds, and `time` is when orc first got this number.
- A period is one weekly window of one account. `account` is a hash, not the email. It is missing if `claude auth status` named no claude.ai account. orc then shows no number, because it does not know whose number it is.
- An old report changes nothing. In one window, the larger percentage counts. After its reset, a window has no number until the next report.
- If a number is wrong, for example after a change of your plan, delete the file. The next answer of Claude writes it again.

**Your own status line** stays. The command of orc gives the same input to your command and prints its output. orc finds your command in the same files as Claude Code, each time it runs. `padding`, `refreshInterval` and `hideVimModeIndicator` stay too. In these cases, orc records nothing:

- Managed settings have a `statusLine`, or allow only their own hooks.
- `disableAllHooks` is on. The hooks of orc do not run then either.

**Without a status line of your own**, two things on the screen of Claude Code are different:

- With `"tui": "fullscreen"`, there is one empty line below the input box. With `"tui": "default"`, there is none.
- In manual mode, the hint `? for shortcuts` is missing. The key still works.
