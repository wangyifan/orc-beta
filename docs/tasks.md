# Tasks

```bash
orc new web fix-login-redirect --prompt task.md    # also --model and --effort, for this task
orc ls                            # all sessions, or `orc ls web`
orc attach fix-login-redirect     # detach with the tmux prefix, then d
orc send fix-login-redirect "Also add a test."    # or @file
orc approve fix-login-redirect    # show the open dialog, then `orc approve fix-login-redirect allow`
orc interrupt fix-login-redirect  # stop the present turn, as Escape does in the terminal
orc read fix-login-redirect       # last answer, or --last N
orc release fix-login-redirect    # give the session back to the lead
orc resume fix-login-redirect     # start it again after a crash, or add a text to continue with
orc rm fix-login-redirect
orc gc --dry-run                  # what `orc gc` would remove
```

Write `<domain>/<session>` if two domains have a session with the same name.

`orc new`:

- The worktree is `~/.orc/web/worktrees/fix-login-redirect/<repo>`, on the new branch `orc/web/fix-login-redirect`.
- The branch starts from the local default branch. `orc new` does not fetch, so pull first if you need the latest code.
- `max_workers` of the domain and `max_workers_total` limit the workers that are not `done`. A task over the limit waits in the queue. The daemon starts it when a slot is free, oldest first. `orc ls` shows it as `queued`, and `orc rm` removes it.
- A worker that is `done` and gets a new prompt works again, also over the limit.
- Files that git ignores, such as `node_modules`, are not in a new worktree. `copy` in the domain file names files that `orc new` copies from the main checkout, for example `copy: {my-app: [.env.local]}`. It refuses a file that git does not ignore, because a worker could commit it. `orc rm` deletes the copy.
- If Claude Code does not trust the main checkout yet, the session waits at the trust dialog. Accept it once in the web UI, with `orc approve`, or in the terminal. The prompt runs after that.

`orc send`:

- It pastes the text and presses Enter only if it sees an empty input box. At a dialog, or over a draft that somebody typed, it fails and sends nothing.
- Claude Code puts long pasted text in `<pasted_content>` tags and replaces tabs with spaces. If tabs matter, send the path of a file.
- It rejects text that starts with `!`, because that runs a shell command without permission checks.
- A worker sees who speaks: `[from: user]` or `[from: lead]`. A text that starts with `/` gets no tag, because it is a command.
- If Claude Code asks you something instead of starting the turn, it prints `sent, but <session> now asks the user a question`. Only you can answer, also if a lead sent the text.
- If Claude works, the message joins the current turn. Several messages can get one answer.

Give a worker another name with `/rename <name>` of Claude Code, in the chat or the terminal of the web UI, with `orc attach`, or with `orc send`:

- The name is only for display. The page shows it, and `orc ls` shows it in quotes in the last column, `NAME`. That column is there only if a worker has a name.
- The id `<domain>/<session>`, the branch and the worktree stay. All commands need the id.
- The name stays after `/clear`, a crash and `orc resume`. `/rename` without a name lets Claude choose one.
- orc shows at most 60 characters, and no control characters. It ignores a name that ends with " (Branch)", because Claude Code gives such names by itself.
- `/rename` with `orc send` or in the chat does not take the worker over from its lead. `orc attach` and the keys in the web terminal still do.
- A lead keeps the name of its domain.

`orc read` prints the final text of a turn, without the text between tool calls. It warns if Claude still works on a newer prompt.

`orc approve <session> [allow|always|deny|cancel|<number> [<text|@file>]]`:

- Without a choice, it prints the dialog on the screen with its options. This works for permission prompts, questions of Claude, and questions of Claude Code itself, such as the trust dialog or the one after a change of the account. For a plan, it prints the full plan, or says that its start does not fit on the screen.
- `allow`, `always` and `deny` select the usual options of a permission prompt. A number selects any option. `cancel` presses Escape, but not in a dialog where Escape ends the session.
- An option that is a text field needs a text: `orc approve fix-login-redirect 3 "Add a test first."` refuses a plan and says what to change. Put `--` before a text that starts with `-`. orc presses Enter only if the screen shows all of the text in the field of this question.
- orc deletes a text that is already in the field of a plan or a question before it answers. Claude Code would send that text too, also with "Yes".
- `always` can write a permission rule to `.claude/settings.local.json` of the main checkout. That is what Claude Code does with this option.
- Only you can answer. A lead cannot approve for its workers.
- After an answer, the status is `working` at once. If you answer in the terminal instead, it stays `waiting (permission)` until the tool ends, because Claude Code runs no hook before that.

`orc interrupt <session>`:

- It presses Escape one time, waits until the turn has stopped, and returns after about 1 s. If Claude does not stop within 5 s, it says so. It also stops a compaction.
- If no turn runs, it presses nothing and says so. This is no error. If a dialog, a menu or the list of agents is open, it presses nothing and fails. For a dialog, use `orc approve <session> cancel`.
- A subagent in the background is not a turn. It goes on, also if `orc ls` shows `working`.
- If two calls come at the same time, only the first one presses Escape.
- **If messages wait in the queue of Claude Code**, Claude Code sends them directly after the stop, each one as its own prompt, and one new turn answers them. To stop that turn too, run the command again.
- The prompt of the stopped turn stays in the conversation. Claude can answer it together with your next prompt. For this, orc has a `.` in the empty input box while it presses the key. Without a text there, Claude Code would put a prompt that has no answer yet back into the box, and `orc send` would refuse.
- A text that somebody typed in the terminal stays in the input box.
- Only you can stop a turn. The worker is then under [your control](leads.md#work-with-a-worker-directly), as with a key in its terminal, and its lead gets no message. Write to the worker, or run `orc release`.

`orc rm`:

- It refuses, and changes nothing, if the worktree has uncommitted changes or commits that are on no branch.
- Otherwise it stops the worker, also in the middle of a turn. Then it looks again, because the worker can write until it stops. If there is something new, it keeps the worktree and says so. `orc resume` continues the work.
- It also stops a worker [in the background](#a-worker-in-the-background).
- It stops the background shells of the worker, with their children, and prints a line for each one. A shell gets SIGTERM, and SIGKILL after 3 s. If `orc rm` refuses because of new files, the shells that still run go on, and the message names them.
- It leaves a process alone, and names it with its number, if the process left its shell (`nohup`, `setsid`, `(command &)`, a daemon), or if orc is not sure that it belongs to a shell of this worker. It can be a long job that you want. Its worktree is gone. If nobody needs the process, run `kill <number>`.
- On macOS, orc neither stops nor names these processes. Claude Code itself stops the shells of a worker in a terminal, but not those of a worker in the background.
- It deletes files that git ignores together with the worktree, and the files that you added to prompts of the worker.
- It deletes the branch only if the default branch, local or origin, contains all its commits. A squash merge does not count. It keeps other branches and prints a warning.

`orc resume` starts a worker that has exited, in the same worktree. Claude continues its conversation. If there is none, it starts with its task. If the worker runs in the background, `orc resume` opens it there, and its turn goes on.

`orc gc [--days N] [--dry-run]`:

- It removes workers that have been `done` or `exited` for N days (default 7), with their worktree and branch. It prints why it keeps one: uncommitted changes, commits that are not in the default branch, your control over it, or an open question to you.
- It stops the background shells of a worker that it removes, as `orc rm` does. A shell that still runs is no reason to keep a worker.
- It never removes a lead.
- It reports orphans, but does not delete them: a worktree without a session, a session without a worktree, a tmux session that orc does not know.

## A worker in the background

`/background` and the left arrow move a worker out of its terminal, into the background of Claude Code. It works on there, with its rights and its hooks. A tool that runs at that moment ends, and Claude goes on with its turn.

This is about a whole session without a terminal. A [background task](status-and-pings.md) is a part of a session, such as a shell, and `orc ls` shows it as `done (1 task)`. In the move, a shell goes on and a monitor stops.

- After `/background`, the daemon opens the worker in its terminal again within 10 s, at most once a minute. `orc resume` does the same at once. Until then, `orc ls` shows `exited`, and `orc send` refuses. The worker keeps its slot.
- `orc resume` with a text opens the worker and then sends the text, as `orc send` does. If a dialog is open, it says that the text did not arrive.
- After the left arrow, the terminal shows the list of agents of Claude Code. Press Enter on the worker to return. Until then, `orc send` finds no input box, and messages wait.
- `orc rm` and `orc gc` stop a session only if it is this worker for sure. If another session runs in the background in its worktree, they name it and remove nothing, also if Claude Code cannot list its sessions. Look with `claude agents`, and run `claude stop <id>` only if nobody needs that session.
